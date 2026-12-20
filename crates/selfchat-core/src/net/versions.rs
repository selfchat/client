//! Which version each of your servers runs, and whether a newer one is
//! out: community servers, mailbox servers and GIF relays.

use std::time::{Duration, Instant};

use super::Net;
use crate::VersionStatus;

/// How long a program's newest release is remembered.
const LATEST_FOR: Duration = Duration::from_secs(60 * 60);

/// A server program people run themselves, released on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Program {
    CommunityServer,
    MailboxServer,
    GifRelay,
}

impl Program {
    /// Where its releases are published; the newest one's page redirects
    /// to its tag, `v1.2.3`.
    fn releases(self) -> &'static str {
        match self {
            Program::CommunityServer => "https://github.com/selfchat/community-server/releases/latest",
            Program::MailboxServer => "https://github.com/selfchat/mailbox-server/releases/latest",
            Program::GifRelay => "https://github.com/selfchat/gif-relay/releases/latest",
        }
    }
}

/// The newest releases looked up, and when.
pub(super) type Latest = std::sync::Mutex<std::collections::HashMap<Program, (Instant, Option<String>)>>;

impl Net {
    /// `version` next to the newest release of its program.
    pub(super) async fn version_status(&self, program: Program, version: Option<String>) -> VersionStatus {
        // Nothing to compare with: don't ask.
        if version.is_none() {
            return VersionStatus { version, latest: None, outdated: false };
        }
        let latest = self.latest_release(program).await;
        let outdated = matches!((&version, &latest), (Some(v), Some(l)) if is_older(v, l));
        VersionStatus { version, latest, outdated }
    }

    /// The newest release of a program, looked up at most once an hour.
    /// None when it can't be found out (offline, or GitHub not answering).
    async fn latest_release(&self, program: Program) -> Option<String> {
        if let Some((at, latest)) = self.latest_releases.lock().expect("latest releases lock").get(&program) {
            if at.elapsed() < LATEST_FOR {
                return latest.clone();
            }
        }
        let latest = look_up(program.releases()).await;
        self.latest_releases.lock().expect("latest releases lock").insert(program, (Instant::now(), latest.clone()));
        latest
    }
}

/// The newest release's version, from where its page redirects (no
/// account or API key needed).
async fn look_up(releases: &str) -> Option<String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("selfchat")
        .build()
        .ok()?;
    let res = client.head(releases).send().await.ok()?;
    let to = res.headers().get(reqwest::header::LOCATION)?.to_str().ok()?;
    release_version(to)
}

/// `…/releases/tag/v1.2.3` → `1.2.3`.
fn release_version(location: &str) -> Option<String> {
    let tag = location.rsplit('/').next()?;
    let v = tag.strip_prefix('v')?;
    parse_version(v).map(|_| v.to_string())
}

fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    // A pre-release or build suffix doesn't count.
    let core = v.trim().split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    Some((parts.next()??, parts.next().flatten().unwrap_or(0), parts.next().flatten().unwrap_or(0)))
}

/// Whether version `a` is older than `b`; false when either can't be read.
fn is_older(a: &str, b: &str) -> bool {
    matches!((parse_version(a), parse_version(b)), (Some(a), Some(b)) if a < b)
}

#[cfg(test)]
mod tests {
    use super::{is_older, release_version};

    #[test]
    fn reads_the_newest_release_from_where_its_page_redirects() {
        let at = "https://github.com/selfchat/community-server/releases/tag/v0.5.1";
        assert_eq!(release_version(at).as_deref(), Some("0.5.1"));
        assert_eq!(release_version("https://example.net/releases/tag/v1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(release_version("https://example.net/releases"), None, "not a tag");
    }

    #[test]
    fn a_server_is_out_of_date_only_when_a_newer_version_is_out() {
        assert!(is_older("0.5.0", "0.5.1"));
        assert!(is_older("0.9.9", "0.10.0"), "numbers, not text");
        assert!(!is_older("0.5.1", "0.5.1"));
        assert!(!is_older("0.6.0", "0.5.1"), "newer than the newest release (a build of main)");
        assert!(!is_older("0.6.0-dev", "0.6.0"), "a pre-release counts as its version");
        assert!(!is_older("unknown", "0.5.1"), "can't tell");
    }
}
