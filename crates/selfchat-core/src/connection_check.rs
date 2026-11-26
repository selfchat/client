//! Settings › Connection check: what's working right now, and why when it
//! isn't, in plain words. Made from the network status (iroh's report on
//! this network) and your mailboxes, so it can be tested without a network.

use crate::store::NodeRow;
use crate::{CheckItem, CheckState, NetworkStatus};

/// A mailbox that answered within this long counts as online.
const MAILBOX_ONLINE_MS: i64 = 2 * 60 * 1000;
/// A home relay further than this is worth mentioning.
const FAR_RELAY_MS: u32 = 150;

fn item(group: &str, id: &str, label: &str, state: CheckState, detail: impl Into<String>) -> CheckItem {
    CheckItem { id: id.into(), label: label.into(), state, detail: detail.into(), fix: None, fix_page: None, group: group.into() }
}

/// The check's lines, in order: this device, reaching friends, mailboxes.
pub(crate) fn check_items(net: &NetworkStatus, mailboxes: &[NodeRow], builtin_on: bool, now: i64) -> Vec<CheckItem> {
    use CheckState::*;
    let mut out = vec![item("device", "keys", "Your account is on this device", Ok, "Your keys are in this device's secure storage.")];

    // This device.
    out.push(if !net.started {
        item("device", "internet", "Internet", Problem, "Networking hasn't started yet.")
    } else if net.captive_portal {
        item(
            "device",
            "internet",
            "Internet",
            Warning,
            "A sign-in page (like a hotel's or café's Wi-Fi) is in the way. Open a browser and sign in.",
        )
    } else if net.online {
        item("device", "internet", "Internet", Ok, "Connected.")
    } else {
        item("device", "internet", "Internet", Problem, "This device is offline. Messages wait in your outbox and send when you're back.")
    });
    if net.online {
        let far = net.relay_ms.map(|ms| format!(", {ms} ms away")).unwrap_or_default();
        out.push(match (&net.relay, net.own_relay) {
            (Some(r), true) => item("device", "relay", "Relay", Ok, format!("Your mailbox server's relay, {r}{far}.")),
            (Some(r), false) if net.relay_ms.is_some_and(|ms| ms > FAR_RELAY_MS) => item(
                "device",
                "relay",
                "Relay",
                Warning,
                format!("{r}{far}. Calls that can't go direct are slow through a relay this far away. Run your own relay on a mailbox server near you."),
            ),
            (Some(r), false) => item("device", "relay", "Relay", Ok, format!("{r}{far}. Used only when a direct connection isn't possible.")),
            (None, _) => item("device", "relay", "Relay", Warning, "No relay reached yet. Direct connections still work."),
        });
    }

    // Reaching friends.
    out.push(item(
        "friends",
        "find",
        "Friends can find you",
        if net.published { Ok } else { Warning },
        if net.published {
            "Your address is published, so friends can find you from anywhere."
        } else {
            "Publishing your address. Friends on your Wi-Fi can already find you."
        },
    ));
    out.push(match (net.udp, net.strict_nat) {
        _ if !net.online => item("friends", "direct", "Direct connections", NotYet, "Checked once you're online."),
        (None, _) => item("friends", "direct", "Direct connections", NotYet, "Checking this network…"),
        (Some(false), _) => item(
            "friends",
            "direct",
            "Direct connections",
            Problem,
            "This network blocks the traffic direct connections need (UDP), so messages and calls all go through a relay. A strict firewall, a work network or a VPN can do this.",
        ),
        (Some(true), Some(true)) => item(
            "friends",
            "direct",
            "Direct connections",
            Warning,
            "Your router gives each connection a different outside address (a strict or carrier-grade NAT, common on mobile data). Friends behind a similar router reach you through a relay, so calls with them have more delay.",
        ),
        (Some(true), _) => item(
            "friends",
            "direct",
            "Direct connections",
            Ok,
            "Your network allows them. Calls and messages go straight to your friends when their network allows it too.",
        ),
    });
    if net.tailscale {
        out.push(item("friends", "tailscale", "Tailscale", Ok, "Found. Your devices on it connect directly, wherever they are."));
    }

    // Mailboxes.
    if mailboxes.is_empty() {
        out.push(if builtin_on {
            item("mailboxes", "mailbox", "Mailbox", Warning, "The built-in mailbox is starting.")
        } else {
            CheckItem {
                fix: Some("Set one up".into()),
                fix_page: Some("node".into()),
                ..item("mailboxes", "mailbox", "Mailbox", Warning, "Without one, messages wait until you and your friend are both online.")
            }
        });
    }
    for m in mailboxes {
        let online = m.last_seen.is_some_and(|t| now - t < MAILBOX_ONLINE_MS);
        let name = m.name.clone().unwrap_or_else(|| if m.builtin_device.is_some() { "Built-in mailbox".into() } else { "Mailbox server".into() });
        out.push(CheckItem {
            fix: (!online).then(|| "Open".into()),
            fix_page: (!online).then(|| format!("node/{}", m.id)),
            ..item(
                "mailboxes",
                &format!("mailbox-{}", m.id),
                &name,
                if online { Ok } else { Warning },
                if online {
                    "Online. It holds your messages while you're away."
                } else if m.builtin_device.is_some() {
                    "Not answering. It's only on while the computer it runs on is on and selfchat is open."
                } else {
                    "Not answering. Check the server is switched on and connected."
                },
            )
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn online() -> NetworkStatus {
        NetworkStatus {
            started: true,
            online: true,
            relay: Some("euc1-1.relay.n0.iroh.link".into()),
            published: true,
            udp: Some(true),
            strict_nat: Some(false),
            relay_ms: Some(40),
            ..Default::default()
        }
    }

    fn by_id<'a>(items: &'a [CheckItem], id: &str) -> &'a CheckItem {
        items.iter().find(|i| i.id == id).unwrap_or_else(|| panic!("no {id}"))
    }

    #[test]
    fn a_good_network_is_all_ok() {
        let items = check_items(&online(), &[], true, 0);
        assert!(items.iter().all(|i| i.state == CheckState::Ok || i.id == "mailbox"), "{items:?}");
        assert!(by_id(&items, "relay").detail.contains("40 ms away"));
        assert!(!items.iter().any(|i| i.id == "tailscale"), "Tailscale only shows when it's found");
    }

    #[test]
    fn says_why_connections_arent_direct() {
        let blocked = check_items(&NetworkStatus { udp: Some(false), ..online() }, &[], true, 0);
        assert_eq!(by_id(&blocked, "direct").state, CheckState::Problem);
        let strict = check_items(&NetworkStatus { strict_nat: Some(true), ..online() }, &[], true, 0);
        assert_eq!(by_id(&strict, "direct").state, CheckState::Warning);
        assert!(by_id(&strict, "direct").detail.contains("NAT"));
    }

    #[test]
    fn a_far_relay_suggests_your_own_and_your_own_is_named() {
        let far = check_items(&NetworkStatus { relay_ms: Some(220), ..online() }, &[], true, 0);
        assert_eq!(by_id(&far, "relay").state, CheckState::Warning);
        assert!(by_id(&far, "relay").detail.contains("your own relay"));
        let own = check_items(&NetworkStatus { relay_ms: Some(220), own_relay: true, relay: Some("relay.example.org".into()), ..online() }, &[], true, 0);
        assert_eq!(by_id(&own, "relay").state, CheckState::Ok);
        assert!(by_id(&own, "relay").detail.starts_with("Your mailbox server's relay, relay.example.org"));
    }

    #[test]
    fn offline_and_sign_in_pages() {
        let off = check_items(&NetworkStatus { online: false, ..online() }, &[], true, 0);
        assert_eq!(by_id(&off, "internet").state, CheckState::Problem);
        assert!(!off.iter().any(|i| i.id == "relay"));
        let portal = check_items(&NetworkStatus { captive_portal: true, ..online() }, &[], true, 0);
        assert!(by_id(&portal, "internet").detail.contains("sign in"));
    }

    #[test]
    fn each_mailbox_has_a_line() {
        let now = 10 * 60 * 1000;
        let row = |id: &str, seen: Option<i64>, builtin: bool| NodeRow {
            id: id.into(),
            relay: None,
            added_at: 0,
            last_seen: seen,
            name: None,
            features: vec![],
            added_by: None,
            builtin_device: builtin.then(|| "dev".into()),
        };
        let items = check_items(&online(), &[row("a", Some(now - 1000), false), row("b", None, true)], false, now);
        let a = by_id(&items, "mailbox-a");
        assert_eq!((a.label.as_str(), a.state), ("Mailbox server", CheckState::Ok));
        let b = by_id(&items, "mailbox-b");
        assert_eq!((b.label.as_str(), b.state), ("Built-in mailbox", CheckState::Warning));
        assert_eq!(b.fix_page.as_deref(), Some("node/b"));
        let none = check_items(&online(), &[], false, now);
        assert_eq!(by_id(&none, "mailbox").fix_page.as_deref(), Some("node"));
    }
}
