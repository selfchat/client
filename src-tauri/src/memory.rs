//! Using little memory while selfchat runs in the background. Once the
//! window has been hidden (in the tray) or minimised for a moment, the web
//! view is asked to keep its memory low: on Windows it gives back caches
//! and video memory it was holding on to, and takes what it needs again
//! when the window comes back. Messages, calls and notifications carry on
//! as before. Other systems have no such switch, and nothing changes there.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime, WindowEvent};

/// Out of sight this long first, so flicking the window away and back changes nothing.
const AFTER: Duration = Duration::from_secs(10);

/// Bumped on every change, so a wait that's been overtaken does nothing.
static TURN: AtomicU64 = AtomicU64::new(0);
/// The web view was asked to keep its memory low.
static LOW: AtomicBool = AtomicBool::new(false);

/// Follows the main window being minimised, restored, hidden or shown.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if window.label() != "main" || !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(_)) {
        return;
    }
    let away = window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true);
    window_away(window.app_handle(), away);
}

/// The main window is out of sight (or back): after a moment, the web view keeps its memory low.
pub fn window_away<R: Runtime>(app: &AppHandle<R>, away: bool) {
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    if !away {
        if LOW.swap(false, Ordering::SeqCst) {
            set_low(app, false);
        }
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(AFTER);
        if TURN.load(Ordering::SeqCst) == turn && !LOW.swap(true, Ordering::SeqCst) {
            set_low(&app, true);
        }
    });
}

fn set_low<R: Runtime>(app: &AppHandle<R>, low: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    #[cfg(windows)]
    windows_memory_target(&window, low);
    #[cfg(not(windows))]
    let _ = (window, low);
}

#[cfg(windows)]
fn windows_memory_target<R: Runtime>(window: &tauri::WebviewWindow<R>, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;
    let _ = window.with_webview(move |w| {
        let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        // SAFETY: plain COM calls on the web view's own controller, on its
        // thread (with_webview runs this there). A runtime too old for the
        // switch doesn't have the interface, and nothing changes.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe {
            if let Ok(core) = w.controller().CoreWebView2() {
                if let Ok(core) = core.cast::<ICoreWebView2_19>() {
                    let _ = core.SetMemoryUsageTargetLevel(level);
                }
            }
        }
    });
}
