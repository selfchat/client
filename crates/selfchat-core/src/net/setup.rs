//! Setting up a mailbox server with one pasted command, and what the details
//! page shows about each of your mailboxes.
//!
//! The app makes a setup token ([`SetupToken`]) and shows a `docker run` or
//! install command holding it. The node starts with it, connects to this
//! device under [`setup::ALPN`] and proves it was given the token; this
//! device answers and pairs with it as usual. No QR code, no `pair` step.
//! The token is kept until a node uses it, it's cancelled, or it expires.

use iroh::endpoint::Connection;
use iroh::{EndpointAddr, TransportAddr};
use selfchat_proto::dm;
use selfchat_proto::identity::IdentityId;
use selfchat_proto::node::{NodeRequest, NodeResponse};
use selfchat_proto::setup::{self, SetupHello, SetupReply, SetupToken};

use super::{device_of, net_err, read_frame, Net, REQUEST_TIMEOUT};
use crate::{now_ms, Error, MailboxConnection, MailboxDetails, MailboxDevice, MailboxHolds, MailboxSetup, MailboxSetupState, Result};

/// The selfchat-server release this app is built against (the selfchat-proto
/// version it pins), for the installer's download link. Bump it with the pin.
pub const SERVER_RELEASE: &str = "0.15.0";

/// How a setup is going, for the app to show.
#[derive(Debug, Default)]
pub(super) struct SetupProgress {
    paired: Option<String>,
    error: Option<String>,
}

impl Net {
    /// The token for a new server: the one still waiting, or a new one.
    pub fn start_setup(&self) -> Result<MailboxSetup> {
        let token = match self.core.pending_setup()? {
            Some(t) => t,
            None => {
                let device = IdentityId::decode(&device_of(&self.endpoint.id())).ok_or(Error::Crypto)?;
                let relay = self.endpoint.addr().relay_urls().next().map(|u| u.to_string());
                let t = SetupToken::generate(&device, relay, now_ms() + setup::DEFAULT_TTL_MS);
                self.core.set_pending_setup(Some(&t))?;
                t
            }
        };
        *self.setup.lock().expect("setup lock") = SetupProgress::default();
        Ok(MailboxSetup { token: token.encode(), expires: token.expires, server_version: SERVER_RELEASE.into() })
    }

    /// Stops waiting: a server started with the token is refused.
    pub fn cancel_setup(&self) -> Result<()> {
        self.core.set_pending_setup(None)?;
        *self.setup.lock().expect("setup lock") = SetupProgress::default();
        Ok(())
    }

    pub fn setup_state(&self) -> MailboxSetupState {
        let waiting = self.core.pending_setup().ok().flatten().map(|t| MailboxSetup {
            token: t.encode(),
            expires: t.expires,
            server_version: SERVER_RELEASE.into(),
        });
        let p = self.setup.lock().expect("setup lock");
        MailboxSetupState { waiting, paired: p.paired.clone(), error: p.error.clone() }
    }

    /// A node connecting under the setup ALPN: check its proof, answer, and
    /// pair with it.
    pub(super) async fn serve_setup(&self, conn: Connection) {
        let node = device_of(&conn.remote_id());
        let hello = async {
            let (send, mut recv) = conn.accept_bi().await.map_err(net_err)?;
            let body = read_frame(&mut recv).await?;
            Ok::<_, Error>((send, dm::decode_frame_body::<SetupHello>(&body)?))
        };
        let Ok(Ok((mut send, hello))) = tokio::time::timeout(REQUEST_TIMEOUT, hello).await else { return };
        let token = self.core.pending_setup().ok().flatten();
        // The node that connected must be the one the proof is for.
        let token = token.filter(|t| hello.node == node && t.verify(&hello, now_ms()));
        let reply = if token.is_some() { SetupReply::Ok } else { SetupReply::Refused };
        if let Ok(frame) = dm::encode_frame(&reply) {
            let _ = send.write_all(&frame).await;
            let _ = send.finish();
            // Until the node has read it.
            let _ = tokio::time::timeout(REQUEST_TIMEOUT, send.stopped()).await;
        }
        let Some(token) = token else {
            tracing::info!(%node, "refused a server setup: no matching token");
            return;
        };
        // One use only.
        let _ = self.core.set_pending_setup(None);

        // It reached us, so we know where it is: the paths it came in on,
        // and its relay.
        if let Ok(id) = super::endpoint_id(&node) {
            let mut addr = EndpointAddr::new(id);
            for path in conn.paths().iter() {
                if let TransportAddr::Ip(a) = path.remote_addr() {
                    addr = addr.with_ip_addr(*a);
                }
            }
            if let Some(Ok(url)) = hello.relay.as_deref().map(|r| r.parse::<iroh::RelayUrl>()) {
                addr = addr.with_relay_url(url);
            }
            self.hints.add_endpoint_info(addr);
        }
        let result = self.pair_with(&node, hello.relay.as_deref(), &token.code).await;
        {
            let mut p = self.setup.lock().expect("setup lock");
            match &result {
                Ok(()) => *p = SetupProgress { paired: Some(node.clone()), error: None },
                Err(e) => p.error = Some(e.to_string()),
            }
        }
        if let Err(e) = result {
            tracing::warn!(%node, error = %e, "couldn't pair with the server being set up");
        }
        self.core.emit(crate::CoreEvent::Network);
    }

    /// Asks a mailbox what it is and what it holds, and how this device
    /// reaches it. Owner commands waiting for it go first, so a new name
    /// shows straight away.
    pub async fn mailbox_details(&self, id: &str) -> Result<MailboxDetails> {
        self.send_commands(Some(id)).await;
        let cert = self.core.net_identity()?.cert;
        let mut details = MailboxDetails { node: self.find_mailbox(id)?, version: None, started_at: None, connection: None, holds: None, error: None };
        match self.node_call(id, &NodeRequest::Info).await {
            Ok(NodeResponse::Info { version, features, .. }) => {
                self.core.mailbox_seen(id);
                details.version = Some(version);
                let _ = self.core.set_mailbox_info(id, details.node.name.as_deref(), Some(&features));
            }
            Ok(other) => details.error = Some(format!("It gave an unexpected answer: {other:?}")),
            Err(e) => details.error = Some(e.to_string()),
        }
        if details.error.is_none() {
            match self.node_call(id, &NodeRequest::Status { cert }).await {
                Ok(NodeResponse::Status { status }) => {
                    details.started_at = status.started_at;
                    if self.find_mailbox(id)?.features.iter().any(|f| f == "name") {
                        let _ = self.core.set_mailbox_info(id, status.name.as_deref(), None);
                    }
                    let mine = self.core.devices().unwrap_or_default();
                    let devices = status
                        .devices
                        .into_iter()
                        .map(|d| {
                            let known = mine.iter().find(|m| m.id == d.device);
                            MailboxDevice {
                                name: known.map_or_else(|| "A device you removed".to_owned(), |m| m.name.clone()),
                                this_device: known.is_some_and(|m| m.this_device),
                                id: d.device,
                                last_seen: d.last_seen,
                                waiting: d.waiting,
                            }
                        })
                        .collect();
                    details.holds = Some(MailboxHolds {
                        devices,
                        mail_waiting: status.mail_waiting,
                        mail_bytes: status.mail_bytes,
                        files: status.files,
                        file_bytes: status.file_bytes,
                        backups: status.backups,
                        backup_bytes: status.backup_bytes,
                        disk_used: status.disk_used,
                        disk_free: status.disk_free,
                    });
                }
                Ok(NodeResponse::Error { message, .. }) => details.error = Some(message),
                Ok(_) => {}
                Err(e) => details.error = Some(e.to_string()),
            }
        }
        details.connection = self.mailbox_connection(id);
        details.node = self.find_mailbox(id)?;
        Ok(details)
    }

    fn find_mailbox(&self, id: &str) -> Result<crate::Mailbox> {
        self.core
            .mailboxes()?
            .into_iter()
            .find(|n| n.id == id)
            .ok_or_else(|| Error::Protocol("That mailbox is gone.".into()))
    }

    /// The path this device's connection to a mailbox uses right now.
    fn mailbox_connection(&self, id: &str) -> Option<MailboxConnection> {
        let eid = super::endpoint_id(id).ok()?;
        let conn = self.node_conns.lock().expect("node conns lock").get(&eid).cloned()?;
        let paths = conn.paths();
        let path = paths.iter().find(|p| p.is_selected())?;
        let via = match path.remote_addr() {
            TransportAddr::Ip(a) => Some(a.to_string()),
            TransportAddr::Relay(url) => url.host_str().map(str::to_owned),
            _ => None,
        };
        Some(MailboxConnection { direct: path.is_ip(), rtt_ms: u32::try_from(path.rtt().as_millis()).ok(), via })
    }
}

#[cfg(test)]
mod tests {
    /// The installer link names the server release this app is built
    /// against: it must move with the selfchat-proto pin, or the link
    /// points at a release that doesn't exist.
    #[test]
    fn server_release_matches_the_pinned_protocol() {
        let lock = include_str!("../../../../Cargo.lock");
        let pinned = lock
            .split("[[package]]")
            .find(|p| p.contains("name = \"selfchat-proto\""))
            .and_then(|p| p.lines().find_map(|l| l.strip_prefix("version = \"")))
            .map(|v| v.trim_end_matches('"'))
            .expect("selfchat-proto in Cargo.lock");
        assert_eq!(super::SERVER_RELEASE, pinned, "bump SERVER_RELEASE with the selfchat-proto pin");
    }
}
