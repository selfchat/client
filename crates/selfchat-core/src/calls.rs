//! Calls, the parts that live in the store: who may call whom, the message a
//! call leaves in its chat when it ends, and which group calls are going on.
//! Ringing and audio are in `net::call`.

use selfchat_proto::call::MAX_GROUP_CALL;
use selfchat_proto::dm::{self, AppMessage};
use selfchat_proto::identity::DeviceCert;

use crate::store::MessageRow;
use crate::{direct_chat_id, now_ms, CallOutcome, CallRecord, Core, CoreEvent, Error, GroupCallInfo, Result, Session};

/// A group call nobody has said anything about for this long is treated as
/// over (its last device may have crashed). People in a call say so again
/// well before that.
const GROUP_CALL_STALE_MS: i64 = 60 * 60 * 1000;

/// What the newest message about a group's call said.
#[derive(Debug, Clone)]
pub(crate) struct GroupCallState {
    pub call: String,
    pub started_at: i64,
    pub at: i64,
    pub people: Vec<String>,
}

/// Who a chat's calls go to.
pub(crate) enum CallTarget {
    /// A friend in a direct chat: their identity and name.
    Friend(String, String),
    /// A group: its name.
    Group(String),
}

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
    if record.group {
        return match (record.outcome, mine) {
            (CallOutcome::Missed, true) => "Group call, no answer".into(),
            (CallOutcome::Missed, false) => "Missed group call".into(),
            (CallOutcome::Declined, true) => "Group call declined".into(),
            (CallOutcome::Declined, false) => "Declined group call".into(),
            (CallOutcome::Answered, _) => format!("Group call, {}", clock(record.duration_ms)),
        };
    }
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

    /// Who a chat's calls go to: the friend in a direct chat, or a group you
    /// can call (one you've joined and that isn't just an invite).
    pub(crate) fn call_target(&self, chat_id: &str) -> Result<CallTarget> {
        if !self.is_group_chat(chat_id) {
            return self.call_friend(chat_id).map(|(id, name)| CallTarget::Friend(id, name));
        }
        self.with(|s| {
            if Self::invite_open_or_declined(s, chat_id)? || s.store.chat_left_at(chat_id)?.is_some() || s.store.active_group(chat_id)?.is_none() {
                return Err(Error::Protocol("You can't call this group.".into()));
            }
            Ok(CallTarget::Group(self.summary(s, chat_id)?.title))
        })
    }

    /// Whether `identity` is in the group `chat_id` and you'd take a call
    /// from them: not you, not blocked, and you've joined the group.
    fn group_caller_ok(&self, chat_id: &str, identity: &str) -> bool {
        self.with(|s| {
            if s.store.chat_kind(chat_id)?.as_deref() != Some("group")
                || Self::invite_open_or_declined(s, chat_id)?
                || s.store.chat_left_at(chat_id)?.is_some()
            {
                return Ok(false);
            }
            Ok(identity != s.me() && !Self::is_blocked(s, identity) && s.store.chat_members(chat_id)?.iter().any(|m| m == identity))
        })
        .unwrap_or(false)
    }

    /// Every other person's devices in a group, with their certificates: who
    /// a group call rings, and who a late joiner can connect to.
    pub(crate) fn group_call_devices(&self, chat_id: &str) -> Result<Vec<DeviceCert>> {
        self.with(|s| {
            let Some(g) = s.store.active_group(chat_id)? else { return Ok(Vec::new()) };
            let gid = hex::decode(&g.group_id).map_err(|_| Error::UnknownChat)?;
            let me = s.me();
            Ok(s.mls.members(&gid)?.into_iter().filter(|c| c.identity != me && !Self::is_blocked(s, &c.identity)).collect())
        })
    }

    /// Checks a ring: the certificate is real and names the device that
    /// connected, and it's from someone you'd take a call from: a friend who
    /// isn't blocked, in your direct chat with them (`chat`), or a member of
    /// the group `chat`. Returns the name the call shows: the friend's, or
    /// the group's.
    pub fn check_caller(&self, remote: &str, from: &DeviceCert, chat: &str) -> Result<String> {
        if !from.verify() || from.device != remote || self.cert_refused(from) {
            return Err(Error::Protocol("This device's certificate doesn't match the connection.".into()));
        }
        let me = self.with(|s| Ok(s.me()))?;
        if from.identity == me {
            return Err(Error::Protocol("Not available.".into()));
        }
        if self.is_group_chat(chat) {
            if !self.group_caller_ok(chat, &from.identity) {
                return Err(Error::Protocol("Not available.".into()));
            }
            return match self.call_target(chat) {
                Ok(CallTarget::Group(title)) => Ok(title),
                _ => Err(Error::Protocol("Not available.".into())),
            };
        }
        if direct_chat_id(&me, &from.identity) != chat {
            return Err(Error::Protocol("Not available.".into()));
        }
        let (friend, name) = self.call_friend(chat).map_err(|_| Error::Protocol("Not available.".into()))?;
        if friend != from.identity || self.with(|s| s.store.is_declined(&friend))? {
            return Err(Error::Protocol("Not available.".into()));
        }
        Ok(name)
    }

    /// Whether `from` may answer or join the call in the group `chat`: a
    /// member of it, whether or not they were rung.
    pub(crate) fn group_member_may_join(&self, remote: &str, from: &DeviceCert, chat: &str) -> bool {
        from.verify() && from.device == remote && !self.cert_refused(from) && self.group_caller_ok(chat, &from.identity)
    }

    /// Whether `chat_id` is a group.
    pub(crate) fn is_group_chat(&self, chat_id: &str) -> bool {
        self.with(|s| Ok(s.store.chat_kind(chat_id)?.as_deref() == Some("group"))).unwrap_or(false)
    }

    // Group calls going on -----------------------------------------------------

    /// The call going on in a group, if there's one that isn't over or stale.
    pub(crate) fn group_call_in(&self, chat_id: &str) -> Option<GroupCallState> {
        let now = now_ms();
        self.group_calls
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(chat_id)
            .filter(|c| !c.people.is_empty() && now - c.at < GROUP_CALL_STALE_MS)
            .cloned()
    }

    /// How a group's chat row shows its call.
    pub(crate) fn group_call_info(&self, chat_id: &str) -> Option<GroupCallInfo> {
        self.group_call_in(chat_id).map(|c| GroupCallInfo {
            full: c.people.len() >= MAX_GROUP_CALL,
            call: c.call,
            started_at: c.started_at,
            people: c.people,
        })
    }

    /// Notes the newest word on a group's call, from a message or from this
    /// device. Keeps the newest by `at`; true if it changed what's shown.
    pub(crate) fn note_group_call(&self, chat_id: &str, state: GroupCallState) -> bool {
        let mut calls = self.group_calls.lock().unwrap_or_else(|p| p.into_inner());
        if calls.get(chat_id).is_some_and(|old| old.at >= state.at) {
            return false;
        }
        calls.insert(chat_id.to_owned(), state);
        true
    }

    /// Tells the group who's in the call: sent by a device in it whenever
    /// someone joins or leaves, so every member's devices show it. `people`
    /// are identities; none means the call is over.
    pub(crate) fn send_group_call(&self, chat_id: &str, call: &str, started_at: i64, people: Vec<String>) -> Result<()> {
        // Each update is newer than the last this device knows of. Picked and
        // noted in one step: two updates at once (someone joins as someone
        // leaves) must not share a time, or the second is taken for a repeat.
        let at = {
            let mut calls = self.group_calls.lock().unwrap_or_else(|p| p.into_inner());
            let at = now_ms().max(calls.get(chat_id).map_or(0, |c| c.at) + 1);
            calls.insert(chat_id.to_owned(), GroupCallState { call: call.to_owned(), started_at, at, people: people.clone() });
            at
        };
        self.with(|s| {
            let msg = AppMessage::GroupCall { call: call.to_owned(), started_at, at, people };
            self.send_app(s, chat_id, &msg, None)?;
            Ok(())
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// A message about the group call, from someone in the group: keeps the
    /// newest. The people it lists must be members too.
    pub(crate) fn handle_group_call(
        &self,
        s: &Session,
        chat_id: &str,
        sender: &DeviceCert,
        msg: AppMessage,
        events: &mut Vec<CoreEvent>,
    ) -> Result<()> {
        let AppMessage::GroupCall { call, started_at, at, people } = msg else { return Ok(()) };
        if call.len() > 64 || s.store.chat_kind(chat_id)?.as_deref() != Some("group") {
            return Ok(());
        }
        let members = s.store.chat_members(chat_id)?;
        if !members.contains(&sender.identity) {
            return Ok(());
        }
        let mut people: Vec<String> = people.into_iter().filter(|p| members.contains(p)).collect();
        people.sort();
        people.dedup();
        people.truncate(MAX_GROUP_CALL);
        // An update from the future is clamped, so it can't pin a call forever.
        let at = at.min(now_ms() + 60_000);
        if self.note_group_call(chat_id, GroupCallState { call, started_at, at, people }) {
            events.push(CoreEvent::Chats);
        }
        Ok(())
    }

    /// A call you made ended: saves it in the chat and tells everyone in it,
    /// your other devices included.
    ///
    /// `group_call` is the call's id for a call in a group. Anyone in the
    /// call may be the last to leave, so the id comes from the call and the
    /// chat shows the record once.
    pub fn record_call(&self, chat_id: &str, outcome: CallOutcome, duration_ms: u64, group_call: Option<&str>) -> Result<()> {
        let duration_ms = duration_ms.min(MAX_DURATION_MS);
        let row = self.with(|s| {
            let me = s.me();
            let record = CallRecord { outcome, duration_ms: duration_ms as u32, group: group_call.is_some() };
            let id = group_call.map_or_else(|| uuid::Uuid::new_v4().to_string(), |c| format!("call-{c}"));
            if group_call.is_some() && s.store.message(&id)?.is_some() {
                return Ok(None);
            }
            let row = MessageRow {
                id,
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
            Ok(Some(row))
        })?;
        let Some(row) = row else { return Ok(()) };
        self.emit(CoreEvent::Messages { chat_id: row.chat_id });
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// A call record from the caller's device (a friend's, or another of
    /// yours), or from the last person to leave a group call. Only by
    /// someone in the chat.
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
        let members = s.store.chat_members(chat_id)?;
        let direct = members.iter().any(|m| *m != me && direct_chat_id(&me, m) == chat_id);
        let group = s.store.chat_kind(chat_id)?.as_deref() == Some("group") && members.contains(&sender.identity);
        if id.len() > 64 || !(direct || group) {
            return Ok(());
        }
        let mine = sender.identity == me;
        let record = CallRecord { outcome: outcome.into(), duration_ms: duration_ms.min(MAX_DURATION_MS) as u32, group };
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
                let title = if group { self.summary(s, chat_id)?.title } else { author.clone() };
                let muted = s.store.chat_muted_until(chat_id)?.is_some_and(|t| t > now_ms());
                events.push(CoreEvent::Incoming {
                    chat_id: chat_id.to_owned(),
                    chat_title: title,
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


    /// Joins and leaves reported from several tasks at once each get their
    /// own time: none is dropped as a repeat of another.
    #[test]
    fn group_call_updates_at_the_same_moment_each_count() {
        let dir = tempfile::tempdir().unwrap();
        let (alice, _) = crate::tests::core(dir.path());
        alice.create_account("Alice", "#c8f542").unwrap();
        let start = now_ms();
        let (threads, each) = (8, 50);
        std::thread::scope(|sc| {
            for t in 0..threads {
                let alice = &alice;
                sc.spawn(move || {
                    for i in 0..each {
                        alice.send_group_call("trip", "call1", start, vec![format!("p{t}-{i}")]).unwrap();
                    }
                });
            }
        });
        // Every update moved the time on by at least one.
        let at = alice.group_call_in("trip").expect("a call is going on").at;
        assert!(at >= start + threads * each - 1, "{at} {start}");
    }
    #[test]
    fn summaries_read_from_each_side() {
        let missed = CallRecord { outcome: CallOutcome::Missed, duration_ms: 0, group: false };
        assert_eq!(call_summary(&missed, false), "Missed call");
        assert_eq!(call_summary(&missed, true), "Call, no answer");
        let declined = CallRecord { outcome: CallOutcome::Declined, duration_ms: 0, group: false };
        assert_eq!(call_summary(&declined, false), "Declined call");
        let talked = CallRecord { outcome: CallOutcome::Answered, duration_ms: 187_400, group: false };
        assert_eq!(call_summary(&talked, true), "Call, 3:07");
        let group = CallRecord { outcome: CallOutcome::Answered, duration_ms: 723_000, group: true };
        assert_eq!(call_summary(&group, false), "Group call, 12:03");
        let nobody = CallRecord { outcome: CallOutcome::Missed, duration_ms: 0, group: true };
        assert_eq!(call_summary(&nobody, false), "Missed group call");
        assert_eq!(clock(3_723_000), "1:02:03");
        assert_eq!(clock(0), "0:00");
    }
}
