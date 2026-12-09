//! Waking a phone when mail arrives (selfchat/client#27).
//!
//! A phone tells each of your mailbox servers where to wake it
//! ([`WakeTarget`], from the phone's push service). When mail arrives the
//! server sends a wake-up; the phone starts the app's engine without a
//! screen ([`wake_and_collect`]), collects what's new and shows
//! notifications for it.

use std::sync::Arc;
use std::time::Duration;

use selfchat_proto::mailbox::OwnerCommand;
use selfchat_proto::push::WakeTarget;
use serde::{Deserialize, Serialize};

use crate::net::{Net, NetConfig};
use crate::{Core, CoreEvent, Error, Result, Session, UserStatus};

/// Where this device's own wake target is kept.
const TARGET_KEY: &str = "wake_target";
/// What was last queued for a mailbox, so the same thing isn't queued again
/// once it's been delivered: `wake_sent:<mailbox>` holds the target's JSON
/// (empty: told to stop).
const SENT_PREFIX: &str = "wake_sent:";
/// A mailbox server with this feature takes [`OwnerCommand::SetWake`].
const WAKE_FEATURE: &str = "wake";
/// The longest a woken app collects mail for.
pub const COLLECT_FOR: Duration = Duration::from_secs(20);
/// Longest text in a notification, in characters.
const MAX_NOTIFICATION_CHARS: usize = 140;

/// A notification for the phone to show for a message that arrived while the
/// app wasn't open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WakeNotification {
    pub chat_id: String,
    /// What to show as the title: the chat's, or the sender's in a direct chat.
    pub title: String,
    /// The message, with the sender's name first in a group.
    pub body: String,
    pub missed_call: bool,
}

impl Core {
    /// Where this device is woken, if it is (only phones are).
    pub fn wake_target(&self) -> Result<Option<WakeTarget>> {
        self.with(|s| Ok(s.store.meta(TARGET_KEY)?.and_then(|j| serde_json::from_str(&j).ok())))
    }

    /// Sets where this device is woken (None: not at all), and tells every
    /// mailbox of yours that can wake it.
    pub fn set_wake_target(&self, target: Option<WakeTarget>) -> Result<()> {
        if target.as_ref().is_some_and(|t| !t.is_valid()) {
            return Err(Error::Protocol("That isn't a valid place to wake this device.".into()));
        }
        self.with(|s| {
            let json = target.as_ref().map(serde_json::to_string).transpose()?.unwrap_or_default();
            s.store.set_meta(TARGET_KEY, &json)?;
            self.queue_wake_commands(s)
        })?;
        self.wake();
        Ok(())
    }

    /// Queues [`OwnerCommand::SetWake`] for every mailbox that takes it and
    /// hasn't been told this device's target yet. Run when the target, the
    /// mailboxes or what they can do changes; a mailbox that's already been
    /// told the same thing is left alone.
    pub(crate) fn queue_wake_commands(&self, s: &Session) -> Result<()> {
        let target = s.store.meta(TARGET_KEY)?.filter(|t| !t.is_empty());
        let wake: Option<WakeTarget> = target.as_deref().and_then(|j| serde_json::from_str(j).ok());
        let wanted = target.unwrap_or_default();
        let device = s.my_device();
        let mut queued = false;
        for node in s.store.nodes()? {
            if !node.features.iter().any(|f| f == WAKE_FEATURE) {
                continue;
            }
            let key = format!("{SENT_PREFIX}{}", node.id);
            if s.store.meta(&key)?.unwrap_or_default() == wanted {
                continue;
            }
            // Only the newest word matters: drop one still waiting.
            for (seq, n, cmd) in s.store.queued_commands()? {
                if n == node.id && matches!(&cmd, OwnerCommand::SetWake { device: d, .. } if *d == device) {
                    s.store.drop_command(seq)?;
                }
            }
            s.store.queue_command(&node.id, &OwnerCommand::SetWake { device: device.clone(), wake: wake.clone() })?;
            s.store.set_meta(&key, &wanted)?;
            queued = true;
        }
        if queued {
            self.wake();
        }
        Ok(())
    }

    /// Queues the wake commands now, after the mailboxes or their features
    /// changed.
    pub(crate) fn sync_wake(&self) {
        if let Err(e) = self.with(|s| self.queue_wake_commands(s)) {
            tracing::debug!(error = %e, "couldn't queue the wake target for your mailboxes");
        }
    }

    /// Starts collecting the incoming messages that arrive (for
    /// [`Core::take_tapped`]); they still go to the event sink too.
    pub(crate) fn tap_incoming(&self, on: bool) {
        *self.incoming_tap.lock().unwrap_or_else(|p| p.into_inner()) = on.then(Vec::new);
    }

    /// The incoming messages since the tap started, and stops it.
    pub(crate) fn take_tapped(&self) -> Vec<CoreEvent> {
        self.incoming_tap.lock().unwrap_or_else(|p| p.into_inner()).take().unwrap_or_default()
    }

    /// Turns the incoming messages into notifications by the same rules as
    /// the app's own: nothing on Do not disturb, nothing from muted chats
    /// (unless they mention you).
    // TODO: the app's own notification switches live in the UI for now;
    // mirror them here when they move into the settings.
    pub fn notifications_for(&self, events: Vec<CoreEvent>) -> Result<Vec<WakeNotification>> {
        let settings = self.with(|s| s.store.settings())?;
        let now = crate::now_ms();
        if settings.status == UserStatus::DoNotDisturb && settings.status_until.is_none_or(|t| t > now) {
            return Ok(vec![]);
        }
        let short = |text: &str| -> String {
            let mut out: String = text.chars().take(MAX_NOTIFICATION_CHARS).collect();
            if text.chars().count() > MAX_NOTIFICATION_CHARS {
                out.push('…');
            }
            out
        };
        Ok(events
            .into_iter()
            .filter_map(|e| {
                let CoreEvent::Incoming { chat_id, chat_title, author, body, mentions_me, muted, missed_call } = e else { return None };
                if muted && !mentions_me {
                    return None;
                }
                let group = chat_title != author;
                // Notifications can't show formatting, so its marks go.
                let body = crate::plain_text(&body);
                Some(WakeNotification {
                    chat_id,
                    title: if group { chat_title } else { author.clone() },
                    body: short(&if group { format!("{author}: {body}") } else { body }),
                    missed_call,
                })
            })
            .collect())
    }
}

/// Starts networking without a screen, collects mail from your mailboxes
/// and friends' live devices for up to `collect_for` (less once the mail
/// is in), stops, and says what to notify about. Each message is told once:
/// only messages that arrive during this run are returned, and a message
/// that's already here is never new again.
pub async fn wake_and_collect(core: Arc<Core>, cfg: NetConfig, collect_for: Duration) -> Result<Vec<WakeNotification>> {
    if !core.has_account() {
        return Ok(vec![]);
    }
    core.tap_incoming(true);
    let net = match Net::start(core.clone(), cfg).await {
        Ok(n) => n,
        Err(e) => {
            core.tap_incoming(false);
            return Err(e);
        }
    };
    // One full round, then a moment for friends' live devices to hand over
    // what they were holding for this one.
    let _ = tokio::time::timeout(collect_for, async {
        net.collect_once().await;
        tokio::time::sleep(Duration::from_secs(2)).await;
    })
    .await;
    net.shutdown().await;
    core.notifications_for(core.take_tapped())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messaging::tests::Dev;
    use selfchat_proto::push::{PushPlatform, DEFAULT_RELAY};

    fn target(token: &str) -> WakeTarget {
        WakeTarget::Relay { relay: DEFAULT_RELAY.into(), platform: PushPlatform::Fcm, token: token.into() }
    }

    fn queued(alice: &Dev) -> Vec<(String, Option<WakeTarget>)> {
        alice
            .core
            .with(|s| s.store.queued_commands())
            .unwrap()
            .into_iter()
            .filter_map(|(_, node, c)| match c {
                OwnerCommand::SetWake { wake, .. } => Some((node, wake)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_wake_target_is_kept() {
        let alice = Dev::new("Alice");
        assert_eq!(alice.core.wake_target().unwrap(), None);
        alice.core.set_wake_target(Some(target("abc"))).unwrap();
        assert_eq!(alice.core.wake_target().unwrap(), Some(target("abc")));
        assert!(alice.core.set_wake_target(Some(target("a b"))).is_err());
        alice.core.set_wake_target(None).unwrap();
        assert_eq!(alice.core.wake_target().unwrap(), None);
    }

    #[test]
    fn mailboxes_that_wake_are_told_and_only_when_it_changes() {
        let alice = Dev::new("Alice");
        let add = |id: &str, features: &[&str]| {
            alice.core.with(|s| s.store.add_node(id, None, crate::now_ms())).unwrap();
            let f: Vec<String> = features.iter().map(|f| f.to_string()).collect();
            alice.core.set_mailbox_features(id, &f).unwrap();
        };
        add("old-server", &["name"]);
        add("new-server", &["name", "wake"]);
        // A computer never sets one: nothing is queued.
        assert!(queued(&alice).is_empty());

        alice.core.set_wake_target(Some(target("one"))).unwrap();
        assert_eq!(queued(&alice), vec![("new-server".to_owned(), Some(target("one")))]);

        // A new token replaces the one still waiting.
        alice.core.set_wake_target(Some(target("two"))).unwrap();
        assert_eq!(queued(&alice), vec![("new-server".to_owned(), Some(target("two")))]);

        // Delivered: the same target isn't queued again.
        let (seq, _, _) = alice.core.with(|s| s.store.queued_commands()).unwrap().remove(0);
        alice.core.command_done(seq).unwrap();
        alice.core.set_wake_target(Some(target("two"))).unwrap();
        alice.core.set_mailbox_features("new-server", &["wake".to_owned()]).unwrap();
        assert!(queued(&alice).is_empty());

        // A mailbox added later that takes wake-ups is told.
        add("later-server", &["wake"]);
        assert_eq!(queued(&alice), vec![("later-server".to_owned(), Some(target("two")))]);

        // Switched off: the mailboxes are told to stop.
        alice.core.set_wake_target(None).unwrap();
        let mut stops: Vec<String> = queued(&alice).into_iter().filter(|(_, w)| w.is_none()).map(|(n, _)| n).collect();
        stops.sort();
        assert_eq!(stops, vec!["later-server".to_owned(), "new-server".to_owned()]);
    }

    #[test]
    fn notifications_follow_do_not_disturb_and_muted_chats() {
        let alice = Dev::new("Alice");
        let incoming = |chat: &str, title: &str, author: &str, muted: bool, mentions_me: bool| CoreEvent::Incoming {
            chat_id: chat.into(),
            chat_title: title.into(),
            author: author.into(),
            body: "hi".into(),
            mentions_me,
            muted,
            missed_call: false,
        };
        let events = || {
            vec![
                incoming("c1", "Bob", "Bob", false, false),
                incoming("c2", "Book club", "Carol", false, false),
                incoming("c3", "Quiet", "Dave", true, false),
                incoming("c3", "Quiet", "Dave", true, true),
            ]
        };
        let shown = alice.core.notifications_for(events()).unwrap();
        assert_eq!(shown.len(), 3);
        assert_eq!((shown[0].title.as_str(), shown[0].body.as_str()), ("Bob", "hi"));
        assert_eq!((shown[1].title.as_str(), shown[1].body.as_str()), ("Book club", "Carol: hi"));

        let mut settings = alice.core.state().unwrap().settings;
        settings.status = UserStatus::DoNotDisturb;
        alice.core.update_settings(settings).unwrap();
        assert!(alice.core.notifications_for(events()).unwrap().is_empty());
    }
}
