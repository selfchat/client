//! Backing up on a schedule: starts the backups that are due, each on its
//! own so one that fails or hangs doesn't stop the others, and sends the
//! ones for mailbox servers.

use std::sync::Weak;
use std::time::Duration;

use selfchat_proto::dm;
use selfchat_proto::node::{self, NodeRequest, NodeResponse};

use super::{net_err, Net};
use crate::backup_storage::{BackupStorageKind, Due, Holding, Outcome};
use crate::{now_ms, Error, Result};

/// How often to look for a backup that's due. A computer that slept finds
/// what it missed this soon after it's back.
const LOOK_EVERY: Duration = Duration::from_secs(20);

impl Net {
    /// Backs up to your backup storage when each one's schedule says so, and
    /// when asked.
    pub(super) async fn backup_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            match n.core.due_backups(now_ms()) {
                Ok(due) => due.into_iter().for_each(|d| n.start_backup(d)),
                Err(e) => tracing::warn!(error = %e, "couldn't look for backups to make"),
            }
            // When something changes ("Back up now", a new storage) or now
            // and then: a computer that slept finds what it missed this soon.
            let woken = async { tokio::select! { _ = n.backups_wake.notified() => {}, _ = tokio::time::sleep(LOOK_EVERY) => {} } };
            woken.await;
        }
    }

    fn start_backup(&self, due: Due) {
        let Some(running) = self.core.begin_backup(&due.id) else { return };
        let (core, net) = (self.core.clone(), self.weak());
        tokio::spawn(async move {
            match due.kind {
                BackupStorageKind::S3 | BackupStorageKind::GoogleDrive | BackupStorageKind::OneDrive => {
                    core.back_up_to_storage(&due.id, due.asked).await
                }
                BackupStorageKind::Mailbox => {
                    let Some(net) = net.upgrade() else { return };
                    let outcome = net.back_up_to_mailbox(&due.id, due.asked).await;
                    if let Err(e) = &outcome {
                        tracing::info!(error = %e, "couldn't back up to a mailbox");
                    }
                    core.backup_ended(&due.id, due.asked, &outcome);
                }
            }
            drop(running);
        });
    }

    /// Sends a fresh backup to a mailbox, unless another of your devices
    /// sent one recently enough.
    async fn back_up_to_mailbox(&self, node: &str, asked: bool) -> Result<Outcome> {
        let before = self.mailbox_holding(node).await?;
        if let Some(held) = before.filter(|h| !asked && self.core.mailbox_backup_covers(node, h.newest)) {
            return Ok(Outcome::Covered(held));
        }
        let (at, size) = self.put_backup(node).await?;
        // A mailbox from before it listed backups keeps only the last one.
        let holding = match self.mailbox_holding(node).await {
            Ok(Some(h)) => h,
            _ => Holding { newest: Some(at), bytes: size, count: 1 },
        };
        Ok(Outcome::Done { at, holding, warning: None })
    }

    /// The backups a mailbox keeps of yours; None when it can't say.
    async fn mailbox_holding(&self, node: &str) -> Result<Option<Holding>> {
        let cert = self.core.net_identity()?.cert;
        Ok(match self.node_call(node, &NodeRequest::ListBackups { cert }).await? {
            NodeResponse::Backups { backups } => {
                Some(Holding::of(&backups.iter().map(|b| (b.updated_at, b.size)).collect::<Vec<_>>()))
            }
            _ => None,
        })
    }

    /// Sends a backup, in parts. Gives when it was made and its size.
    async fn put_backup(&self, node: &str) -> Result<(i64, u64)> {
        let core = self.core.clone();
        let bytes = tokio::task::spawn_blocking(move || core.backup_to_send()).await.map_err(net_err)??;
        let at = now_ms();
        let cert = self.core.net_identity()?.cert;
        let total = bytes.len() as u64;
        let mut offset = 0usize;
        loop {
            let end = (offset + node::PART_BYTES).min(bytes.len());
            let req = NodeRequest::PutBackup { cert: cert.clone(), offset: offset as u64, data: dm::encode_bytes(&bytes[offset..end]), total };
            match self.node_call(node, &req).await? {
                NodeResponse::Ok => offset = end,
                NodeResponse::Error { message, .. } => return Err(Error::Protocol(message)),
                _ => return Err(Error::Protocol("Your mailbox gave an unexpected answer.".into())),
            }
            if end == bytes.len() {
                return Ok((at, total));
            }
        }
    }
}
