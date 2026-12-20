//! The in-game overlay: who's in your call, and who's talking, over the game
//! you're playing.
//!
//! It's a small see-through window of selfchat's own that stays above the
//! game. It never goes into the game: nothing is injected, hooked or read,
//! and clicks and keys pass through it. So it can't show over a game in
//! exclusive full screen, only windowed and borderless ones.
//!
//! The main window says who to show (`set_overlay`). This follows the game:
//! the overlay is only there while the game is in front. Who's talking goes
//! to it straight from the call, because the main window's timers slow down
//! while a game covers it. Windows only, as finding games is.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum OverlayCorner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OverlayPerson {
    /// As the call's levels know them.
    pub id: String,
    pub name: String,
    pub color: String,
    pub avatar: Option<String>,
    pub you: bool,
    pub muted: bool,
    pub deafened: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OverlayView {
    /// The game's program: the overlay shows while a window of it is in front.
    pub game: String,
    pub corner: OverlayCorner,
    /// Leave out whoever isn't talking.
    pub only_talking: bool,
    /// A call between two: the levels say "them" rather than who.
    pub direct: bool,
    pub people: Vec<OverlayPerson>,
}

/// What to show over your game, or nothing. Does nothing where there's no overlay.
#[tauri::command]
#[specta::specta]
pub async fn set_overlay(app: AppHandle, view: Option<OverlayView>) {
    #[cfg(windows)]
    imp::set(app, view);
    #[cfg(not(windows))]
    let _ = (app, view);
}

/// What the overlay's own window shows as it opens; changes come as events.
#[tauri::command]
#[specta::specta]
pub async fn overlay_view() -> Option<OverlayView> {
    #[cfg(windows)]
    return imp::view();
    #[cfg(not(windows))]
    None
}

/// The main window closed for good: the overlay mustn't keep selfchat running.
pub fn on_window_event<R: tauri::Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    #[cfg(windows)]
    if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
        use tauri::Manager;
        imp::clear();
        if let Some(w) = window.app_handle().get_webview_window(imp::LABEL) {
            let _ = w.destroy();
        }
    }
    #[cfg(not(windows))]
    let _ = (window, event);
}

/// Where something is on the screen, in its pixels.
#[cfg(any(windows, test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Area {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// The overlay's place in `corner` of the game, `scale` being the screen's
/// (1.5 for 150%). Never outside a small game window.
#[cfg(any(windows, test))]
fn place(game: Area, scale: f64, corner: OverlayCorner) -> Area {
    let px = |n: f64| (n * scale).round() as i32;
    let width = px(280.0).min(game.width);
    let height = px(460.0).min(game.height);
    let (right, bottom) = match corner {
        OverlayCorner::TopLeft => (false, false),
        OverlayCorner::TopRight => (true, false),
        OverlayCorner::BottomLeft => (false, true),
        OverlayCorner::BottomRight => (true, true),
    };
    Area {
        x: if right { game.x + game.width - width } else { game.x },
        y: if bottom { game.y + game.height - height } else { game.y },
        width,
        height,
    }
}

#[cfg(windows)]
mod imp {
    use std::sync::Mutex;
    use std::time::Duration;

    use tauri::{AppHandle, Emitter, Manager};
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{ClientToScreen, MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_ASYNCWINDOWPOS, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW,
    };

    use super::{place, Area, OverlayView};

    pub const LABEL: &str = "overlay";
    /// Often enough for a ring that follows a voice.
    const TALKING: Duration = Duration::from_millis(100);
    /// While the game isn't in front there's only that to look for.
    const WAITING: Duration = Duration::from_millis(500);

    struct Now {
        view: Option<OverlayView>,
        /// Something's following the game already.
        following: bool,
    }
    static NOW: Mutex<Now> = Mutex::new(Now { view: None, following: false });

    fn now() -> std::sync::MutexGuard<'static, Now> {
        NOW.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn view() -> Option<OverlayView> {
        now().view.clone()
    }

    pub fn clear() {
        now().view = None;
    }

    pub fn set(app: AppHandle, view: Option<OverlayView>) {
        let start = {
            let mut n = now();
            if n.view == view {
                return;
            }
            n.view = view.clone();
            let start = view.is_some() && !n.following;
            n.following |= start;
            start
        };
        if let Some(view) = view {
            let _ = app.emit_to(LABEL, "overlay-view", view);
        }
        if start {
            tauri::async_runtime::spawn(follow(app));
        }
    }

    /// Runs while there's something to show: puts the overlay over the game
    /// while it's in front, and tells it who's talking.
    async fn follow(app: AppHandle) {
        let mut shown = false;
        let mut said = None;
        // The last window in front and whether it's the game, so its program is only asked for once.
        let mut front: (isize, String, bool) = (0, String::new(), false);
        loop {
            let Some(view) = view() else {
                // Closed, not hidden: a web view nobody sees would only keep memory.
                if let Some(w) = app.get_webview_window(LABEL) {
                    let _ = w.destroy();
                }
                shown = false;
                tokio::time::sleep(WAITING).await;
                let mut n = now();
                // Unless something came to show meanwhile, that was it.
                if n.view.is_none() {
                    n.following = false;
                    return;
                }
                continue;
            };
            let net = app.state::<crate::NetState>().0.lock().await.clone();
            let levels = net.and_then(|n| n.call_levels());

            // SAFETY: asks which window is in front; no arguments, nothing kept but its number.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
            let hwnd = unsafe { GetForegroundWindow() }.0 as isize;
            if front.0 != hwnd || front.1 != view.game {
                front = (hwnd, view.game.clone(), hwnd != 0 && crate::capture::is_program(hwnd, &view.game));
            }
            let over = levels.filter(|_| front.2).and_then(|l| Some((l, area_of(hwnd)?)));
            let Some((levels, (area, scale))) = over else {
                if std::mem::take(&mut shown) {
                    hide(&app);
                }
                tokio::time::sleep(WAITING).await;
                continue;
            };
            let Some(window) = window(&app) else {
                // Tried again in a while, not ten times a second.
                tokio::time::sleep(Duration::from_secs(10)).await;
                continue;
            };
            put(window, place(area, scale, view.corner));
            shown = true;
            let talking = Talking { me: levels.me, them: levels.them, talking: levels.talking };
            if said.as_ref() != Some(&talking) {
                let _ = app.emit_to(LABEL, "overlay-talking", &talking);
                said = Some(talking);
            }
            tokio::time::sleep(TALKING).await;
        }
    }

    /// `Talking` in the app.
    #[derive(Clone, PartialEq, serde::Serialize)]
    struct Talking {
        me: bool,
        them: bool,
        talking: Vec<String>,
    }

    /// The overlay's window, made the first time it's needed.
    fn window(app: &AppHandle) -> Option<isize> {
        if let Some(w) = app.get_webview_window(LABEL) {
            return w.hwnd().ok().map(|h| h.0 as isize);
        }
        let mut builder = tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("overlay.html".into()))
            .title("selfchat overlay")
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focused(false)
            .focusable(false)
            // `put` shows it: the window's own way of showing takes the focus from the game.
            .visible(false);
        // Web views that share a folder must be opened with the same arguments.
        if let Some(args) = crate::browser_args() {
            builder = builder.additional_browser_args(&args);
        }
        let window = builder
            .build()
            .inspect_err(|e| tracing::warn!(error = %e, "couldn't open the in-game overlay"))
            .ok()?;
        // Clicks go to the game.
        if window.set_ignore_cursor_events(true).is_err() {
            let _ = window.destroy();
            return None;
        }
        window.hwnd().ok().map(|h| h.0 as isize)
    }

    /// The inside of a window (no title bar or borders), and its screen's scale.
    fn area_of(hwnd: isize) -> Option<(Area, f64)> {
        let hwnd = HWND(hwnd as *mut _);
        let mut inside = RECT::default();
        let mut corner = POINT::default();
        let (mut dpi, mut dpi_y) = (96, 96);
        // SAFETY: reads a window's place into locals that outlive the calls; a window that's gone makes them fail.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        unsafe {
            GetClientRect(hwnd, &mut inside).ok()?;
            if !ClientToScreen(hwnd, &mut corner).as_bool() {
                return None;
            }
            let _ = GetDpiForMonitor(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y);
        }
        let area = Area { x: corner.x, y: corner.y, width: inside.right, height: inside.bottom };
        (area.width > 0 && area.height > 0).then_some((area, f64::from(dpi) / 96.0))
    }

    /// Puts the overlay there, above everything, without taking the focus.
    fn put(window: isize, at: Area) {
        // SAFETY: moves our own window; one that's gone makes it fail.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        let _ = unsafe {
            SetWindowPos(HWND(window as *mut _), Some(HWND_TOPMOST), at.x, at.y, at.width, at.height, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS)
        };
    }

    fn hide(app: &AppHandle) {
        let Some(Ok(hwnd)) = app.get_webview_window(LABEL).map(|w| w.hwnd()) else { return };
        let flags = SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_ASYNCWINDOWPOS;
        // SAFETY: hides our own window; one that's gone makes it fail.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
        let _ = unsafe { SetWindowPos(HWND(hwnd.0 as *mut _), None, 0, 0, 0, 0, flags) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GAME: Area = Area { x: 100, y: 50, width: 1920, height: 1080 };

    #[test]
    fn sits_in_the_corner_you_chose() {
        assert_eq!(place(GAME, 1.0, OverlayCorner::TopLeft), Area { x: 100, y: 50, width: 280, height: 460 });
        assert_eq!(place(GAME, 1.0, OverlayCorner::BottomRight), Area { x: 1740, y: 670, width: 280, height: 460 });
        assert_eq!(place(GAME, 1.5, OverlayCorner::TopRight), Area { x: 1600, y: 50, width: 420, height: 690 });
    }

    #[test]
    fn stays_inside_a_small_game() {
        let small = Area { x: -800, y: 0, width: 200, height: 300 };
        for corner in [OverlayCorner::TopLeft, OverlayCorner::TopRight, OverlayCorner::BottomLeft, OverlayCorner::BottomRight] {
            assert_eq!(place(small, 2.0, corner), small);
        }
    }
}
