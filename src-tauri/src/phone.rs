//! What the app asks an Android phone for, through `Phone.kt`: files picked
//! in Android's own picker, the microphone, the phone's own unlock, and
//! keeping a call and a shared screen going while another app is in front.
//!
//! Most of these wait for the person to answer, so call them off the main
//! thread (`spawn_blocking`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

use jni::objects::{GlobalRef, JByteArray, JClass, JObject, JString, JValue};
use jni::{JNIEnv, JavaVM};
use tauri::ipc::{Channel, InvokeResponseBody};

/// The JVM and the `Phone` class: threads Rust started can't look up the
/// app's classes, so it's kept from the first call Kotlin makes.
static PHONE: OnceLock<(JavaVM, GlobalRef)> = OnceLock::new();

/// Runs `f` with the `Phone` class. None when there's no phone to ask yet,
/// or Kotlin threw.
fn with_phone<T>(f: impl FnOnce(&mut JNIEnv, &JClass) -> jni::errors::Result<T>) -> Option<T> {
    let (vm, class) = PHONE.get()?;
    let mut env = vm.attach_current_thread().ok()?;
    // SAFETY: the global reference lives as long as the process.
    // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- JNI needs it; see SAFETY above.
    let class = JClass::from(unsafe { JObject::from_raw(class.as_obj().as_raw()) });
    let result = env.with_local_frame(8, |env| f(env, &class));
    if result.is_err() {
        let _ = env.exception_clear();
    }
    result.map_err(|e| tracing::warn!(error = %e, "couldn't ask the phone")).ok()
}

fn text(env: &mut JNIEnv, value: JObject) -> jni::errors::Result<String> {
    Ok(env.get_string(&JString::from(value))?.into())
}

// Files ----------------------------------------------------------------------

/// Whether this is an address from Android's picker rather than a file.
pub fn is_address(path: &str) -> bool {
    path.starts_with("content://")
}

/// Copies a picked file into the app's cache and returns the copy, which can
/// be read like any file. None when it can't be read.
pub fn import_file(address: &str) -> Option<String> {
    with_phone(|env, class| {
        let address = env.new_string(address)?;
        let path = env
            .call_static_method(class, "importFile", "(Ljava/lang/String;)Ljava/lang/String;", &[(&address).into()])?
            .l()?;
        text(env, path)
    })
    .filter(|p| !p.is_empty())
}

/// Removes the copies of files picked before: sent ones are in selfchat's
/// own encrypted files. Call once, at start.
pub fn clear_imported(cache_dir: &Path) {
    let _ = std::fs::remove_dir_all(cache_dir.join("picked"));
    let _ = std::fs::remove_dir_all(cache_dir.join("saving"));
}

/// A save to a place picked in Android's save screen: written to a file in
/// the cache first, then copied there. Dropped without [`Saving::finish`],
/// nothing is left behind in either place.
pub struct Saving {
    file: PathBuf,
    address: Option<String>,
}

impl Saving {
    pub fn new(cache_dir: &Path, address: &str) -> std::io::Result<Self> {
        let folder = cache_dir.join("saving");
        std::fs::create_dir_all(&folder)?;
        Ok(Self { file: folder.join(uuid::Uuid::new_v4().simple().to_string()), address: Some(address.to_owned()) })
    }

    /// Where to write it.
    pub fn file(&self) -> &Path {
        &self.file
    }

    /// Copies what was written to the place picked.
    pub fn finish(mut self) -> Result<(), String> {
        let Some(address) = self.address.clone() else { return Ok(()) };
        let done = with_phone(|env, class| {
            let from = env.new_string(self.file.to_string_lossy())?;
            let to = env.new_string(&address)?;
            env.call_static_method(class, "exportFile", "(Ljava/lang/String;Ljava/lang/String;)Z", &[(&from).into(), (&to).into()])?.z()
        });
        if done == Some(true) {
            self.address = None;
            Ok(())
        } else {
            Err("Couldn't save there. Try another place.".into())
        }
    }
}

impl Drop for Saving {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.file);
        if let Some(address) = &self.address {
            with_phone(|env, class| {
                let address = env.new_string(address)?;
                env.call_static_method(class, "discard", "(Ljava/lang/String;)V", &[(&address).into()])?.v()
            });
        }
    }
}

// The microphone and the phone's own unlock --------------------------------------

/// Whether selfchat may use the microphone, asking the first time.
pub fn ask_for_microphone() -> Result<(), String> {
    match with_phone(|env, class| env.call_static_method(class, "askForMicrophone", "()Z", &[])?.z()) {
        Some(true) => Ok(()),
        _ => Err("selfchat isn't allowed to use your microphone. Allow it in Settings › Apps › selfchat › Permissions.".into()),
    }
}

/// Whether the phone has an unlock of its own to ask for.
pub fn can_unlock() -> bool {
    with_phone(|env, class| env.call_static_method(class, "canUnlock", "()Z", &[])?.z()).unwrap_or(false)
}

/// Asks for the fingerprint, face or screen lock. True when it's you.
pub fn unlock(message: &str) -> bool {
    with_phone(|env, class| {
        let message = env.new_string(message)?;
        env.call_static_method(class, "unlock", "(Ljava/lang/String;)Z", &[(&message).into()])?.z()
    })
    .unwrap_or(false)
}

// Calls ----------------------------------------------------------------------

/// Says who you're in a call with, or that you aren't any more, so the call
/// goes on while another app is in front. Only a change is passed on.
pub fn set_call(with: Option<&str>) {
    static LAST: Mutex<Option<String>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
    if last.as_deref() == with {
        return;
    }
    *last = with.map(str::to_owned);
    let json = with.map(|name| serde_json::json!({ "name": name }).to_string()).unwrap_or_default();
    with_phone(|env, class| {
        let json = env.new_string(json)?;
        env.call_static_method(class, "call", "(Ljava/lang/String;)V", &[(&json).into()])?.v()
    });
}

// Sharing the screen -------------------------------------------------------------

/// Where each shared screen's pictures go, by its number.
static CAPTURES: Mutex<Option<HashMap<u32, Channel<InvokeResponseBody>>>> = Mutex::new(None);

fn captures<T>(f: impl FnOnce(&mut HashMap<u32, Channel<InvokeResponseBody>>) -> T) -> T {
    f(CAPTURES.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new))
}

/// Asks to share the screen, and sends its pictures to `channel` as JPEGs.
/// The error is "cancelled" when you chose not to.
pub fn start_capture(max_height: u32, max_fps: u32, channel: Channel<InvokeResponseBody>) -> Result<u32, String> {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let session = NEXT.fetch_add(1, Ordering::Relaxed);
    captures(|c| c.insert(session, channel));
    let answer = with_phone(|env, class| {
        let args = [JValue::Int(session as i32), JValue::Int(max_height as i32), JValue::Int(max_fps as i32)];
        let answer = env.call_static_method(class, "startCapture", "(III)Ljava/lang/String;", &args)?.l()?;
        text(env, answer)
    })
    .unwrap_or_else(|| "Your screen couldn't be shared. Try again.".into());
    if answer.is_empty() {
        return Ok(session);
    }
    captures(|c| c.remove(&session));
    Err(answer)
}

pub fn stop_capture(session: u32) {
    captures(|c| c.remove(&session));
    with_phone(|env, class| env.call_static_method(class, "stopCapture", "(I)V", &[JValue::Int(session as i32)])?.v());
}

pub fn set_capture_limits(session: u32, max_height: u32, max_fps: u32) {
    with_phone(|env, class| {
        let args = [JValue::Int(session as i32), JValue::Int(max_height as i32), JValue::Int(max_fps as i32)];
        env.call_static_method(class, "setCaptureLimits", "(III)V", &args)?.v()
    });
}

// What Kotlin calls ----------------------------------------------------------------

#[no_mangle]
pub extern "system" fn Java_app_selfchat_Phone_ready(env: JNIEnv, class: JClass) {
    if PHONE.get().is_some() {
        return;
    }
    if let (Ok(vm), Ok(class)) = (env.get_java_vm(), env.new_global_ref(class)) {
        let _ = PHONE.set((vm, class));
    }
}

#[no_mangle]
pub extern "system" fn Java_app_selfchat_Phone_linkOpened(mut env: JNIEnv, _class: JClass, url: JString) {
    let Ok(url) = env.get_string(&url).map(String::from) else { return };
    let _ = std::panic::catch_unwind(|| crate::links::opened_on_phone(url));
}

#[no_mangle]
pub extern "system" fn Java_app_selfchat_Phone_hangUp(_env: JNIEnv, _class: JClass) {
    let _ = std::panic::catch_unwind(crate::wake::hang_up);
}

/// A picture of the shared screen; an empty one says it ended.
#[no_mangle]
pub extern "system" fn Java_app_selfchat_Phone_frame(env: JNIEnv, _class: JClass, session: jni::sys::jint, jpeg: JByteArray) {
    let Ok(bytes) = env.convert_byte_array(&jpeg) else { return };
    let session = session as u32;
    let channel = captures(|c| if bytes.is_empty() { c.remove(&session) } else { c.get(&session).cloned() });
    if let Some(channel) = channel {
        let _ = channel.send(InvokeResponseBody::Raw(bytes));
    }
}
