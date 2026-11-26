//! Push to talk while selfchat isn't in front: your talk key, registered
//! with the system for as long as a call in push to talk needs it. Holding
//! it reaches the call here, in order, without going through the window;
//! the window hears of it as a `talk-key` event (true held, false let go)
//! to play the clicks. Desktop only: phones and iPad have no keyboard
//! shortcuts outside the app, and keep the in-app key.

use serde::Deserialize;

/// A key as the window names it: `KeyboardEvent.code` and the modifiers.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TalkKey {
    pub code: String,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

#[cfg(desktop)]
mod desktop {
    use std::str::FromStr;
    use std::sync::Mutex;

    use tauri::plugin::TauriPlugin;
    use tauri::{AppHandle, Emitter, Manager, Runtime};
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
    use tokio::sync::mpsc;

    use super::TalkKey;
    use crate::NetState;

    /// The key registered now, whether it's held, and the queue that takes
    /// presses to the call in order.
    pub struct Registered {
        key: Mutex<Option<Shortcut>>,
        held: Mutex<bool>,
        queue: mpsc::UnboundedSender<bool>,
    }

    impl Registered {
        fn hold(&self, held: bool) {
            let mut now = self.held.lock().unwrap_or_else(|p| p.into_inner());
            // The system repeats a held key; only changes count.
            if *now != held {
                *now = held;
                let _ = self.queue.send(held);
            }
        }
    }

    pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, shortcut, event| {
                let Some(reg) = app.try_state::<Registered>() else { return };
                if reg.key.lock().unwrap_or_else(|p| p.into_inner()).as_ref() != Some(shortcut) {
                    return;
                }
                reg.hold(event.state() == ShortcutState::Pressed);
            })
            .build()
    }

    /// Starts the queue. Call once, in setup.
    pub fn manage(app: &AppHandle) {
        let (queue, mut presses) = mpsc::unbounded_channel::<bool>();
        app.manage(Registered { key: Mutex::new(None), held: Mutex::new(false), queue });
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(held) = presses.recv().await {
                if let Some(n) = app.state::<NetState>().0.lock().await.as_ref() {
                    n.set_talking(held);
                }
                let _ = app.emit("talk-key", held);
            }
        });
    }

    fn shortcut(key: &TalkKey) -> Result<Shortcut, String> {
        let code = Code::from_str(&key.code).map_err(|_| "That key can't be used while selfchat isn't in front. Pick another.".to_owned())?;
        let mut mods = Modifiers::empty();
        mods.set(Modifiers::CONTROL, key.ctrl);
        mods.set(Modifiers::ALT, key.alt);
        mods.set(Modifiers::SHIFT, key.shift);
        mods.set(Modifiers::SUPER, key.meta);
        Ok(Shortcut::new((!mods.is_empty()).then_some(mods), code))
    }

    /// Registers `key` as the talk key, or none. Letting go of one that's
    /// held stops talking.
    pub fn set(app: &AppHandle, key: Option<&TalkKey>) -> Result<(), String> {
        let reg = app.state::<Registered>();
        let next = key.map(shortcut).transpose()?;
        // Not held while the system registers: that may wait on the main
        // thread, where key presses look at it.
        let old = {
            let mut now = reg.key.lock().unwrap_or_else(|p| p.into_inner());
            if *now == next {
                return Ok(());
            }
            now.take()
        };
        let keys = app.global_shortcut();
        if let Some(old) = old {
            let _ = keys.unregister(old);
            reg.hold(false);
        }
        if let Some(new) = next {
            keys.register(new).map_err(|e| {
                tracing::info!(error = %e, "couldn't register the push to talk key");
                "Another app is using that key, or this computer doesn't let apps use keys while they're not in front.".to_owned()
            })?;
            *reg.key.lock().unwrap_or_else(|p| p.into_inner()) = Some(new);
        }
        Ok(())
    }
}

#[cfg(desktop)]
pub use desktop::{manage, plugin, set};

/// Phones and iPad: there's no talk key outside the app.
#[cfg(mobile)]
pub fn set(_app: &tauri::AppHandle, key: Option<&TalkKey>) -> Result<(), String> {
    match key {
        Some(_) => Err("This device can't use keys while selfchat isn't in front.".into()),
        None => Ok(()),
    }
}
