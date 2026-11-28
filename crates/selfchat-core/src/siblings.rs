//! Several mailbox servers copy each other.
//!
//! A mailbox server already copies its owner's mail, acks, deletions,
//! backups and settings from the other servers it's told about
//! ([`OwnerCommand::SetSiblings`]). This tells each of your mailbox servers
//! about the others, whenever the list changes, so mail left on one isn't
//! lost if that one goes away. Built-in mailboxes aren't included: they're
//! only on while their computer is.
//!
//! Copying can be turned off for one server ([`Core::set_mailbox_copies`]);
//! it then copies nothing and nothing copies from it.

use selfchat_proto::mailbox::OwnerCommand;

use crate::store::NodeRow;
use crate::{Core, Result, Session};

/// What a server that can copy others says it can do.
pub const SYNC_FEATURE: &str = "sync";
/// The sibling list last queued for each server (`siblings:<id>`).
const SENT_PREFIX: &str = "siblings:";
/// Set (to "1") for a server you turned copying off for.
const OFF_PREFIX: &str = "siblings-off:";

impl Core {
    /// Whether this mailbox server copies your other servers (and they it).
    pub fn mailbox_copies(&self, id: &str) -> Result<bool> {
        self.with(|s| Ok(s.store.meta(&format!("{OFF_PREFIX}{id}"))?.is_none()))
    }

    /// Turns copying on or off for one of your mailbox servers.
    pub fn set_mailbox_copies(&self, id: &str, on: bool) -> Result<()> {
        self.with(|s| {
            let key = format!("{OFF_PREFIX}{id}");
            if on {
                s.store.delete_meta(&key)?;
            } else {
                s.store.set_meta(&key, "1")?;
            }
            self.queue_sibling_commands(s)
        })
    }

    /// The servers each server should copy: every other one of your
    /// mailbox servers that can, unless copying is off for either.
    pub(crate) fn queue_sibling_commands(&self, s: &Session) -> Result<()> {
        let servers: Vec<NodeRow> = s
            .store
            .nodes()?
            .into_iter()
            .filter(|n| n.builtin_device.is_none() && n.features.iter().any(|f| f == SYNC_FEATURE))
            .collect();
        let mut copying = Vec::new();
        for n in &servers {
            if s.store.meta(&format!("{OFF_PREFIX}{}", n.id))?.is_none() {
                copying.push(n.id.clone());
            }
        }
        copying.sort();
        let mut queued = false;
        for n in &servers {
            let siblings: Vec<String> = if copying.contains(&n.id) {
                copying.iter().filter(|id| **id != n.id).cloned().collect()
            } else {
                Vec::new()
            };
            let key = format!("{SENT_PREFIX}{}", n.id);
            let wanted = siblings.join(",");
            let sent = s.store.meta(&key)?;
            // Nothing to say to a server that was never told anything and
            // has nobody to copy.
            if sent.as_deref() == Some(wanted.as_str()) || (sent.is_none() && siblings.is_empty()) {
                continue;
            }
            // Only the newest list matters: drop one still waiting.
            for (seq, node, cmd) in s.store.queued_commands()? {
                if node == n.id && matches!(cmd, OwnerCommand::SetSiblings { .. }) {
                    s.store.drop_command(seq)?;
                }
            }
            s.store.queue_command(&n.id, &OwnerCommand::SetSiblings { nodes: siblings })?;
            s.store.set_meta(&key, &wanted)?;
            queued = true;
        }
        if queued {
            self.wake();
        }
        Ok(())
    }

    /// Queues the sibling lists now, after your mailboxes or what they can
    /// do changed.
    pub(crate) fn sync_siblings(&self) {
        if let Err(e) = self.with(|s| self.queue_sibling_commands(s)) {
            tracing::debug!(error = %e, "couldn't tell your mailbox servers about each other");
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::messaging::tests::Dev;
    use selfchat_proto::mailbox::OwnerCommand;

    fn lists(alice: &Dev) -> Vec<(String, Vec<String>)> {
        let mut out: Vec<_> = alice
            .core
            .with(|s| s.store.queued_commands())
            .unwrap()
            .into_iter()
            .filter_map(|(_, node, c)| match c {
                OwnerCommand::SetSiblings { nodes } => Some((node, nodes)),
                _ => None,
            })
            .collect();
        out.sort();
        out
    }

    fn add(alice: &Dev, id: &str, features: &[&str]) {
        alice.core.with(|s| s.store.add_node(id, None, crate::now_ms())).unwrap();
        let f: Vec<String> = features.iter().map(|f| f.to_string()).collect();
        alice.core.set_mailbox_features(id, &f).unwrap();
    }

    fn sent(alice: &Dev) {
        // As the network loop does once a mailbox has the command.
        alice.core.with(|s| {
            for (seq, _, _) in s.store.queued_commands()? {
                s.store.drop_command(seq)?;
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn one_server_is_told_nothing_and_two_copy_each_other() {
        let alice = Dev::new("Alice");
        add(&alice, "home", &["sync"]);
        assert!(lists(&alice).is_empty());

        add(&alice, "rented", &["sync"]);
        assert_eq!(lists(&alice), vec![("home".into(), vec!["rented".into()]), ("rented".into(), vec!["home".into()])]);
        sent(&alice);

        // Nothing changed: nothing new is queued.
        alice.core.set_mailbox_features("home", &["sync".into(), "name".into()]).unwrap();
        assert!(lists(&alice).is_empty());

        // A third: each is told the other two.
        add(&alice, "nas", &["sync"]);
        assert_eq!(
            lists(&alice),
            vec![
                ("home".into(), vec!["nas".into(), "rented".into()]),
                ("nas".into(), vec!["home".into(), "rented".into()]),
                ("rented".into(), vec!["home".into(), "nas".into()]),
            ]
        );
    }

    #[test]
    fn built_in_mailboxes_and_old_servers_are_left_out() {
        let alice = Dev::new("Alice");
        add(&alice, "home", &["sync"]);
        add(&alice, "old", &["mailbox"]);
        alice.core.with(|s| s.store.add_node("laptop", None, crate::now_ms())).unwrap();
        alice.core.set_builtin_mailbox("laptop").unwrap();
        alice.core.set_mailbox_features("laptop", &["sync".into()]).unwrap();
        assert!(lists(&alice).is_empty());

        // Marked built-in only after it said what it can do: the server that
        // was told about it is told again without it.
        let bob = Dev::new("Bob");
        add(&bob, "home", &["sync"]);
        add(&bob, "laptop", &["sync"]);
        sent(&bob);
        bob.core.set_builtin_mailbox("laptop").unwrap();
        assert_eq!(lists(&bob), vec![("home".into(), vec![])]);
    }

    #[test]
    fn removing_or_turning_off_copying_updates_the_others() {
        let alice = Dev::new("Alice");
        add(&alice, "home", &["sync"]);
        add(&alice, "rented", &["sync"]);
        sent(&alice);

        alice.core.set_mailbox_copies("rented", false).unwrap();
        assert!(!alice.core.mailbox_copies("rented").unwrap());
        assert_eq!(lists(&alice), vec![("home".into(), vec![]), ("rented".into(), vec![])]);
        sent(&alice);

        alice.core.set_mailbox_copies("rented", true).unwrap();
        assert_eq!(lists(&alice), vec![("home".into(), vec!["rented".into()]), ("rented".into(), vec!["home".into()])]);
        sent(&alice);

        alice.core.remove_mailbox("rented").unwrap();
        assert_eq!(lists(&alice), vec![("home".into(), vec![])]);
    }
}
