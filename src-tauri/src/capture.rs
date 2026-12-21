//! Sharing a screen or an app's window chosen in selfchat's own picker.
//!
//! `capture_sources` lists the screens and app windows, each with a small
//! picture of it now and the app's icon. `start_capture` captures the chosen
//! one and gets its frames to the window, which makes them the video track
//! the call sends like any shared screen. `stop_capture` ends it.
//!
//! Frames go the fast way where the graphics card and the web view allow
//! (`capture_gpu.rs`): scaled and made NV12 on the card, then handed over in
//! shared memory. Otherwise each is a JPEG, a raw message on a channel. An
//! empty message on the channel means it ended: the window closed.
//!
//! On Windows, with Windows Graphics Capture (no yellow border where Windows
//! allows that). On Android the phone asks what to share (`phone.rs`), so
//! there's nothing to list. Elsewhere `capture_sources` answers None and the
//! app asks the system's picker.
//!
//! Raw channel messages skip JSON, so these commands are dispatched by
//! hand next to the typed ones, like `video.rs` (see `lib.rs`).

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};

/// The commands here, for the handler in `lib.rs`.
pub const COMMANDS: [&str; 7] = ["detect_games", "open_programs", "share_game_audio", "capture_sources", "start_capture", "stop_capture", "set_capture_limits"];

/// A game running on this computer (`DetectedGame` in the app).
#[derive(Debug, Clone, Serialize)]
pub struct Game {
    pub name: String,
    /// The program, so it can be told apart on this computer. Never sent to anyone.
    pub path: String,
    /// Its window, to share it; None while it's minimised.
    pub window: Option<String>,
    pub icon: Option<String>,
}

/// A program someone added as a game themselves (Settings › Games).
#[derive(Debug, Clone, Deserialize)]
pub struct AddedGame {
    pub name: String,
    pub path: String,
}

/// The games running now, the one used last first (see `games.rs`), and
/// those of `added` that are running.
#[tauri::command]
pub async fn detect_games(added: Vec<AddedGame>) -> Vec<Game> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || imp::games(&added)).await.unwrap_or_default();
    #[cfg(not(windows))]
    {
        let _ = added;
        Vec::new()
    }
}

/// The programs with a window open that aren't known as games, to add one.
#[tauri::command]
pub async fn open_programs() -> Vec<Game> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(imp::programs).await.unwrap_or_default();
    #[cfg(not(windows))]
    Vec::new()
}

#[tauri::command]
pub async fn share_game_audio(app: tauri::AppHandle, session: u32, channel: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let net = app.state::<crate::NetState>().0.lock().await.clone().ok_or("The call ended.")?;
        let send = net.game_audio(&channel).map_err(|e| e.to_string())?;
        imp::sound(session, send).await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, session, channel);
        Err("This device can't share game audio.".into())
    }
}

/// Whether a window belongs to the program at `path` (see overlay.rs).
#[cfg(windows)]
pub(crate) fn is_program(window: isize, path: &str) -> bool {
    imp::is_program(window, path)
}

/// A screen or an app's window you can share (`CaptureSource` in the app).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub kind: &'static str,
    pub name: String,
    pub app: Option<String>,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
    pub thumbnail: Option<String>,
    pub icon: Option<String>,
}

/// What can be shared, with pictures of each; None where selfchat can't
/// list them (the system's picker asks instead).
#[tauri::command]
pub async fn capture_sources() -> Option<Vec<Source>> {
    tauri::async_runtime::spawn_blocking(imp::sources).await.ok().flatten()
}

/// Starts sharing `id` at up to `max_height` lines (0: as it is) and
/// `max_fps`, sending its frames to `channel`, or in shared memory where
/// the window says it takes them (`shared`). Returns the capture's number
/// for `stop_capture`.
#[tauri::command]
pub async fn start_capture(
    window: tauri::WebviewWindow,
    id: String,
    max_height: u32,
    max_fps: u32,
    shared: Option<bool>,
    channel: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let shared = shared.unwrap_or(false).then_some(window);
    tauri::async_runtime::spawn_blocking(move || imp::start(&id, max_height, max_fps, shared, channel))
        .await
        .map_err(|e| e.to_string())?
}

/// Stops a capture `start_capture` started.
#[tauri::command]
pub fn stop_capture(session: u32) {
    imp::stop(session);
}

/// Changes a running capture's size and frame rate (the share options,
/// changed while sharing), up or down, without choosing again.
#[tauri::command]
pub fn set_capture_limits(session: u32, max_height: u32, max_fps: u32) {
    imp::set_limits(session, max_height, max_fps);
}

/// The most frames a second a capture sends.
pub const MAX_FPS: u32 = 120;

#[cfg(windows)]
/// The size a frame is sent at: `max_height` lines at most (0: as it is),
/// the same shape, and even sizes, which video encoders need.
fn scaled(width: u32, height: u32, max_height: u32) -> (u32, u32) {
    let (w, h) = if max_height > 0 && height > max_height {
        ((u64::from(width) * u64::from(max_height) / u64::from(height)) as u32, max_height)
    } else {
        (width, height)
    };
    ((w.max(2)) & !1, (h.max(2)) & !1)
}

#[cfg(target_os = "android")]
mod imp {
    use super::Source;
    use tauri::ipc::{Channel, InvokeResponseBody};

    pub fn sources() -> Option<Vec<Source>> {
        None
    }

    /// Android's own screen asks what to share, so there's no choice in `_id`.
    pub fn start(_id: &str, max_height: u32, max_fps: u32, _shared: Option<tauri::WebviewWindow>, channel: Channel<InvokeResponseBody>) -> Result<u32, String> {
        crate::phone::start_capture(max_height, max_fps, channel)
    }

    pub fn stop(session: u32) {
        crate::phone::stop_capture(session);
    }

    pub fn set_limits(session: u32, max_height: u32, max_fps: u32) {
        crate::phone::set_capture_limits(session, max_height, max_fps);
    }
}

#[cfg(not(any(windows, target_os = "android")))]
mod imp {
    use super::Source;
    use tauri::ipc::{Channel, InvokeResponseBody};

    pub fn sources() -> Option<Vec<Source>> {
        None
    }

    pub fn start(_id: &str, _max_height: u32, _max_fps: u32, _shared: Option<tauri::WebviewWindow>, _channel: Channel<InvokeResponseBody>) -> Result<u32, String> {
        Err("Sharing a chosen screen isn't available on this system yet.".into())
    }

    pub fn stop(_session: u32) {}

    pub fn set_limits(_session: u32, _max_height: u32, _max_fps: u32) {}
}

#[cfg(windows)]
mod imp {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant};

    use base64::Engine;
    use tauri::ipc::{Channel, InvokeResponseBody};
    use windows::core::{factory, Interface, Ref, BOOL, GUID, PWSTR};
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Graphics::SizeInt32;
    use windows::Win32::Foundation::{CloseHandle, HGLOBAL, HMODULE, HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        D3D11_CREATE_DEVICE_FLAG, D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
    };
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC, GetMonitorInfoW, ReleaseDC, SelectObject,
        SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HMONITOR, MONITORINFO,
        SRCCOPY,
    };
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_ContainerFormatPng, GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGRA,
        IWICBitmapSource, IWICImagingFactory, WICBitmapEncoderNoCache, WICBitmapInterpolationModeFant,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, GetHGlobalFromStream};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STREAM_SEEK_CUR};
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    use windows::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
    use windows::Win32::UI::WindowsAndMessaging::{
        DrawIconEx, EnumWindows, GetClassLongPtrW, GetClassNameW, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, SendMessageTimeoutW, DI_NORMAL, GCLP_HICON, GCLP_HICONSM, GWL_EXSTYLE, GW_OWNER, HICON,
        ICON_BIG, ICON_SMALL2, SMTO_ABORTIFHUNG, WM_GETICON, WS_EX_TOOLWINDOW,
    };

    use super::{scaled, AddedGame, Game, Source};
    use crate::capture_gpu::{self, Buffers, Converter, Job, Pace};

    /// How wide the picker's pictures are.
    const THUMB_WIDTH: u32 = 400;
    /// How big an app's icon is drawn.
    const ICON_SIZE: i32 = 32;
    /// Windows smaller than this aren't worth sharing (hidden helpers).
    const MIN_WINDOW: i32 = 80;
    /// PrintWindow's flag for windows drawn by the GPU (Chrome, Electron...).
    const PW_RENDERFULLCONTENT: u32 = 2;

    fn com() {
        // Already initialised on this thread is fine.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    }

    fn wic() -> windows::core::Result<IWICImagingFactory> {
        com();
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
    }

    /// BGRA pixels (`stride` bytes a row) as JPEG, scaled to `out`.
    fn jpeg(f: &IWICImagingFactory, pixels: &[u8], width: u32, height: u32, stride: u32, out: (u32, u32)) -> windows::core::Result<Vec<u8>> {
        encode(f, &GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, pixels, width, height, stride, out)
    }

    /// BGRA pixels as PNG, keeping transparency (icons).
    fn png(f: &IWICImagingFactory, pixels: &[u8], width: u32, height: u32) -> windows::core::Result<Vec<u8>> {
        encode(f, &GUID_ContainerFormatPng, GUID_WICPixelFormat32bppBGRA, pixels, width, height, width * 4, (width, height))
    }

    #[allow(clippy::too_many_arguments)]
    fn encode(
        f: &IWICImagingFactory,
        container: &GUID,
        format: GUID,
        pixels: &[u8],
        width: u32,
        height: u32,
        stride: u32,
        (out_w, out_h): (u32, u32),
    ) -> windows::core::Result<Vec<u8>> {
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let bitmap = f.CreateBitmapFromMemory(width, height, &GUID_WICPixelFormat32bppBGRA, stride, pixels)?;
            let source: IWICBitmapSource = if (out_w, out_h) != (width, height) {
                let scaler = f.CreateBitmapScaler()?;
                scaler.Initialize(&bitmap, out_w, out_h, WICBitmapInterpolationModeFant)?;
                scaler.cast()?
            } else {
                bitmap.cast()?
            };
            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let encoder = f.CreateEncoder(container, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let mut frame = None;
            let mut options = None;
            encoder.CreateNewFrame(&mut frame, &mut options)?;
            let frame = frame.ok_or_else(|| windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL))?;
            frame.Initialize(options.as_ref())?;
            frame.SetSize(out_w, out_h)?;
            let mut pixel_format = format;
            frame.SetPixelFormat(&mut pixel_format)?;
            frame.WriteSource(&source, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()?;
            let mut size = 0u64;
            stream.Seek(0, STREAM_SEEK_CUR, Some(&mut size))?;
            let memory = GetHGlobalFromStream(&stream)?;
            let ptr = GlobalLock(memory) as *const u8;
            if ptr.is_null() {
                return Err(windows::core::Error::from_thread());
            }
            let bytes = std::slice::from_raw_parts(ptr, size as usize).to_vec();
            let _ = GlobalUnlock(memory);
            Ok(bytes)
        }
    }

    fn data_url(mime: &str, bytes: &[u8]) -> String {
        format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    // Listing ------------------------------------------------------------------

    pub fn sources() -> Option<Vec<Source>> {
        if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
            return None;
        }
        let f = wic().ok()?;
        let mut out = Vec::new();
        let mut screens: Vec<(HMONITOR, RECT, bool)> = Vec::new();
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe extern "system" fn on_monitor(m: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> BOOL {
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            let list = unsafe { &mut *(data.0 as *mut Vec<(HMONITOR, RECT, bool)>) };
            let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            if unsafe { GetMonitorInfoW(m, &mut info) }.as_bool() {
                list.push((m, info.rcMonitor, info.dwFlags & 1 == 1));
            }
            BOOL(1)
        }
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let _ = EnumDisplayMonitors(None, None, Some(on_monitor), LPARAM(&mut screens as *mut _ as isize));
        }
        // The main screen first, then left to right.
        screens.sort_by_key(|(_, r, primary)| (!primary, r.left, r.top));
        let many = screens.len() > 1;
        for (i, (m, r, primary)) in screens.iter().enumerate() {
            let (w, h) = ((r.right - r.left).max(1) as u32, (r.bottom - r.top).max(1) as u32);
            out.push(Source {
                id: format!("screen:{}", m.0 as isize),
                kind: "screen",
                name: if many { format!("Screen {}", i + 1) } else { "Your screen".into() },
                app: None,
                width: w,
                height: h,
                primary: *primary,
                thumbnail: screen_picture(&f, r).map(|b| data_url("image/jpeg", &b)),
                icon: None,
            });
        }

        let mut windows: Vec<HWND> = Vec::new();
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe extern "system" fn on_window(hwnd: HWND, data: LPARAM) -> BOOL {
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            let list = unsafe { &mut *(data.0 as *mut Vec<HWND>) };
            if shareable(hwnd) {
                list.push(hwnd);
            }
            BOOL(1)
        }
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let _ = EnumWindows(Some(on_window), LPARAM(&mut windows as *mut _ as isize));
        }
        for hwnd in windows {
            let Some(r) = window_rect(hwnd) else { continue };
            let (w, h) = ((r.right - r.left) as u32, (r.bottom - r.top) as u32);
            out.push(Source {
                id: format!("window:{}", hwnd.0 as isize),
                kind: "window",
                name: title(hwnd),
                app: app_name(hwnd),
                width: w,
                height: h,
                primary: false,
                thumbnail: window_picture(&f, hwnd, w, h).map(|b| data_url("image/jpeg", &b)),
                icon: icon(&f, hwnd).map(|b| data_url("image/png", &b)),
            });
        }
        Some(out)
    }

    /// An app's own window someone would want to share: visible, titled,
    /// not a tool window or a hidden (cloaked) one, not the desktop.
    fn shareable(hwnd: HWND) -> bool {
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() || GetWindowTextLengthW(hwnd) == 0 {
                return false;
            }
            if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
                return false;
            }
            if GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
                return false;
            }
            let mut cloaked = 0u32;
            if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4).is_ok() && cloaked != 0 {
                return false;
            }
            let mut class = [0u16; 64];
            let n = GetClassNameW(hwnd, &mut class) as usize;
            let class = String::from_utf16_lossy(&class[..n]);
            if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
                return false;
            }
        }
        window_rect(hwnd).is_some_and(|r| r.right - r.left >= MIN_WINDOW && r.bottom - r.top >= MIN_WINDOW)
    }

    /// Where the window is on screen, without its invisible resize borders.
    fn window_rect(hwnd: HWND) -> Option<RECT> {
        let mut r = RECT::default();
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut c_void, std::mem::size_of::<RECT>() as u32) }
            .ok()?;
        (r.right > r.left && r.bottom > r.top).then_some(r)
    }

    fn title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let n = unsafe { GetWindowTextW(hwnd, &mut buf) } as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    /// The app a window belongs to, from its program's name ("Code", "Firefox").
    fn process_id(hwnd: HWND) -> Option<u32> {
        let mut pid = 0u32;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid == 0 {
            return None;
        }
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        if pid == unsafe { GetCurrentProcessId() } {
            return None;
        }
        Some(pid)
    }

    fn executable(hwnd: HWND) -> Option<String> {
        let pid = process_id(hwnd)?;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let ok = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) }.is_ok();
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let _ = unsafe { CloseHandle(process) };
        if !ok {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }

    pub fn is_program(window: isize, path: &str) -> bool {
        executable(HWND(window as *mut c_void)).is_some_and(|p| crate::games::normal(&p) == crate::games::normal(path))
    }

    fn app_name(hwnd: HWND) -> Option<String> {
        let path = executable(hwnd)?;
        program_name(&path)
    }

    fn program_name(path: &str) -> Option<String> {
        if let Some(name) = description(path) {
            return Some(name);
        }
        let stem = std::path::Path::new(&path).file_stem()?.to_string_lossy().to_string();
        let mut chars = stem.chars();
        Some(chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or(stem))
    }

    /// Icons of games already seen, by program: they're asked for once.
    static GAME_ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

    /// The main windows of other programs, front to back, minimised ones
    /// included. Never reads titles or takes pictures.
    fn main_windows() -> Vec<HWND> {
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- synchronous window enumeration
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            // SAFETY: EnumWindows calls synchronously with the Vec below.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- synchronous window enumeration
            unsafe {
                if IsWindowVisible(hwnd).as_bool() && !GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
                    (*(data.0 as *mut Vec<HWND>)).push(hwnd);
                }
            }
            BOOL(1)
        }
        let mut windows: Vec<HWND> = Vec::new();
        // SAFETY: the callback borrows windows only for this call.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- synchronous window enumeration
        unsafe { let _ = EnumWindows(Some(collect), LPARAM(&mut windows as *mut _ as isize)); }
        windows
    }

    /// Programs you can open that aren't known as games, for adding one by hand.
    pub fn programs() -> Vec<Game> {
        let marked = crate::games::marked_by_windows();
        let mut found: Vec<Game> = Vec::new();
        for hwnd in main_windows() {
            if !shareable(hwnd) { continue; }
            let Some(path) = executable(hwnd) else { continue };
            if !crate::games::can_be_added(&path) || crate::games::is_game(&path, &marked) || found.iter().any(|g| g.path == path) { continue; }
            let Some(name) = program_name(&path).map(|n| n.trim().to_string()).filter(|n| !n.is_empty() && n.len() <= 96) else { continue };
            let icon = game_icon(&path, hwnd);
            found.push(Game { name, path, window: None, icon });
        }
        found.sort_by_key(|g| g.name.to_lowercase());
        found
    }

    pub fn games(added: &[AddedGame]) -> Vec<Game> {
        let marked = crate::games::marked_by_windows();
        let mut games: Vec<Game> = Vec::new();
        for hwnd in main_windows() {
            let Some(path) = executable(hwnd) else { continue };
            let lower = crate::games::normal(&path);
            let by_hand = added.iter().find(|a| crate::games::normal(&a.path) == lower);
            if by_hand.is_none() && !crate::games::is_game(&path, &marked) { continue; }
            let Some(name) = by_hand.map(|a| a.name.clone()).or_else(|| crate::games::name(&path, description(&path))) else { continue };
            let window = shareable(hwnd).then(|| format!("window:{}", hwnd.0 as isize));
            // One game can have several windows: keep one that can be shared.
            if let Some(seen) = games.iter_mut().find(|g| g.name == name) {
                seen.window = seen.window.take().or(window);
                continue;
            }
            let icon = game_icon(&path, hwnd);
            games.push(Game { name, path, window, icon });
        }
        games.sort_by_key(|g| g.window.is_none());
        games
    }

    fn game_icon(path: &str, hwnd: HWND) -> Option<String> {
        if let Some(icon) = GAME_ICONS.lock().ok()?.get_or_insert_default().get(path) {
            return icon.clone();
        }
        let icon = wic().ok().and_then(|f| icon(&f, hwnd)).map(|b| data_url("image/png", &b));
        GAME_ICONS.lock().ok()?.get_or_insert_default().insert(path.to_string(), icon.clone());
        icon
    }

    /// The name a program gives itself ("Microsoft Edge"), from its file's
    /// version information.
    fn description(path: &str) -> Option<String> {
        use windows::core::HSTRING;
        use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
        let file = HSTRING::from(path);
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let size = GetFileVersionInfoSizeW(&file, None);
            if size == 0 {
                return None;
            }
            let mut data = vec![0u8; size as usize];
            GetFileVersionInfoW(&file, None, size, data.as_mut_ptr() as *mut c_void).ok()?;
            // The first language the file lists, then its description.
            let mut ptr = std::ptr::null_mut();
            let mut len = 0u32;
            if !VerQueryValueW(data.as_ptr() as *const c_void, &HSTRING::from("\\VarFileInfo\\Translation"), &mut ptr, &mut len).as_bool() || len < 4 {
                return None;
            }
            let lang = *(ptr as *const u16);
            let page = *(ptr as *const u16).add(1);
            let key = HSTRING::from(format!("\\StringFileInfo\\{lang:04x}{page:04x}\\FileDescription"));
            if !VerQueryValueW(data.as_ptr() as *const c_void, &key, &mut ptr, &mut len).as_bool() || len == 0 {
                return None;
            }
            let text = std::slice::from_raw_parts(ptr as *const u16, len as usize);
            description_text(text)
        }
    }

    /// The description up to its end. Some programs (one music app among
    /// them) give the length in bytes rather than characters, so what
    /// follows the end is the next entry ("FileVersion"), not the name.
    pub(super) fn description_text(text: &[u16]) -> Option<String> {
        let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
        let name = String::from_utf16_lossy(&text[..end]).trim().to_string();
        (!name.is_empty()).then_some(name)
    }

    /// A 32-bit top-down bitmap to draw into, and its pixels.
    struct Canvas {
        dc: HDC,
        bitmap: HBITMAP,
        old: windows::Win32::Graphics::Gdi::HGDIOBJ,
        bits: *mut u8,
        width: i32,
        height: i32,
    }

    impl Canvas {
        fn new(reference: HDC, width: i32, height: i32) -> Option<Canvas> {
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            unsafe {
                let dc = CreateCompatibleDC(Some(reference));
                let info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: width,
                        biHeight: -height,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut bits = std::ptr::null_mut();
                let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
                    let _ = DeleteDC(dc);
                    return None;
                };
                let old = SelectObject(dc, bitmap.into());
                Some(Canvas { dc, bitmap, old, bits: bits as *mut u8, width, height })
            }
        }

        fn pixels(&self) -> &[u8] {
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            unsafe { std::slice::from_raw_parts(self.bits, (self.width * self.height * 4) as usize) }
        }
    }

    impl Drop for Canvas {
        fn drop(&mut self) {
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
            unsafe {
                SelectObject(self.dc, self.old);
                let _ = DeleteObject(self.bitmap.into());
                let _ = DeleteDC(self.dc);
            }
        }
    }

    fn thumb_size(w: i32, h: i32) -> (i32, i32) {
        let tw = THUMB_WIDTH as i32;
        (tw, ((h as i64 * tw as i64 / w.max(1) as i64) as i32).max(1))
    }

    /// A small picture of a screen now.
    fn screen_picture(f: &IWICImagingFactory, r: &RECT) -> Option<Vec<u8>> {
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let (tw, th) = thumb_size(w, h);
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let screen = GetDC(None);
            let picture = Canvas::new(screen, tw, th).and_then(|c| {
                SetStretchBltMode(c.dc, HALFTONE);
                StretchBlt(c.dc, 0, 0, tw, th, Some(screen), r.left, r.top, w, h, SRCCOPY)
                    .as_bool()
                    .then(|| jpeg(f, c.pixels(), tw as u32, th as u32, tw as u32 * 4, (tw as u32, th as u32)).ok())
                    .flatten()
            });
            ReleaseDC(None, screen);
            picture
        }
    }

    /// A small picture of a window now, drawn by the window itself, so it
    /// works for windows behind others too.
    fn window_picture(f: &IWICImagingFactory, hwnd: HWND, w: u32, h: u32) -> Option<Vec<u8>> {
        let (w, h) = (w as i32, h as i32);
        let (tw, th) = thumb_size(w, h);
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let screen = GetDC(None);
            let picture = (|| {
                let full = Canvas::new(screen, w, h)?;
                if !PrintWindow(hwnd, full.dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool() {
                    return None;
                }
                let small = Canvas::new(screen, tw, th)?;
                SetStretchBltMode(small.dc, HALFTONE);
                if !StretchBlt(small.dc, 0, 0, tw, th, Some(full.dc), 0, 0, w, h, SRCCOPY).as_bool() {
                    return None;
                }
                jpeg(f, small.pixels(), tw as u32, th as u32, tw as u32 * 4, (tw as u32, th as u32)).ok()
            })();
            ReleaseDC(None, screen);
            picture
        }
    }

    /// The icon a window answers with. An app that stopped answering doesn't hold this up.
    fn asked_icon(hwnd: HWND, size: u32) -> isize {
        let mut handle = 0usize;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe { SendMessageTimeoutW(hwnd, WM_GETICON, WPARAM(size as usize), LPARAM(0), SMTO_ABORTIFHUNG, 200, Some(&mut handle)) };
        handle as isize
    }

    /// The window's app icon, as PNG.
    fn icon(f: &IWICImagingFactory, hwnd: HWND) -> Option<Vec<u8>> {
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        unsafe {
            let mut handle = asked_icon(hwnd, ICON_BIG);
            if handle == 0 {
                handle = asked_icon(hwnd, ICON_SMALL2);
            }
            if handle == 0 {
                handle = GetClassLongPtrW(hwnd, GCLP_HICON) as isize;
            }
            if handle == 0 {
                handle = GetClassLongPtrW(hwnd, GCLP_HICONSM) as isize;
            }
            if handle == 0 {
                return None;
            }
            let screen = GetDC(None);
            let picture = Canvas::new(screen, ICON_SIZE, ICON_SIZE).and_then(|c| {
                DrawIconEx(c.dc, 0, 0, HICON(handle as *mut c_void), ICON_SIZE, ICON_SIZE, 0, None, DI_NORMAL).ok()?;
                let mut pixels = c.pixels().to_vec();
                // Old icons draw without transparency: show them as drawn.
                if pixels.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
                    for p in pixels.as_chunks_mut::<4>().0 {
                        p[3] = 255;
                    }
                }
                png(f, &pixels, ICON_SIZE as u32, ICON_SIZE as u32).ok()
            });
            ReleaseDC(None, screen);
            picture
        }
    }

    // Capturing ----------------------------------------------------------------

    /// One capture going on, kept until it's stopped or its window closes.
    struct Capture {
        session: GraphicsCaptureSession,
        pid: Option<u32>,
        /// A whole screen, whose sound is every app's.
        whole: bool,
        sound_started: bool,
        pool: Direct3D11CaptureFramePool,
        stopped: Arc<AtomicBool>,
        limits: Arc<Limits>,
    }

    /// How big and how often frames go, changeable while capturing.
    struct Limits {
        max_height: AtomicU32,
        max_fps: AtomicU32,
    }

    impl Limits {
        fn every(&self) -> Duration {
            Duration::from_secs_f64(1.0 / f64::from(self.max_fps.load(Ordering::Relaxed).clamp(1, super::MAX_FPS)))
        }
    }

    // SAFETY: the capture objects are agile WinRT objects, usable from any
    // thread; they're only closed through this map.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
    unsafe impl Send for Capture {}

    static CAPTURES: Mutex<Option<HashMap<u32, Capture>>> = Mutex::new(None);
    static NEXT: AtomicU32 = AtomicU32::new(1);

    /// The graphics device a capture copies its frames with, and what it
    /// remembers between frames.
    struct Gpu {
        d3d: ID3D11Device,
        context: ID3D11DeviceContext,
        /// A texture the processor can read, and its size.
        staging: Option<(ID3D11Texture2D, u32, u32)>,
        /// The same device as WinRT sees it, for remaking the frame pool.
        device: IDirect3DDevice,
        pace: Pace,
        size: SizeInt32,
        /// The fast way (see `capture_gpu.rs`), until it fails; then JPEG.
        converter: Option<Converter>,
    }

    // SAFETY: a D3D11 device may be used from any thread; its immediate
    // context isn't, which is why the whole of this sits behind one mutex.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
    unsafe impl Send for Gpu {}

    /// A frame copied off the graphics card, waiting to be encoded.
    struct Frame {
        pixels: Vec<u8>,
        width: u32,
        height: u32,
    }

    /// Reads frames off the graphics card and hands them to the window, on a thread of its own.
    struct Reader {
        context: ID3D11DeviceContext,
    }

    // SAFETY: the device's context is made safe to use from several threads
    // (`capture_gpu::share_between_threads`) before a Reader is made.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- see SAFETY above.
    unsafe impl Send for Reader {}

    impl Reader {
        fn run(self, jobs: mpsc::Receiver<Job>, mut buffers: Arc<Buffers>, window: tauri::WebviewWindow, number: u32, stopped: Arc<AtomicBool>) {
            while let Ok(job) = jobs.recv() {
                if stopped.load(Ordering::SeqCst) {
                    break;
                }
                let need = capture_gpu::HEADER + capture_gpu::nv12_len(job.width(), job.height());
                if buffers.size < need {
                    // Bigger now (the window grew, or a higher resolution was chosen).
                    let Some(bigger) = Buffers::new(&window, need) else { break };
                    std::mem::replace(&mut buffers, bigger).close(&window);
                }
                // The window hasn't read the last ones yet: this frame is skipped.
                let Some((i, memory)) = buffers.take() else { continue };
                if !capture_gpu::read(&self.context, &job, memory) {
                    buffers.give_back(i);
                    continue;
                }
                let json = format!(r#"{{"capture":{number},"width":{},"height":{},"timestamp":{}}}"#, job.width(), job.height(), job.timestamp_us);
                drop(job);
                if !buffers.post(&window, i, json) {
                    break;
                }
            }
            buffers.close(&window);
        }
    }

    fn err(e: windows::core::Error) -> String {
        e.message().to_string()
    }

    pub fn start(id: &str, max_height: u32, max_fps: u32, shared: Option<tauri::WebviewWindow>, channel: Channel<InvokeResponseBody>) -> Result<u32, String> {
        com();
        if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
            return Err("This version of Windows can't share a chosen screen. Update Windows, or use the system's picker.".into());
        }
        let (kind, raw) = id.split_once(':').ok_or("That isn't something to share.")?;
        let raw: isize = raw.parse().map_err(|_| "That isn't something to share.")?;
        let pid = if kind == "window" { process_id(HWND(raw as *mut c_void)) } else { None };
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(err)?;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let item: GraphicsCaptureItem = unsafe {
            match kind {
                "screen" => interop.CreateForMonitor(HMONITOR(raw as *mut c_void)),
                "window" => interop.CreateForWindow(HWND(raw as *mut c_void)),
                _ => return Err("That isn't something to share.".into()),
            }
        }
        .map_err(|_| "That screen or window isn't there any more.".to_string())?;

        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let create = |flags: D3D11_CREATE_DEVICE_FLAG| unsafe {
            let mut d3d: Option<ID3D11Device> = None;
            let mut context: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut d3d), None, Some(&mut context))
                .map(|()| d3d.zip(context))
        };
        // Video support lets the card scale and convert frames; without it, they go as JPEG.
        let (d3d, context) = create(D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT)
            .or_else(|_| create(D3D11_CREATE_DEVICE_BGRA_SUPPORT))
            .map_err(err)?
            .ok_or("No graphics device.")?;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
        let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&d3d.cast::<IDXGIDevice>().map_err(err)?) }
            .map_err(err)?
            .cast()
            .map_err(err)?;
        let size = item.Size().map_err(err)?;
        let format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
        // Three, so a frame on its way to the card's converter doesn't hold up the next.
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, format, 3, size).map_err(err)?;
        let session = pool.CreateCaptureSession(&item).map_err(err)?;
        // Windows 11 can leave out the yellow border, and the pointer shows.
        let _ = session.SetIsBorderRequired(false);
        let _ = session.SetIsCursorCaptureEnabled(true);
        // Windows otherwise hands over a frame at most every 16 ms or so,
        // which held fast games near 52 frames a second whatever was asked
        // for. Every frame comes now; `Pace` keeps the ones that are due,
        // before any work is done on them. Older Windows has no such
        // setting and keeps its default.
        let _ = session.SetMinUpdateInterval(windows::Foundation::TimeSpan { Duration: 0 });

        let stopped = Arc::new(AtomicBool::new(false));
        let limits = Arc::new(Limits { max_height: AtomicU32::new(max_height), max_fps: AtomicU32::new(max_fps) });
        let number = NEXT.fetch_add(1, Ordering::SeqCst);
        // JPEG frames, for when the fast way isn't there. Encoding happens off
        // the capture's thread; a frame that comes while the last is still
        // being encoded is skipped.
        let (to_encoder, frames) = mpsc::sync_channel::<Frame>(1);
        {
            let channel = channel.clone();
            let stopped = stopped.clone();
            let limits = limits.clone();
            std::thread::Builder::new()
                .name("selfchat-capture-encode".into())
                .spawn(move || {
                    let Ok(f) = wic() else { return };
                    while let Ok(frame) = frames.recv() {
                        if stopped.load(Ordering::SeqCst) {
                            break;
                        }
                        let out = scaled(frame.width, frame.height, limits.max_height.load(Ordering::Relaxed));
                        if let Ok(bytes) = jpeg(&f, &frame.pixels, frame.width, frame.height, frame.width * 4, out) {
                            if channel.send(InvokeResponseBody::Raw(bytes)).is_err() {
                                break;
                            }
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
        }

        // The fast way, where the card and the window can: frames read off
        // the card on a thread of their own and handed over in shared memory.
        let first = scaled(size.Width.max(2) as u32, size.Height.max(2) as u32, max_height);
        let fast = shared.and_then(|window| {
            let converter = Converter::new(&d3d, &context)?;
            let buffers = Buffers::new(&window, capture_gpu::HEADER + capture_gpu::nv12_len(first.0, first.1))?;
            capture_gpu::share_between_threads(&d3d);
            Some((converter, buffers, window))
        });
        let (to_reader, jobs) = mpsc::sync_channel::<Job>(1);
        tracing::info!(fast = fast.is_some(), "sharing a screen or window");
        let converter = match fast {
            Some((converter, buffers, window)) => {
                let reader = Reader { context: context.clone() };
                let stopped = stopped.clone();
                std::thread::Builder::new()
                    .name("selfchat-capture-read".into())
                    .spawn(move || reader.run(jobs, buffers, window, number, stopped))
                    .map_err(|e| e.to_string())?;
                Some(converter)
            }
            None => None,
        };

        let state = Mutex::new(Gpu { d3d, context, staging: None, device: device.clone(), pace: Pace::new(), size, converter });
        let handler_stopped = stopped.clone();
        let handler_limits = limits.clone();
        let handler = TypedEventHandler::<Direct3D11CaptureFramePool, windows::core::IInspectable>::new(
            move |sender: Ref<Direct3D11CaptureFramePool>, _| {
                let pool = sender.ok()?;
                let frame = pool.TryGetNextFrame()?;
                if handler_stopped.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                let content = frame.ContentSize()?;
                // The window was resized: catch up from the next frame.
                if content != st.size {
                    st.size = content;
                    pool.Recreate(&st.device, format, 3, content)?;
                    return Ok(());
                }
                if !st.pace.take(Instant::now(), handler_limits.every()) {
                    return Ok(());
                }
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
                let texture: ID3D11Texture2D = unsafe { frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()? };
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
                unsafe { texture.GetDesc(&mut desc) };
                let (width, height) = ((content.Width as u32).min(desc.Width), (content.Height as u32).min(desc.Height));
                if width < 2 || height < 2 {
                    return Ok(());
                }
                if let Some(converter) = st.converter.as_mut() {
                    // When it was captured, in microseconds: frames keep an even beat to the encoder.
                    let at = frame.SystemRelativeTime().map(|t| t.Duration / 10).unwrap_or(0);
                    let out = scaled(width, height, handler_limits.max_height.load(Ordering::Relaxed));
                    match converter.convert(&texture, (width, height), out, at) {
                        // Busy reading the last one: this one is skipped, and its place freed.
                        Ok(Some(job)) => drop(to_reader.try_send(job)),
                        Ok(None) => {}
                        Err(e) => {
                            tracing::warn!(error = %e, "sharing goes on as JPEG: the graphics card couldn't convert a frame");
                            st.converter = None;
                        }
                    }
                    return Ok(());
                }
                // A texture the processor can read, made again when the size changes.
                if !st.staging.as_ref().is_some_and(|(_, w, h)| (*w, *h) == (desc.Width, desc.Height)) {
                    let staging_desc = D3D11_TEXTURE2D_DESC {
                        Usage: D3D11_USAGE_STAGING,
                        BindFlags: 0,
                        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                        MiscFlags: 0,
                        ..desc
                    };
                    let mut staging = None;
                    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
                    unsafe { st.d3d.CreateTexture2D(&staging_desc, None, Some(&mut staging))? };
                    st.staging = staging.map(|t| (t, desc.Width, desc.Height));
                }
                let Some((staging, _, _)) = st.staging.as_ref() else { return Ok(()) };
                let context = &st.context;
                let mut pixels = vec![0u8; (width * height * 4) as usize];
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- Windows capture calls; see the SAFETY notes.
                unsafe {
                    context.CopyResource(staging, &texture);
                    let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                    context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
                    let src = mapped.pData as *const u8;
                    let row = (width * 4) as usize;
                    for y in 0..height as usize {
                        std::ptr::copy_nonoverlapping(src.add(y * mapped.RowPitch as usize), pixels.as_mut_ptr().add(y * row), row);
                    }
                    context.Unmap(staging, 0);
                }
                let _ = to_encoder.try_send(Frame { pixels, width, height });
                Ok(())
            },
        );
        pool.FrameArrived(&handler).map_err(err)?;

        // The window closing ends the share: an empty message says so.
        let closed_channel = channel.clone();
        let closed_stopped = stopped.clone();
        let _ = item.Closed(&TypedEventHandler::<GraphicsCaptureItem, windows::core::IInspectable>::new(move |_, _| {
            if !closed_stopped.swap(true, Ordering::SeqCst) {
                let _ = closed_channel.send(InvokeResponseBody::Raw(Vec::new()));
            }
            Ok(())
        }));
        session.StartCapture().map_err(err)?;
        CAPTURES
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get_or_insert_with(HashMap::new)
            .insert(number, Capture { session, pool, stopped, limits, pid, whole: kind == "screen", sound_started: false });
        Ok(number)
    }

    pub fn set_limits(number: u32, max_height: u32, max_fps: u32) {
        if let Some(c) = CAPTURES.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|m| m.get(&number)) {
            c.limits.max_height.store(max_height, Ordering::Relaxed);
            c.limits.max_fps.store(max_fps.max(1), Ordering::Relaxed);
        }
    }

    pub async fn sound(number: u32, send: impl FnMut(&[f32]) -> bool + Send + 'static) -> Result<(), String> {
        let (from, stopped) = {
            let mut captures = CAPTURES.lock().unwrap_or_else(|p| p.into_inner());
            let c = captures.as_mut().and_then(|m| m.get_mut(&number)).ok_or("That window closed.")?;
            // A window sends its app's sound; a whole screen, every app's but ours.
            let from = match (c.pid, c.whole) {
                (Some(pid), _) => crate::game_audio::SoundOf::App(pid),
                (None, true) => crate::game_audio::SoundOf::AllBut(std::process::id()),
                (None, false) => return Err("Choose a window or a screen to share its sound.".into()),
            };
            if c.sound_started { return Err("Already sharing sound.".into()); }
            c.sound_started = true;
            (from, c.stopped.clone())
        };
        let (ready, started) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            if wasapi::initialize_mta().is_err() { return; }
            let _ = crate::game_audio::capture(from, stopped, send, ready);
            // SAFETY: all audio objects dropped on the thread that initialised COM.
            // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- balance initialize_mta
            unsafe { wasapi::deinitialize(); }
        });
        tokio::time::timeout(Duration::from_secs(5), started).await.ok().and_then(Result::ok)
            .ok_or_else(|| "Couldn't share this app's sound. Your screen is still shared.".into())
    }

    pub fn stop(number: u32) {
        let capture = CAPTURES.lock().unwrap_or_else(|p| p.into_inner()).as_mut().and_then(|m| m.remove(&number));
        if let Some(c) = capture {
            c.stopped.store(true, Ordering::SeqCst);
            let _ = c.session.Close();
            let _ = c.pool.Close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::scaled;

    #[test]
    fn frames_keep_their_shape_and_even_sizes() {
        assert_eq!(scaled(2560, 1440, 1080), (1920, 1080));
        assert_eq!(scaled(1920, 1080, 0), (1920, 1080));
        assert_eq!(scaled(1281, 721, 0), (1280, 720));
        assert_eq!(scaled(800, 600, 1080), (800, 600), "never made bigger");
    }

    #[cfg(windows)]
    #[test]
    fn a_program_name_ends_where_its_text_does() {
        use super::imp::description_text;
        let utf16 = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
        // A length in bytes reads on past the name into the next entry.
        let mut long = utf16("Spotify\0\0\0");
        long.extend(utf16("\u{8}\u{1}FileVersion"));
        assert_eq!(description_text(&long).as_deref(), Some("Spotify"));
        assert_eq!(description_text(&utf16("Microsoft Edge")).as_deref(), Some("Microsoft Edge"), "no end mark at all");
        assert_eq!(description_text(&utf16("\0junk")), None, "empty");
    }
}
