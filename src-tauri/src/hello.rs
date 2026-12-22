//! The computer's own unlock for the app lock, instead of selfchat's PIN:
//! Windows Hello on Windows (face, fingerprint or the Windows PIN), Touch ID
//! or the Mac's password on macOS, the desktop's polkit prompt on Linux
//! (your password, or a fingerprint where the system is set up for one), and
//! your fingerprint, face or screen lock on Android.
//! The PIN stays as the fallback everywhere.

/// What the computer's unlock is called on screen, or None when this
/// computer has none the app can use.
pub fn name() -> Option<String> {
    imp::name()
}

/// Asks the computer's unlock, over `window` (the main window's handle on
/// Windows, unused elsewhere). True when it's you.
pub fn verify(window: isize, message: &str) -> bool {
    imp::verify(window, message)
}

#[cfg(windows)]
mod imp {
    use windows::core::{factory, HSTRING};
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows_future::IAsyncOperation;

    pub fn name() -> Option<String> {
        UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.join())
            .is_ok_and(|a| a == UserConsentVerifierAvailability::Available)
            .then(|| "Windows Hello".to_string())
    }

    /// Asks Windows Hello, over `hwnd`, so the prompt comes up in front.
    pub fn verify(hwnd: isize, message: &str) -> bool {
        let run = || -> windows::core::Result<bool> {
            let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
            let op: IAsyncOperation<UserConsentVerificationResult> =
                // SAFETY: `hwnd` is this app's window. The OS shows the consent
                // prompt on it and does not keep the pointer.
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
                unsafe { interop.RequestVerificationForWindowAsync(HWND(hwnd as *mut _), &HSTRING::from(message))? };
            Ok(op.join()? == UserConsentVerificationResult::Verified)
        };
        run().unwrap_or(false)
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::mpsc;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LABiometryType, LAContext, LAPolicy};

    /// Touch ID, or the Mac's password when there's no Touch ID: the system
    /// offers whichever it has.
    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthentication;

    pub fn name() -> Option<String> {
        // SAFETY: a fresh context, used on this thread only; both calls are
        // plain queries.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            let ctx = LAContext::new();
            ctx.canEvaluatePolicy_error(POLICY).ok()?;
            Some(if ctx.biometryType() == LABiometryType::TouchID { "Touch ID" } else { "your Mac's password" }.to_string())
        }
    }

    pub fn verify(_window: isize, message: &str) -> bool {
        let (tx, rx) = mpsc::channel();
        let reply = RcBlock::new(move |ok: Bool, _err: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        // SAFETY: the context stays alive until the reply arrives (we wait
        // on it below), and the reply block only sends on a channel, which
        // is safe from any thread.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        let ctx = unsafe { LAContext::new() };
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe { ctx.evaluatePolicy_localizedReason_reply(POLICY, &NSString::from_str(&reason(message)), &reply) };
        let ok = rx.recv_timeout(Duration::from_secs(300)).unwrap_or(false);
        drop(ctx);
        ok
    }

    /// macOS shows "selfchat is trying to <reason>", so it reads as a verb.
    fn reason(message: &str) -> String {
        if message == "Open selfchat" { "open your chats".into() } else { message.to_lowercase() }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    //! polkit, through `pkcheck`, with the `app.selfchat.unlock` action the
    //! .deb and .rpm packages install (see `src-tauri/linux/`). The action
    //! asks for your own password ("auth_self"); systems set up for
    //! fingerprints offer that instead, as polkit goes through PAM. Where
    //! the action isn't installed (an AppImage), there's no system unlock
    //! and the PIN is used.

    use std::process::{Command, Stdio};

    const ACTION: &str = "app.selfchat.unlock";
    const POLICY: &str = "/usr/share/polkit-1/actions/app.selfchat.unlock.policy";

    pub fn name() -> Option<String> {
        let installed = std::path::Path::new(POLICY).exists();
        let pkcheck = Command::new("pkcheck").arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
        (installed && pkcheck).then(|| "your computer's password".to_string())
    }

    pub fn verify(_window: isize, _message: &str) -> bool {
        // Checks this process, so polkit asks the person at this desktop
        // session; the answer isn't remembered ("auth_self", not "_keep").
        Command::new("pkcheck")
            .args(["--action-id", ACTION, "--process", &std::process::id().to_string(), "--allow-user-interaction"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
}

#[cfg(target_os = "android")]
mod imp {
    pub fn name() -> Option<String> {
        crate::phone::can_unlock().then(|| "your fingerprint or screen lock".to_string())
    }

    pub fn verify(_window: isize, message: &str) -> bool {
        crate::phone::unlock(message)
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux", target_os = "android")))]
mod imp {
    pub fn name() -> Option<String> {
        None
    }

    pub fn verify(_window: isize, _message: &str) -> bool {
        false
    }
}
