//! Running in the background: the tray icon, closing to the tray, and
//! starting when you sign in to your computer. While selfchat runs, messages
//! arrive and the built-in mailbox keeps working, window or not.

use std::sync::Arc;

use selfchat_core::Core;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::image::Image;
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

/// Closing the window hides it instead, unless you've turned that off. The
/// first time, a note says selfchat is still running.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && keep_running(window.app_handle()) {
            api.prevent_close();
            let _ = window.hide();
            crate::memory::window_away(window.app_handle(), true);
            first_close_hint(window.app_handle());
        }
    }
}

fn first_close_hint<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_notification::NotificationExt;
    let Some(core) = app.try_state::<Arc<Core>>() else { return };
    let Ok(mut settings) = core.state().map(|s| s.settings) else { return };
    if settings.tray_hint_shown {
        return;
    }
    settings.tray_hint_shown = true;
    let _ = core.update_settings(settings);
    let _ = app
        .notification()
        .builder()
        .title("selfchat is still running")
        .body("Messages keep arriving while the window is closed. To quit, right-click the selfchat icon in the tray.")
        .show();
}

/// Draws attention to selfchat's taskbar button when a message notifies:
/// Windows flashes it until you open the window, macOS bounces the Dock
/// icon, and Linux desktops highlight it. Nothing while the window is in
/// front, or when it's hidden in the tray (the tray icon shows the unread
/// dot instead).
pub fn request_attention<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let visible = w.is_visible().unwrap_or(false);
        let focused = w.is_focused().unwrap_or(false);
        if visible && !focused {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
}

/// Shows how many messages are unread: a dot on the tray icon (and the
/// count in its tooltip), and the count on the taskbar or dock icon.
pub fn set_unread<R: Runtime>(app: &AppHandle<R>, count: u32) {
    if let Some(tray) = app.tray_by_id("main") {
        let tip = match count {
            0 => "selfchat".to_owned(),
            1 => "selfchat: 1 unread message".to_owned(),
            n => format!("selfchat: {n} unread messages"),
        };
        let _ = tray.set_tooltip(Some(tip));
        if let Some(icon) = app.default_window_icon() {
            let _ = tray.set_icon(Some(if count > 0 { with_dot(icon) } else { icon.clone() }));
        }
    }
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(target_os = "windows")]
        let _ = w.set_overlay_icon((count > 0).then(|| badge(count)));
        #[cfg(not(target_os = "windows"))]
        let _ = w.set_badge_count((count > 0).then_some(i64::from(count)));
    }
}

const BADGE_RED: [u8; 4] = [0xe5, 0x48, 0x4d, 0xff];

/// The app icon with a red dot in its top-right corner.
fn with_dot(icon: &Image<'_>) -> Image<'static> {
    let (w, h) = (icon.width(), icon.height());
    let mut rgba = icon.rgba().to_vec();
    let r = w.min(h) as f32 * 0.22;
    let (cx, cy) = (w as f32 - r - 0.5, r + 0.5);
    for y in 0..h {
        for x in 0..w {
            let (dx, dy) = (x as f32 - cx, y as f32 - cy);
            if dx * dx + dy * dy <= r * r {
                let i = ((y * w + x) * 4) as usize;
                rgba[i..i + 4].copy_from_slice(&BADGE_RED);
            }
        }
    }
    Image::new_owned(rgba, w, h)
}

/// A red circle with the count in white (9+ above nine), for the taskbar.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn badge(count: u32) -> Image<'static> {
    const S: u32 = 32;
    // 3x5 glyphs, one row per entry, high bit on the left.
    const DIGITS: [[u8; 5]; 11] = [
        [7, 5, 5, 5, 7],
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 1, 1, 1],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
        [0, 2, 7, 2, 0], // +
    ];
    let glyphs: Vec<usize> = if count < 10 { vec![count as usize] } else { vec![9, 10] };
    let scale = if glyphs.len() == 1 { 4 } else { 3 };
    let gap = scale;
    let text_w = glyphs.len() as u32 * 3 * scale + (glyphs.len() as u32 - 1) * gap;
    let (x0, y0) = ((S - text_w) / 2, (S - 5 * scale) / 2);
    let mut rgba = vec![0u8; (S * S * 4) as usize];
    let r = S as f32 / 2.0;
    for y in 0..S {
        for x in 0..S {
            let (dx, dy) = (x as f32 + 0.5 - r, y as f32 + 0.5 - r);
            if dx * dx + dy * dy <= r * r {
                let i = ((y * S + x) * 4) as usize;
                rgba[i..i + 4].copy_from_slice(&BADGE_RED);
            }
        }
    }
    for (n, g) in glyphs.iter().enumerate() {
        let gx = x0 + n as u32 * (3 * scale + gap);
        for (row, bits) in DIGITS[*g].iter().enumerate() {
            for col in 0..3u32 {
                if bits & (4 >> col) == 0 {
                    continue;
                }
                for py in 0..scale {
                    for px in 0..scale {
                        let (x, y) = (gx + col * scale + px, y0 + row as u32 * scale + py);
                        let i = ((y * S + x) * 4) as usize;
                        rgba[i..i + 4].copy_from_slice(&[0xff; 4]);
                    }
                }
            }
        }
    }
    Image::new_owned(rgba, S, S)
}

fn keep_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<Core>>()
        .and_then(|core| core.state().ok())
        .map(|s| s.settings.close_to_tray)
        .unwrap_or(true)
}

/// Shows the window on start, unless selfchat started with the computer and
/// "Start minimised" is on: then it waits in the tray.
/// A file that says "you restarted to update: open the window". An update
/// restarts selfchat with the arguments it had, so one that started with
/// the computer (and hid in the tray) would come back hidden too.
pub const SHOW_AFTER_UPDATE: &str = "show-after-update";

pub fn first_show<R: Runtime>(window: &WebviewWindow<R>) {
    // You asked for the update and restart: always open the window.
    if let Ok(dir) = window.app_handle().path().app_data_dir() {
        let marker = dir.join(SHOW_AFTER_UPDATE);
        if marker.exists() {
            let _ = std::fs::remove_file(marker);
            let _ = window.show();
            return;
        }
    }
    // Only decides whether the window opens; nothing about access.
    // nosemgrep: rust.lang.security.args.args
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
