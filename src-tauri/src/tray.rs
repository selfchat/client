//! Running in the background: the tray icon, closing to the tray, and
//! starting when you sign in to your computer. While selfchat runs, messages
//! arrive and the built-in mailbox keeps working, window or not.

use std::sync::Arc;

use selfchat_core::Core;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WindowEvent};

/// The argument selfchat is started with when it starts with the computer.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Shows the main window and brings it to the front.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Adds the tray icon with Open and Quit. Clicking the icon opens the window.
pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open selfchat", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit selfchat", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("selfchat")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            // Exiting says goodbye to friends first (see the ExitRequested handler).
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Closing the window hides it instead, unless you've turned that off.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && keep_running(window.app_handle()) {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

fn keep_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<Core>>()
        .and_then(|core| core.state().ok())
        .map(|s| s.settings.close_to_tray)
        .unwrap_or(true)
}

/// Shows the window on start, unless selfchat started with the computer and
/// "Start minimised" is on: then it waits in the tray.
pub fn first_show<R: Runtime>(window: &WebviewWindow<R>) {
    let by_itself = std::env::args().any(|a| a == AUTOSTART_ARG);
    let minimised = window
        .app_handle()
        .try_state::<Arc<Core>>()
        .and_then(|core| core.state().ok())
        .map(|s| s.settings.start_minimized)
        .unwrap_or(true);
    if !(by_itself && minimised) {
        let _ = window.show();
    }
}
