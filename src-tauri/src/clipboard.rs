//! Copying a secret (your recovery words): kept out of the system's
//! clipboard history where it can be, and gone from the clipboard after a
//! minute, even while selfchat is behind the app you're pasting into (a web
//! page can only reach the clipboard while it's in front).

use std::time::Duration;

use tauri::AppHandle;

/// How long a copied secret stays on the clipboard.
const KEEP_FOR: Duration = Duration::from_secs(60);

pub fn copy_secret(app: &AppHandle, text: String) -> Result<(), String> {
    system::write(app, &text)?;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(KEEP_FOR).await;
        // Something else copied since stays. When the system won't say
        // what's there (phones, in the background), it's cleared.
        if system::read(&app).is_none_or(|now| now == text) {
            system::clear(&app);
        }
    });
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod system {
    use std::sync::Mutex;

    use arboard::Clipboard;
    use tauri::AppHandle;

    /// Kept open: on Linux the app that copied something is the one that
    /// hands it over when it's pasted.
    static CLIPBOARD: Mutex<Option<Clipboard>> = Mutex::new(None);

    fn with<T>(f: impl FnOnce(&mut Clipboard) -> Result<T, arboard::Error>) -> Result<T, arboard::Error> {
        let mut slot = CLIPBOARD.lock().unwrap_or_else(|p| p.into_inner());
        if slot.is_none() {
            *slot = Some(Clipboard::new()?);
        }
        f(slot.as_mut().expect("just opened"))
    }

    pub fn write(_app: &AppHandle, text: &str) -> Result<(), String> {
        with(|c| {
            let set = c.set();
            #[cfg(target_os = "windows")]
            let set = {
                use arboard::SetExtWindows;
                set.exclude_from_cloud().exclude_from_history()
            };
            #[cfg(target_os = "macos")]
            let set = {
                use arboard::SetExtApple;
                set.exclude_from_history()
            };
            #[cfg(target_os = "linux")]
            let set = {
                use arboard::SetExtLinux;
                set.exclude_from_history()
            };
            set.text(text)
        })
        .map_err(|e| format!("Couldn't copy: {e}"))
    }

    /// `None` when the system won't say; empty when there's no text there.
    pub fn read(_app: &AppHandle) -> Option<String> {
        match with(|c| c.get_text()) {
            Ok(text) => Some(text),
            Err(arboard::Error::ContentNotAvailable) => Some(String::new()),
            Err(_) => None,
        }
    }

    pub fn clear(_app: &AppHandle) {
        if let Err(e) = with(|c| c.clear()) {
            tracing::warn!(error = %e, "couldn't clear the clipboard");
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod system {
    use tauri::AppHandle;
    use tauri_plugin_clipboard_manager::ClipboardExt;

    pub fn write(app: &AppHandle, text: &str) -> Result<(), String> {
        app.clipboard().write_text(text).map_err(|e| format!("Couldn't copy: {e}"))
    }

    pub fn read(app: &AppHandle) -> Option<String> {
        app.clipboard().read_text().ok()
    }

    pub fn clear(app: &AppHandle) {
        if let Err(e) = app.clipboard().clear() {
            tracing::warn!(error = %e, "couldn't clear the clipboard");
        }
    }
}
