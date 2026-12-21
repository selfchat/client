//! Link previews, fetched by the sender's device only, so people reading
//! the message never contact the site.
//!
//! Reads the page's Open Graph tags (title, description, site, picture),
//! recognises YouTube videos and posts on X, and treats links to pictures as
//! pictures. The app shrinks the picture before attaching the preview to the message.

use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_PAGE: usize = 1024 * 1024;
const MAX_IMAGE: usize = 8 * 1024 * 1024;

/// What a link points to, before the picture is shrunk.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site: Option<String>,
    /// The page's picture (or the picture the link points to), as a data
    /// URL, full size.
    pub image: Option<String>,
    pub is_image: bool,
    /// e.g. `youtube:dQw4w9WgXcQ`.
    pub video: Option<String>,
    /// The link is a video file itself (an .mp4 or the like): the app
    /// downloads it with [`download_video`] and sends it as a file.
    #[serde(default)]
    pub is_video_file: bool,
    /// The link is a GIF itself. A preview picture would lose its
    /// animation, so the app downloads it with [`download_video`] and sends
    /// it as a file, like a GIF you pick yourself.
    #[serde(default)]
    pub is_gif: bool,
}

/// The first http(s) link in some text.
pub fn first_link(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || c == '<' || c == '>')
        .find(|w| w.starts_with("https://") || w.starts_with("http://"))
        .map(|w| w.trim_end_matches(['.', ',', ')', '!', '?', ';', ':', '"', '\'']).to_owned())
        .filter(|w| url::Url::parse(w).is_ok())
}

/// The YouTube video id in a link, if it's a video.
pub fn youtube_id(link: &str) -> Option<String> {
    let u = url::Url::parse(link).ok()?;
    let host = u.host_str()?.trim_start_matches("www.").trim_start_matches("m.");
    let id = match host {
        "youtu.be" => u.path_segments()?.next().map(str::to_owned),
        "youtube.com" | "music.youtube.com" | "youtube-nocookie.com" => {
            let mut segs = u.path_segments()?;
            match segs.next()? {
                "watch" => u.query_pairs().find(|(k, _)| k == "v").map(|(_, v)| v.into_owned()),
                "shorts" | "embed" | "live" => segs.next().map(str::to_owned),
                _ => None,
            }
        }
        _ => None,
    }?;
    (6..=20)
        .contains(&id.len())
        .then_some(())
        .filter(|_| id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
        .map(|_| id)
}

/// Whether a link goes to X, under either of its names.
fn on_x(link: &url::Url) -> bool {
    let host = link.host_str().unwrap_or("");
    let host = ["www.", "mobile.", "m."].iter().find_map(|p| host.strip_prefix(p)).unwrap_or(host);
    matches!(host, "x.com" | "twitter.com")
}

/// The number of the post a link goes to, if it's a post on X:
/// `x.com/<name>/status/<number>`, or `x.com/i/web/status/<number>`.
fn x_post_id(link: &url::Url) -> Option<String> {
    if !on_x(link) {
        return None;
    }
    let segs: Vec<&str> = link.path_segments()?.collect();
    let id = match segs[..] {
        ["i", "web", "status", id, ..] | [_, "status" | "statuses", id, ..] => id,
        _ => return None,
    };
    ((1..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())).then(|| id.to_owned())
}

/// What X's oEmbed service says about a post.
#[derive(Deserialize)]
struct XPost {
    author_name: String,
    author_url: String,
    /// The post as a quote: its words in the first paragraph.
    html: String,
}

impl XPost {
    /// "Alice (@alice)".
    fn title(&self) -> String {
        let handle = self.author_url.trim_end_matches('/').rsplit('/').next().unwrap_or("");
        match (self.author_name.trim(), handle) {
            (name, "") => name.to_owned(),
            ("", handle) => format!("@{handle}"),
            (name, handle) => format!("{name} (@{handle})"),
        }
    }

    /// The post's words, on their own lines, without the short links X adds
    /// at the end for its pictures.
    fn words(&self) -> Option<String> {
        let start = self.html.find("<p")?;
        let start = start + self.html[start..].find('>')? + 1;
        let html = &self.html[start..start + self.html[start..].find("</p>")?];
        let mut text = String::with_capacity(html.len());
        let mut rest = html;
        while let Some(i) = rest.find('<') {
            text.push_str(&rest[..i]);
            let Some(end) = rest[i..].find('>') else { break };
            if rest[i..].starts_with("<br") {
                text.push('\n');
            }
            rest = &rest[i + end + 1..];
        }
        text.push_str(rest);
        let text = unescape(&text);
        let mut text = text.trim();
        while let Some(i) = text.rfind("https://t.co/").into_iter().chain(text.rfind("pic.twitter.com/")).chain(text.rfind("pic.x.com/")).max() {
            if text[i..].contains(char::is_whitespace) {
                break;
            }
            text = text[..i].trim_end();
        }
        (!text.is_empty()).then(|| text.to_owned())
    }
}

/// A post on X. Its page only holds the post for browsers that run its
/// code, so the words come from X's own service for showing posts elsewhere
/// (oEmbed), and the picture from the address its page names. Fails when the
/// post is gone or not public.
async fn x_post(client: &reqwest::Client, link: &str, id: &str) -> Result<LinkPreview> {
    let words = url::Url::parse_with_params(
        "https://publish.x.com/oembed",
        [("url", format!("https://x.com/i/status/{id}").as_str()), ("omit_script", "1"), ("dnt", "1")],
    )
    .map_err(|e| Error::Protocol(format!("That isn't a link: {e}")))?;
    let picture = format!("https://jf.x.com/images/media-preview/{id}");
    let (words, picture) = tokio::join!(get_limited(client, words.as_str(), MAX_PAGE), get_limited(client, &picture, MAX_IMAGE));
    let post: XPost = serde_json::from_slice(&words?.1).map_err(|e| Error::Network(format!("Couldn't read the post: {e}")))?;
    Ok(LinkPreview {
        url: link.to_owned(),
        title: Some(post.title()),
        description: post.words(),
        site: Some("X".into()),
        // A post without one has none to give.
        image: picture.ok().and_then(|(mime, bytes)| data_url(&mime, &bytes)),
        ..Default::default()
    })
}

/// Whether an address is on the public internet. Previews never fetch
/// from your own network (your router, a printer, another computer), or
/// a page you link to could make your device fetch something local and
/// send it to the chat as the preview.
pub(crate) fn public_ip(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || o[0] == 0
                // Shared address space (carrier NAT, and Tailscale).
                || (o[0] == 100 && (64..128).contains(&o[1]))
                // Benchmarking and reserved.
                || (o[0] == 198 && (18..20).contains(&o[1]))
                // IETF protocol assignments (192.0.0.0/24).
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(v4));
            }
            let s = v6.segments();
            // Addresses that carry an IPv4 address inside: judged by it.
            // NAT64 (64:ff9b::/96), 6to4 (2002::/16) and IPv4-compatible (::/96).
            let embedded = |a: u16, b: u16| std::net::Ipv4Addr::new((a >> 8) as u8, a as u8, (b >> 8) as u8, b as u8);
            if s[0] == 0x0064 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
                return public_ip(IpAddr::V4(embedded(s[6], s[7])));
            }
            if s[0] == 0x2002 {
                return public_ip(IpAddr::V4(embedded(s[1], s[2])));
            }
            if s[..6] == [0, 0, 0, 0, 0, 0] {
                return public_ip(IpAddr::V4(embedded(s[6], s[7])));
            }
            // Teredo (2001::/32) hides a client address; never fetched.
            if s[0] == 0x2001 && s[1] == 0 {
                return false;
            }
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique local (fc00::/7) and link-local (fe80::/10).
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                // Documentation (2001:db8::/32).
                || (s[0] == 0x2001 && s[1] == 0x0db8))
        }
    }
}

/// Whether a link may be fetched: http(s), and if its host is an address,
/// a public one. Names are checked when they're looked up ([`PublicOnly`]).
fn fetchable(url: &url::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && match url.host() {
            Some(url::Host::Ipv4(ip)) => public_ip(ip.into()),
            Some(url::Host::Ipv6(ip)) => public_ip(ip.into()),
            Some(url::Host::Domain(d)) => !d.eq_ignore_ascii_case("localhost") && !d.to_ascii_lowercase().ends_with(".localhost"),
            None => false,
        }
}

/// Looks names up, keeping only public addresses.
struct PublicOnly;

impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|a| public_ip(a.ip()))
                .collect();
            if addrs.is_empty() {
                return Err("that address isn't on the public internet".into());
            }
            let addrs: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(addrs)
        })
    }
}

/// Follows up to 5 redirects, each to a link [`fetchable`] allows.
fn redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            attempt.error("too many redirects")
        } else if !fetchable(attempt.url()) {
            attempt.error("that address isn't on the public internet")
        } else {
            attempt.follow()
        }
    })
}

fn client() -> Result<reqwest::Client> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(redirects())
        .dns_resolver(std::sync::Arc::new(PublicOnly))
        // Straight to the site: a system proxy would fetch it without our
        // public-address check.
        .no_proxy()
        // Many sites only fill in their preview tags for link-preview
        // crawlers they recognise; "like Twitterbot" is how preview fetchers
        // usually ask for them.
        .user_agent("Mozilla/5.0 (compatible; selfchat link preview; like Twitterbot)")
        .build()
        .map_err(|e| Error::Network(format!("Couldn't load the page: {e}")))
}

/// Starts a GET and gives the response with its type (lowercase, no
/// parameters).
async fn open(client: &reqwest::Client, url: &str) -> Result<(String, reqwest::Response)> {
    let parsed = url::Url::parse(url).map_err(|_| Error::Protocol("That isn't a link.".into()))?;
    if !fetchable(&parsed) {
        return Err(Error::Network("That address isn't on the public internet.".into()));
    }
    let resp = client.get(url).send().await.map_err(|e| Error::Network(format!("Couldn't load the page: {e}")))?;
    if !resp.status().is_success() {
        return Err(Error::Network(format!("the site answered {}", resp.status())));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    Ok((mime, resp))
}

async fn get_limited(client: &reqwest::Client, url: &str, max: usize) -> Result<(String, Vec<u8>)> {
    let (mime, resp) = open(client, url).await?;
    read_limited(mime, resp, max).await
}

async fn read_limited(mime: String, mut resp: reqwest::Response, max: usize) -> Result<(String, Vec<u8>)> {
    let mut body = Vec::new();
    loop {
        let chunk = match resp.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            // A page cut off part-way still has its head; that's enough.
            Err(_) if mime.starts_with("text/html") && !body.is_empty() => break,
            Err(e) => return Err(Error::Network(format!("Couldn't load the page: {e}"))),
        };
        body.extend_from_slice(&chunk);
        if body.len() > max {
            if mime.starts_with("text/html") {
                break; // The head is enough.
            }
            return Err(Error::Network("That page is too large to preview.".into()));
        }
    }
    Ok((mime, body))
}

fn data_url(mime: &str, bytes: &[u8]) -> Option<String> {
    matches!(mime, "image/png" | "image/jpeg" | "image/webp" | "image/gif")
        .then(|| format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Decodes the HTML entities that show up in titles: the common named ones
/// and numbered ones (`&#064;`, `&#x2022;`).
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        // By bytes: cutting the text at 12 could land inside an emoji.
        let Some(end) = rest.bytes().take(12).position(|b| b == b';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let name = &rest[1..end];
        let ch = match name {
            "amp" => Some('&'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "nbsp" => Some(' '),
            _ => name
                .strip_prefix("#x")
                .or_else(|| name.strip_prefix("#X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// `content` of `<meta property|name="key" ...>`.
fn meta(html: &str, keys: &[&str]) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    for key in keys {
        let mut from = 0;
        while let Some(i) = lower[from..].find("<meta") {
            let start = from + i;
            let end = lower[start..].find('>').map(|e| start + e).unwrap_or(lower.len());
            let tag = &html[start..end];
            let tag_l = &lower[start..end];
            let names = [format!("property=\"{key}\""), format!("name=\"{key}\""), format!("property='{key}'"), format!("name='{key}'")];
            if names.iter().any(|n| tag_l.contains(n.as_str())) {
                if let Some(c) = attr(tag, tag_l, "content") {
                    return Some(unescape(&c));
                }
            }
            from = end;
        }
    }
    None
}

fn attr(tag: &str, tag_l: &str, name: &str) -> Option<String> {
    for q in ['"', '\''] {
        let pat = format!("{name}={q}");
        if let Some(i) = tag_l.find(&pat) {
            let rest = &tag[i + pat.len()..];
            return rest.find(q).map(|e| rest[..e].to_owned());
        }
    }
    None
}

fn title_tag(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let close = lower[open_end..].find("</title>")? + open_end;
    Some(unescape(html[open_end..close].trim()))
}

/// Video files that play in the app.
const VIDEO_TYPES: &[&str] = &["video/mp4", "video/webm", "video/quicktime", "video/x-m4v", "video/ogg"];

/// Downloads a link to a video or a GIF into `dir` to send as a file, up to
/// `max` bytes. Returns where it went, or nothing when the link is neither.
pub async fn download_video(link: &str, dir: &std::path::Path, max: u64) -> Result<Option<std::path::PathBuf>> {
    use std::io::Write as _;
    let parsed = url::Url::parse(link).map_err(|_| Error::Protocol("That isn't a link.".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Ok(None);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10 * 60))
        .connect_timeout(TIMEOUT)
        .redirect(redirects())
        .dns_resolver(std::sync::Arc::new(PublicOnly))
        // Straight to the site: a system proxy would fetch it without our
        // public-address check.
        .no_proxy()
        .user_agent("Mozilla/5.0 (compatible; selfchat link preview; like Twitterbot)")
        .build()
        .map_err(|e| Error::Network(format!("Couldn't load the video: {e}")))?;
    let (mime, mut resp) = open(&client, link).await?;
    if !VIDEO_TYPES.contains(&mime.as_str()) && mime != "image/gif" {
        return Ok(None);
    }
    if resp.content_length().is_some_and(|n| n > max) {
        return Err(Error::Protocol("That video is too big to send.".into()));
    }
    let ext = match mime.as_str() {
        "image/gif" => "gif",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "video/ogg" => "ogv",
        _ => "mp4",
    };
    // The link's own file name, made safe, with the right ending.
    let stem: String = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .and_then(|n| n.rsplit_once('.').map(|(a, _)| a).or(Some(n)))
        .unwrap_or("video")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || "-_ ".contains(*c))
        .take(60)
        .collect();
    let stem = if stem.trim().is_empty() { "video".to_owned() } else { stem };
    std::fs::create_dir_all(dir)?;
    let path = dir.join(format!("{}-{stem}.{ext}", uuid::Uuid::new_v4().simple()));
    let mut file = std::fs::File::create(&path)?;
    let mut size = 0u64;
    let done = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| Error::Network(format!("The video stopped downloading: {e}")))? {
            size += chunk.len() as u64;
            if size > max {
                return Err(Error::Protocol("That video is too big to send.".into()));
            }
            file.write_all(&chunk)?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = done {
        let _ = std::fs::remove_file(&path);
        return Err(e);
    }
    Ok(Some(path))
}

/// Fetches a preview for `link`. Only http(s).
pub async fn link_preview(link: &str) -> Result<LinkPreview> {
    let parsed = url::Url::parse(link).map_err(|_| Error::Protocol("That isn't a link.".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(Error::Protocol("Only web links get previews.".into()));
    }
    let client = client()?;
    if let Some(id) = x_post_id(&parsed) {
        return x_post(&client, link, &id).await;
    }
    let (mime, resp) = open(&client, link).await?;
    let mut p = LinkPreview { url: link.to_owned(), video: youtube_id(link).map(|id| format!("youtube:{id}")), ..Default::default() };
    if VIDEO_TYPES.contains(&mime.as_str()) {
        // Not read here: the app downloads it to send as a file.
        p.is_video_file = true;
        p.site = parsed.host_str().map(|h| h.trim_start_matches("www.").to_owned());
        return Ok(p);
    }
    if mime == "image/gif" {
        // Not read here: the app downloads it to send as a file.
        p.is_gif = true;
        p.is_image = true;
        p.site = parsed.host_str().map(str::to_owned);
        return Ok(p);
    }
    let (mime, body) = read_limited(mime, resp, MAX_PAGE.max(MAX_IMAGE)).await?;
    if mime.starts_with("image/") {
        p.is_image = true;
        p.image = data_url(&mime, &body);
        p.site = parsed.host_str().map(str::to_owned);
        return Ok(p);
    }
    if !mime.starts_with("text/html") && !mime.is_empty() {
        return Ok(p);
    }
    let html = String::from_utf8_lossy(&body[..body.len().min(MAX_PAGE)]).into_owned();
    p.title = meta(&html, &["og:title", "twitter:title"])
        // X's other pages are all just called "X": no preview says more.
        .or_else(|| title_tag(&html).filter(|_| !on_x(&parsed)));
    p.description = meta(&html, &["og:description", "twitter:description", "description"]);
    p.site = meta(&html, &["og:site_name"]).or_else(|| parsed.host_str().map(|h| h.trim_start_matches("www.").to_owned()));
    if let Some(img) = meta(&html, &["og:image:secure_url", "og:image", "twitter:image"]) {
        if let Ok(img_url) = parsed.join(&img) {
            if matches!(img_url.scheme(), "http" | "https") {
                if let Ok((m, bytes)) = get_limited(&client, img_url.as_str(), MAX_IMAGE).await {
                    p.image = data_url(&m, &bytes);
                }
            }
        }
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_only_fetch_from_the_public_internet() {
        for local in ["http://127.0.0.1/", "http://192.168.1.1/admin", "http://10.0.0.5/", "http://[::1]/", "http://169.254.169.254/latest", "http://100.100.100.100/", "http://localhost:8080/", "file:///etc/passwd", "http://[fd00::1]/"] {
            assert!(!fetchable(&url::Url::parse(local).unwrap()), "{local}");
        }
        for public in ["https://example.com/", "http://93.184.215.14/", "https://[2606:2800:21f:cb07:6820:80da:af6b:8b2c]/"] {
            assert!(fetchable(&url::Url::parse(public).unwrap()), "{public}");
        }
        assert!(!public_ip("::ffff:192.168.0.1".parse().unwrap()), "IPv4 inside IPv6 counts as itself");
        // Other ways of carrying IPv4 inside IPv6 count as the address inside.
        for hidden in ["64:ff9b::7f00:1", "64:ff9b::c0a8:101", "2002:c0a8:101::1", "2002:7f00:1::", "::c0a8:101", "2001:0:4136:e378::1", "192.0.0.8"] {
            assert!(!public_ip(hidden.parse().unwrap()), "{hidden}");
        }
        assert!(public_ip("64:ff9b::5db8:d70e".parse().unwrap()), "NAT64 to a public address is public");
    }

    #[test]
    fn finds_links_and_videos() {
        assert_eq!(first_link("look: https://example.com/a?b=1, nice").as_deref(), Some("https://example.com/a?b=1"));
        assert_eq!(first_link("no links here"), None);
        assert_eq!(youtube_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(youtube_id("https://youtu.be/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(youtube_id("https://youtube.com/shorts/abcDEF12345").as_deref(), Some("abcDEF12345"));
        assert_eq!(youtube_id("https://example.com/watch?v=dQw4w9WgXcQ"), None);
    }

    #[test]
    fn finds_posts_on_x() {
        let id = |link: &str| x_post_id(&url::Url::parse(link).unwrap());
        for link in [
            "https://x.com/alice/status/2134973316179833018",
            "https://x.com/alice/status/2134973316179833018?s=46",
            "https://x.com/alice/status/2134973316179833018/photo/1",
            "https://twitter.com/alice/status/2134973316179833018",
            "https://mobile.twitter.com/alice/statuses/2134973316179833018/",
            "https://www.x.com/i/web/status/2134973316179833018",
            "https://x.com/i/status/2134973316179833018",
        ] {
            assert_eq!(id(link).as_deref(), Some("2134973316179833018"), "{link}");
        }
        for link in ["https://x.com/alice", "https://x.com/alice/status/", "https://x.com/alice/status/12a", "https://notx.com/alice/status/12", "https://x.com.example.com/alice/status/12"] {
            assert_eq!(id(link), None, "{link}");
        }
    }

    #[test]
    fn reads_a_post_on_x() {
        let post = |html: &str| XPost { author_name: "Alice".into(), author_url: "https://x.com/alice_1".into(), html: html.into() };
        let p = post(
            "<blockquote class=\"twitter-tweet\"><p lang=\"en\" dir=\"ltr\">Out now!\u{1F525} <br>Tea &amp; cake, says <a href=\"https://x.com/bob\">@bob</a><br><br>See https://t.co/abc for more \
             <a href=\"https://t.co/x\">https://t.co/x</a> <a href=\"https://t.co/y\">pic.twitter.com/y</a></p>&mdash; Alice (@alice_1) <a href=\"https://x.com/\">December 21, 2026</a></blockquote>",
        );
        assert_eq!(p.title(), "Alice (@alice_1)");
        assert_eq!(p.words().as_deref(), Some("Out now!\u{1F525} \nTea & cake, says @bob\n\nSee https://t.co/abc for more"));
        assert_eq!(post("<p><a href=\"https://t.co/y\">pic.twitter.com/y</a></p>").words(), None, "only a picture");
        assert_eq!(post("no quote").words(), None);
    }

    /// Asks X itself: `cargo test -p selfchat-core --lib preview -- --ignored`.
    #[tokio::test]
    #[ignore = "needs the internet"]
    async fn a_real_post_on_x_gets_its_words() {
        let p = link_preview("https://x.com/i/status/20").await.unwrap();
        assert!(p.title.is_some_and(|t| t.contains("(@")));
        assert_eq!(p.description.as_deref(), Some("just setting up my twttr"));
    }

    #[test]
    fn emoji_after_an_ampersand_are_kept_whole() {
        assert_eq!(unescape("a &amp;\u{1F525}\u{1F525}\u{1F525} & \u{1F525}\u{1F525}\u{1F525}"), "a &\u{1F525}\u{1F525}\u{1F525} & \u{1F525}\u{1F525}\u{1F525}");
    }

    #[test]
    fn reads_meta_tags() {
        let html = r#"<html><head><title>Fallback &amp; co</title>
            <meta property="og:title" content="Real &quot;title&quot;">
            <meta name='description' content='A page'>
            <meta property="og:image" content="/pic.png"></head></html>"#;
        assert_eq!(meta(html, &["og:title"]).as_deref(), Some("Real \"title\""));
        assert_eq!(meta(html, &["og:description", "description"]).as_deref(), Some("A page"));
        assert_eq!(meta(html, &["og:image"]).as_deref(), Some("/pic.png"));
        assert_eq!(title_tag(html).as_deref(), Some("Fallback & co"));
        assert_eq!(unescape("NASA (&#064;nasa) &#x2022; Photos &amp; more &bogus; & so"), "NASA (@nasa) • Photos & more &bogus; & so");
    }
}

