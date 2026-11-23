//! Windows Hello (face, fingerprint or the Windows PIN) for the app lock.
//! Elsewhere it isn't available yet, and the app asks for selfchat's PIN.

#[cfg(windows)]
mod imp {
    use windows::core::{factory, HSTRING};
    use windows_future::IAsyncOperation;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

    pub fn available() -> bool {
        UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.join())
            .is_ok_and(|a| a == UserConsentVerifierAvailability::Available)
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

#[cfg(not(windows))]
mod imp {
    pub fn available() -> bool {
        false
    }

    pub fn verify(_hwnd: isize, _message: &str) -> bool {
        false
    }
}

pub use imp::{available, verify};
