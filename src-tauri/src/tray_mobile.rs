//! iPad and phones have no tray, taskbar or closing to the background: the
//! system decides when the app runs. These stand in for `tray.rs` so the
//! rest of the shell is the same everywhere.

use tauri::{AppHandle, Runtime, WebviewWindow, WindowEvent};

/// The window is the whole screen and always in front.
pub fn show_main<R: Runtime>(_app: &AppHandle<R>) {}

/// No tray icon to add.
pub fn install<R: Runtime>(_app: &AppHandle<R>) -> tauri::Result<()> {
    Ok(())
}

/// Nothing to hide to.
pub fn on_window_event<R: Runtime>(_window: &tauri::Window<R>, _event: &WindowEvent) {}

/// Notifications already make themselves seen.
pub fn request_attention<R: Runtime>(_app: &AppHandle<R>) {}

/// The app icon's count comes from notifications, not from here.
pub fn set_unread<R: Runtime>(_app: &AppHandle<R>, _count: u32) {}

/// Shows the window straight away.
pub fn first_show<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.show();
}

/// The file `show_after_update` writes before a desktop update restarts
/// the app. iPad and iPhone update through the App Store, so nothing reads
/// it there; it's here so the command is the same everywhere.
pub const SHOW_AFTER_UPDATE: &str = "show-after-update";
