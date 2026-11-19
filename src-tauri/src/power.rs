//! Sleep: when the computer is about to sleep, you show as Away, and friends
//! are told straight away, since nothing can be sent while it sleeps. When it
//! wakes, the UI's idle check puts you back to Online as soon as you use it.
//!
//! Windows only for now; elsewhere friends see you as offline once your
//! status stops being refreshed.

use tauri::AppHandle;

/// Starts listening for sleep. Call once, at start.
#[cfg(windows)]
pub fn watch(app: &AppHandle) {
    use std::sync::OnceLock;

    use windows_sys::Win32::System::Power::{PowerRegisterSuspendResumeNotification, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_APMSUSPEND};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    // Windows keeps a pointer to this for as long as the app runs.
    static PARAMS: OnceLock<usize> = OnceLock::new();

    unsafe extern "system" fn on_power(_: *const core::ffi::c_void, kind: u32, _: *const core::ffi::c_void) -> u32 {
        if kind == PBT_APMSUSPEND {
            if let Some(app) = APP.get() {
                going_to_sleep(app);
            }
        }
        0
    }

    if APP.set(app.clone()).is_err() {
        return;
    }
    let params = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(on_power), Context: std::ptr::null_mut() }));
    let _ = PARAMS.set(params as *mut _ as usize);
    let mut handle = std::ptr::null_mut();
    // SAFETY: `params` lives for the rest of the program, and the callback
    // only reads the app handle set above.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
    let err = unsafe { PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, params as *mut _ as _, &mut handle) };
    if err != 0 {
        tracing::warn!(err, "couldn't watch for sleep");
    }
}

#[cfg(not(windows))]
pub fn watch(_app: &AppHandle) {}

/// Away, and tell friends now: Windows gives about two seconds.
#[cfg_attr(not(windows), allow(dead_code))]
fn going_to_sleep(app: &AppHandle) {
    use std::sync::Arc;
    use tauri::Manager;

    if let Some(core) = app.try_state::<Arc<selfchat_core::Core>>() {
        core.set_idle(true);
    }
    let Some(state) = app.try_state::<crate::NetState>() else { return };
    let net = tauri::async_runtime::block_on(async { state.0.lock().await.clone() });
    if let Some(net) = net {
        tauri::async_runtime::block_on(net.announce_presence());
    }
}
