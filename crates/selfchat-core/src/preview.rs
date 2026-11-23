//! Link previews, fetched by the sender's device only, so people reading
//! the message never contact the site.
//!
//! Reads the page's Open Graph tags (title, description, site, picture),
//! recognises YouTube videos, and treats links to pictures as pictures. The
//! app shrinks the picture before attaching the preview to the message.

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

fn client() -> Result<reqwest::Client> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::limited(5))
        // Many sites only fill in their preview tags for link-preview
        // crawlers they recognise; "like Twitterbot" is how preview fetchers
        // usually ask for them.
        .user_agent("Mozilla/5.0 (compatible; selfchat link preview; like Twitterbot)")
        .build()
        .map_err(|e| Error::Network(format!("Couldn't load the page: {e}")))
}

async fn get_limited(client: &reqwest::Client, url: &str, max: usize) -> Result<(String, Vec<u8>)> {
    let mut resp = client.get(url).send().await.map_err(|e| Error::Network(format!("Couldn't load the page: {e}")))?;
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
        let Some(end) = rest[..rest.len().min(12)].find(';') else {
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

/// Fetches a preview for `link`. Only http(s).
pub async fn link_preview(link: &str) -> Result<LinkPreview> {
    let parsed = url::Url::parse(link).map_err(|_| Error::Protocol("That isn't a link.".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(Error::Protocol("Only web links get previews.".into()));
    }
    let client = client()?;
    let (mime, body) = get_limited(&client, link, MAX_PAGE.max(MAX_IMAGE)).await?;
    let mut p = LinkPreview { url: link.to_owned(), video: youtube_id(link).map(|id| format!("youtube:{id}")), ..Default::default() };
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
    p.title = meta(&html, &["og:title", "twitter:title"]).or_else(|| title_tag(&html));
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
    fn finds_links_and_videos() {
        assert_eq!(first_link("look: https://example.com/a?b=1, nice").as_deref(), Some("https://example.com/a?b=1"));
        assert_eq!(first_link("no links here"), None);
        assert_eq!(youtube_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(youtube_id("https://youtu.be/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(youtube_id("https://youtube.com/shorts/abcDEF12345").as_deref(), Some("abcDEF12345"));
        assert_eq!(youtube_id("https://example.com/watch?v=dQw4w9WgXcQ"), None);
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

