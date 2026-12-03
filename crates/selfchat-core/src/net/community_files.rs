//! Files in community channels: uploading the ones you send, and fetching
//! the ones in messages to show and save.
//!
//! A community server keeps channel files as they are (channels aren't
//! end-to-end encrypted), and they aren't part of this device's chats. So a
//! fetched file is kept only for this run of the app, under
//! `community-files/`, sealed piece by piece with a key that lives in memory:
//! nothing readable is left on disk, and the folder is emptied at start.
//!
//! The app asks for a file by its id ([`Net::community_file_range`]); which
//! community it's in is remembered from the messages that carried it.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use selfchat_proto::community::{self as proto, CommunityFile, CommunityRequest, CommunityResponse};
use selfchat_proto::dm;

use super::{net_err, Net, REQUEST_TIMEOUT};
use crate::{crypto, Error, OutgoingFile, Result};

/// Plain bytes per sealed piece.
const PIECE: u64 = 1024 * 1024;
/// A nonce and a tag per piece.
const OVERHEAD: u64 = 24 + 16;
const AAD: &[u8] = b"selfchat/community-file/v1";

/// What this device knows about community files this run.
pub(crate) struct CommunityFiles {
    dir: PathBuf,
    key: crypto::Key,
    /// File id → its community and what it is, from the messages seen.
    known: Mutex<HashMap<String, (String, CommunityFile)>>,
    /// One fetch per file at a time.
    fetching: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl CommunityFiles {
    /// Files kept in `dir`, which is emptied: last run's key is gone.
    pub(crate) fn new(dir: PathBuf) -> Self {
        let _ = std::fs::remove_dir_all(&dir);
        Self { dir, key: crypto::random_key(), known: Mutex::default(), fetching: Mutex::default() }
    }

    fn path(&self, id: &str) -> PathBuf {
        // Ids are base64url from the server; anything else can't be a file name.
        let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
        self.dir.join(safe)
    }

    fn aad(i: u64) -> Vec<u8> {
        let mut aad = AAD.to_vec();
        aad.extend_from_slice(&i.to_be_bytes());
        aad
    }

    /// Bytes `start..=end` of a fetched file.
    fn read_range(&self, id: &str, size: u64, start: u64, end: u64) -> Result<Vec<u8>> {
        let mut file = std::fs::File::open(self.path(id))?;
        let end = end.min(size.saturating_sub(1));
        let mut out = Vec::with_capacity((end + 1).saturating_sub(start) as usize);
        if size == 0 || start > end {
            return Ok(out);
        }
        for i in start / PIECE..=end / PIECE {
            let plain_len = (size - i * PIECE).min(PIECE);
            let mut sealed = vec![0u8; (plain_len + OVERHEAD) as usize];
            file.seek(SeekFrom::Start(i * (PIECE + OVERHEAD)))?;
            file.read_exact(&mut sealed)?;
            let plain = crypto::open(&self.key, &sealed, &Self::aad(i))?;
            let from = if i == start / PIECE { (start % PIECE) as usize } else { 0 };
            let to = if i == end / PIECE { (end % PIECE) as usize + 1 } else { plain.len() };
            out.extend_from_slice(&plain[from..to.min(plain.len())]);
        }
        Ok(out)
    }
}

fn gone() -> Error {
    Error::Protocol("That file isn't in a community you're in.".into())
}

impl Net {
    /// Remembers which community the files in these messages are in.
    pub(crate) fn remember_community_files(&self, community: &str, messages: &[proto::Message]) {
        let mut known = self.community_files.known.lock().expect("community files lock");
        for m in messages {
            for f in &m.files {
                known.insert(f.id.clone(), (community.to_string(), f.clone()));
            }
        }
    }

    /// Whether this is a file in a community message seen this run.
    pub fn is_community_file(&self, file: &str) -> bool {
        self.community_files.known.lock().expect("community files lock").contains_key(file)
    }

    /// Uploads a file you chose for a message in `channel`; returns its id
    /// on the server.
    pub(crate) async fn upload_community_file(&self, server: &str, channel: &str, f: &OutgoingFile) -> Result<String> {
        let (mut reader, size, default_name) = crate::files::outgoing_reader(f)?;
        let name = crate::rich::clean_file_name(f.name.as_deref().unwrap_or(&default_name));
        let mime = crate::rich::clean_mime(f.mime.as_deref().filter(|m| !m.is_empty()).unwrap_or_else(|| crate::rich::mime_for(&name)));
        // Read it before connecting: a file that can't be read never half-sends.
        let mut bytes = Vec::with_capacity(size as usize);
        reader.read_to_end(&mut bytes)?;
        let req = CommunityRequest::Upload { channel: channel.into(), name, mime, size: bytes.len() as u64, width: f.width, height: f.height };
        let conn = self.community_conn(server).await?;
        let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
        send.write_all(&dm::encode_frame(&req)?).await.map_err(net_err)?;
        // A refused upload stops reading early; its answer says why.
        let wrote = send.write_all(&bytes).await;
        let _ = send.finish();
        let answer = tokio::time::timeout(REQUEST_TIMEOUT, super::community::read_frame(&mut recv)).await;
        match answer {
            Ok(Ok(body)) => match super::community::decode::<CommunityResponse>(&body)? {
                CommunityResponse::Uploaded { file } => Ok(file.id),
                CommunityResponse::Error { message, .. } => Err(Error::Protocol(message)),
                _ => Err(Error::Protocol("The community server gave an unexpected answer.".into())),
            },
            _ => {
                wrote.map_err(net_err)?;
                Err(Error::Network("The file didn't finish uploading to the community server.".into()))
            }
        }
    }

    /// Fetches a file from its community server, once per run.
    async fn fetch_community_file(&self, id: &str) -> Result<CommunityFile> {
        let (community, file) = self.community_files.known.lock().expect("community files lock").get(id).cloned().ok_or_else(gone)?;
        let path = self.community_files.path(id);
        let lock = self.community_files.fetching.lock().expect("community files lock").entry(id.to_string()).or_default().clone();
        let _held = lock.lock().await;
        if path.is_file() {
            return Ok(file);
        }
        let server = self.stored(&community)?.server;
        let mut last = Error::Network("Couldn't reach the community server.".into());
        for _ in 0..2 {
            match self.download_community_file(&server, &file, &path).await {
                Ok(()) => return Ok(file),
                Err(e @ Error::Protocol(_)) => return Err(e),
                Err(e) => {
                    last = e;
                    self.drop_community_conn(&server).await;
                }
            }
        }
        Err(last)
    }

    async fn download_community_file(&self, server: &str, file: &CommunityFile, path: &Path) -> Result<()> {
        let conn = self.community_conn(server).await?;
        let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
        send.write_all(&dm::encode_frame(&CommunityRequest::Download { file: file.id.clone() })?).await.map_err(net_err)?;
        send.finish().map_err(net_err)?;
        let body = tokio::time::timeout(REQUEST_TIMEOUT, super::community::read_frame(&mut recv))
            .await
            .map_err(|_| Error::Network("The community server took too long to answer.".into()))??;
        let size = match super::community::decode::<CommunityResponse>(&body)? {
            CommunityResponse::File { file } => file.size,
            CommunityResponse::Error { message, .. } => return Err(Error::Protocol(message)),
            _ => return Err(Error::Protocol("The community server gave an unexpected answer.".into())),
        };
        if size > proto::limits::FILE {
            return Err(Error::Protocol("That file is too big.".into()));
        }
        std::fs::create_dir_all(&self.community_files.dir)?;
        let tmp = path.with_extension("part");
        let mut out = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
        let mut buf = vec![0u8; PIECE as usize];
        let result: Result<()> = async {
            for i in 0..size.div_ceil(PIECE) {
                let want = (size - i * PIECE).min(PIECE) as usize;
                tokio::time::timeout(REQUEST_TIMEOUT, recv.read_exact(&mut buf[..want]))
                    .await
                    .map_err(|_| Error::Network("The file stopped arriving.".into()))?
                    .map_err(net_err)?;
                out.write_all(&crypto::seal(&self.community_files.key, &buf[..want], &CommunityFiles::aad(i))?)?;
            }
            out.flush()?;
            Ok(())
        }
        .await;
        drop(out);
        match result {
            Ok(()) => Ok(std::fs::rename(&tmp, path)?),
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                Err(e)
            }
        }
    }

    /// Bytes `start..=end` of a file in a community message, fetching it
    /// first if needed, with its name, type and size.
    pub async fn community_file_range(&self, id: &str, start: u64, end: u64) -> Result<(String, String, u64, Vec<u8>)> {
        let file = self.fetch_community_file(id).await?;
        let bytes = self.community_files.read_range(id, file.size, start, end)?;
        Ok((file.name, file.mime, file.size, bytes))
    }

    /// Saves a file in a community message where you chose.
    pub async fn save_community_file(&self, id: &str, to: &Path) -> Result<()> {
        let file = self.fetch_community_file(id).await?;
        let mut out = std::io::BufWriter::new(std::fs::File::create(to)?);
        let mut at = 0;
        while at < file.size {
            let end = (at + PIECE).min(file.size) - 1;
            out.write_all(&self.community_files.read_range(id, file.size, at, end)?)?;
            at = end + 1;
        }
        out.flush()?;
        Ok(())
    }
}
