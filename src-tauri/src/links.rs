//! selfchat links (`selfchat://…`) opened from outside the app: clicked in
//! a browser or another app on Windows, macOS, Linux or Android. They wait here
//! until the window takes them, so a link that started selfchat isn't lost
//! while the window loads; one opened while it runs brings the window up.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Links opened and not yet taken by the window.
#[derive(Default)]
pub struct Opened(Mutex<Vec<String>>);

fn is_selfchat(url: &str) -> bool {
    url.get(..9).is_some_and(|s| s.eq_ignore_ascii_case("selfchat:"))
}

/// Keeps the selfchat links among `urls` and tells the window.
pub fn opened<R: Runtime>(app: &AppHandle<R>, urls: impl IntoIterator<Item = String>) {
    let new: Vec<String> = urls.into_iter().filter(|u| is_selfchat(u)).collect();
    if new.is_empty() {
        return;
    }
    {
        let state = app.state::<Opened>();
        let mut waiting = state.0.lock().unwrap_or_else(|p| p.into_inner());
        for url in new {
            if !waiting.contains(&url) {
                waiting.push(url);
            }
        }
    }
    let _ = app.emit("link-opened", ());
    crate::tray::show_main(app);
}

/// The links opened since the last call, oldest first.
#[tauri::command]
#[specta::specta]
pub fn take_opened_links(state: tauri::State<'_, Opened>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|p| p.into_inner()))
}

/// Listens for links: the one that started the app, and any opened after.
#[cfg(desktop)]
pub fn install(app: &tauri::App) {
    use tauri_plugin_deep_link::DeepLinkExt;
    // An AppImage isn't installed, so nothing told Linux about selfchat
    // links: say so each start. Installers (Windows, .deb, .rpm, macOS)
    // register them. Released builds only: a dev build would take the
    // links of the selfchat installed on this computer.
    #[cfg(all(target_os = "linux", not(debug_assertions)))]
    if std::env::var_os("APPIMAGE").is_some() {
        if let Err(e) = app.deep_link().register_all() {
            tracing::warn!("couldn't register selfchat links: {e}");
        }
    }
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        opened(app.handle(), urls.into_iter().map(String::from));
    }
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| opened(&handle, event.urls().into_iter().map(String::from)));
}

/// Where a phone's links go, and those opened before the app was ready.
#[cfg(target_os = "android")]
static PHONE: Mutex<(Option<AppHandle>, Vec<String>)> = Mutex::new((None, Vec::new()));

/// A link opened on an Android phone (MainActivity.kt).
#[cfg(target_os = "android")]
pub fn opened_on_phone(url: String) {
    let app = {
        let mut phone = PHONE.lock().unwrap_or_else(|p| p.into_inner());
        match phone.0.clone() {
            Some(app) => app,
            None => return phone.1.push(url),
        }
    };
    opened(&app, [url]);
}

/// Takes the link that started the app, and any opened after.
#[cfg(target_os = "android")]
pub fn install(app: &AppHandle) {
    let early = {
        let mut phone = PHONE.lock().unwrap_or_else(|p| p.into_inner());
        phone.0 = Some(app.clone());
        std::mem::take(&mut phone.1)
    };
    opened(app, early);
}

#[cfg(test)]
mod tests {
    use super::is_selfchat;

    #[test]
    fn only_selfchat_links_are_kept() {
        assert!(is_selfchat("selfchat://add/abc"));
        assert!(is_selfchat("SELFCHAT://pair/abc"));
        assert!(!is_selfchat("https://example.com"));
        assert!(!is_selfchat("self"));
    }
}
