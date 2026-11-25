//! Calls, the parts that live in the store: who may call whom, and the
//! message a call leaves in its chat when it ends. Ringing and audio are in
//! `net::call`.

use selfchat_proto::dm::{self, AppMessage};
use selfchat_proto::identity::DeviceCert;

use crate::store::MessageRow;
use crate::{direct_chat_id, now_ms, CallOutcome, CallRecord, Core, CoreEvent, Error, Result, Session};

/// The longest call a record shows: a day. Anything longer is clamped.
const MAX_DURATION_MS: u64 = 24 * 60 * 60 * 1000;

impl From<dm::CallOutcome> for CallOutcome {
    fn from(o: dm::CallOutcome) -> Self {
        match o {
            dm::CallOutcome::Missed => Self::Missed,
            dm::CallOutcome::Declined => Self::Declined,
            dm::CallOutcome::Answered => Self::Answered,
        }
    }
}

impl From<CallOutcome> for dm::CallOutcome {
    fn from(o: CallOutcome) -> Self {
        match o {
            CallOutcome::Missed => Self::Missed,
            CallOutcome::Declined => Self::Declined,
            CallOutcome::Answered => Self::Answered,
        }
    }
}

/// "3:07", or "1:02:03" for an hour or more.
fn clock(duration_ms: u32) -> String {
    let secs = duration_ms / 1000;
    let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// What a call's message says, for the chat list, search and notifications.
/// `mine`: you made the call.
pub(crate) fn call_summary(record: &CallRecord, mine: bool) -> String {
    match (record.outcome, mine) {
        (CallOutcome::Missed, true) => "Call, no answer".into(),
        (CallOutcome::Missed, false) => "Missed call".into(),
        (CallOutcome::Declined, true) => "Call declined".into(),
        (CallOutcome::Declined, false) => "Declined call".into(),
        (CallOutcome::Answered, _) => format!("Call, {}", clock(record.duration_ms)),
    }
}

impl Core {
    /// The friend in a direct chat you can call: their identity and name.
    pub fn call_friend(&self, chat_id: &str) -> Result<(String, String)> {
        self.with(|s| {
            let me = s.me();
            let them = s
                .store
                .chat_members(chat_id)?
                .into_iter()
                .find(|m| *m != me)
                .filter(|them| direct_chat_id(&me, them) == chat_id)
                .ok_or_else(|| Error::Protocol("You can only call a friend from your direct chat with them.".into()))?;
            let contact = s.store.contact(&them)?.ok_or(Error::UnknownChat)?;
            if Self::is_blocked(s, &them) {
                return Err(Error::Protocol(format!("You blocked {}. Unblock them to call.", contact.name)));
            }
            if s.store.is_contact_hidden(&them)? {
                return Err(Error::Protocol(format!("Add {} as a friend to call them.", contact.name)));
            }
            Ok((them, contact.name))
        })
    }

    /// Checks a ring: the certificate is real and names the device that
    /// connected, it's from a friend who isn't blocked, and `chat` is your
    /// direct chat with them. Returns their name.
    pub fn check_caller(&self, remote: &str, from: &DeviceCert, chat: &str) -> Result<String> {
        if !from.verify() || from.device != remote {
            return Err(Error::Protocol("This device's certificate doesn't match the connection.".into()));
        }
        let me = self.with(|s| Ok(s.me()))?;
        if from.identity == me || direct_chat_id(&me, &from.identity) != chat {
            return Err(Error::Protocol("Not available.".into()));
        }
        let (friend, name) = self.call_friend(chat).map_err(|_| Error::Protocol("Not available.".into()))?;
        if friend != from.identity || self.with(|s| s.store.is_declined(&friend))? {
            return Err(Error::Protocol("Not available.".into()));
        }
        Ok(name)
    }

    /// A call you made ended: saves it in the chat and tells everyone in it,
    /// your other devices included.
    pub fn record_call(&self, chat_id: &str, outcome: CallOutcome, duration_ms: u64) -> Result<()> {
        let duration_ms = duration_ms.min(MAX_DURATION_MS);
        let row = self.with(|s| {
            let me = s.me();
            let record = CallRecord { outcome, duration_ms: duration_ms as u32 };
            let row = MessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                chat_id: chat_id.to_owned(),
                author_id: me,
                body: call_summary(&record, true),
                sent_at: now_ms(),
                // Never "waiting": that would send it again as text.
                status: "delivered".into(),
                author_device: Some(s.my_device()),
                call: Some(record),
                ..Default::default()
            };
            s.store.put_message(&row)?;
            s.store.mark_read(chat_id, row.sent_at)?;
            let msg = AppMessage::Call { id: row.id.clone(), sent_at: row.sent_at, outcome: outcome.into(), duration_ms };
            self.send_app(s, chat_id, &msg, None)?;
            Ok(row)
        })?;
        self.emit(CoreEvent::Messages { chat_id: row.chat_id });
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// A call record from the caller's device (a friend's, or another of
    /// yours). Only in a direct chat, and only by someone in it.
    pub(crate) fn handle_call_record(
        &self,
        s: &Session,
        chat_id: &str,
        sender: &DeviceCert,
        msg: AppMessage,
        events: &mut Vec<CoreEvent>,
    ) -> Result<()> {
        let AppMessage::Call { id, sent_at, outcome, duration_ms } = msg else { return Ok(()) };
        let me = s.me();
        let direct = s.store.chat_members(chat_id)?.iter().any(|m| *m != me && direct_chat_id(&me, m) == chat_id);
        if id.len() > 64 || !direct {
            return Ok(());
        }
        let mine = sender.identity == me;
        let record = CallRecord { outcome: outcome.into(), duration_ms: duration_ms.min(MAX_DURATION_MS) as u32 };
        let body = call_summary(&record, mine);
        let row = MessageRow {
            id,
            chat_id: chat_id.to_owned(),
            author_id: sender.identity.clone(),
            body: body.clone(),
            sent_at,
            status: "delivered".into(),
            author_device: Some(sender.device.clone()),
            call: Some(record.clone()),
            ..Default::default()
        };
        if s.store.insert_incoming(&row)? {
            events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
            events.push(CoreEvent::Chats);
            // A missed call is worth a notification; the rest you saw ring.
            if !mine && record.outcome == CallOutcome::Missed && !s.store.is_declined(&sender.identity)? {
                let author = s.store.contact(&sender.identity)?.map(|c| c.name).unwrap_or_else(|| "Someone".into());
                let muted = s.store.chat_muted_until(chat_id)?.is_some_and(|t| t > now_ms());
                events.push(CoreEvent::Incoming {
                    chat_id: chat_id.to_owned(),
                    chat_title: author.clone(),
                    author,
                    body,
                    mentions_me: false,
                    muted,
                    missed_call: true,
                });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summaries_read_from_each_side() {
        let missed = CallRecord { outcome: CallOutcome::Missed, duration_ms: 0 };
        assert_eq!(call_summary(&missed, false), "Missed call");
        assert_eq!(call_summary(&missed, true), "Call, no answer");
        let declined = CallRecord { outcome: CallOutcome::Declined, duration_ms: 0 };
        assert_eq!(call_summary(&declined, false), "Declined call");
        let talked = CallRecord { outcome: CallOutcome::Answered, duration_ms: 187_400 };
        assert_eq!(call_summary(&talked, true), "Call, 3:07");
        assert_eq!(clock(3_723_000), "1:02:03");
        assert_eq!(clock(0), "0:00");
    }
}
