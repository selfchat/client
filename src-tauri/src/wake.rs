//! A closed phone app waking up when a message arrives (selfchat/client#27).
//!
//! The mailbox server asks the phone's push service to wake this app; on
//! Android a small background job (`WakeWorker.kt`) then calls
//! [`sync_once`] through JNI. That opens the app's engine without a screen,
//! collects what's new and hands back the notifications to show.
//!
//! One engine per process: the background job and the app's own start-up
//! both come through [`open_core`], so the database is never opened twice.

// Collecting mail without a screen is for Android; the rest builds everywhere.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use selfchat_core::net::NetConfig;
use selfchat_core::secrets::{KeyringSecrets, SecretStore};
use selfchat_core::wake::{wake_and_collect, WakeNotification, COLLECT_FOR};
use selfchat_core::{Core, Error};
use selfchat_proto::push::{PushPlatform, WakeTarget, DEFAULT_RELAY};

/// The engine open in this process, and where.
static CORE: Mutex<Option<(PathBuf, Arc<Core>)>> = Mutex::new(None);
/// The app's own screens have started in this process.
static UI_RUNNING: AtomicBool = AtomicBool::new(false);
/// The app's screens are showing (Android: the activity is started).
static UI_VISIBLE: AtomicBool = AtomicBool::new(false);
/// A push token that came before there was an account to give it to.
static PENDING: Mutex<Option<WakeTarget>> = Mutex::new(None);
/// Held while a woken app collects mail without a screen: the app's own
/// start-up waits for it, so two networks never run on one account.
pub static HEADLESS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Opens the engine at `dir`, or returns the one already open there.
pub fn open_core(dir: PathBuf, secrets: Box<dyn SecretStore>) -> Result<Arc<Core>, Error> {
    let mut open = CORE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((d, core)) = open.as_ref() {
        if *d == dir {
            return Ok(core.clone());
        }
    }
    let core = Arc::new(Core::open(&dir, secrets)?);
    *open = Some((dir, core.clone()));
    Ok(core)
}

/// Where this build keeps its data: the folder and the key store's name.
/// Dev builds keep their own account so they never touch a real one.
pub fn data_location(data_dir: &Path) -> (PathBuf, String) {
    let profile = crate::profile_suffix();
    let (user, folder) = if cfg!(debug_assertions) {
        (format!("device-dev{profile}"), format!("dev{profile}"))
    } else {
        (format!("device{profile}"), format!("data{profile}"))
    };
    (data_dir.join(folder), user)
}

/// The app's screens have started: from now on a wake-up just nudges the
/// network that's running, and the engine's events are the screens'.
pub fn ui_started(core: &Core, sink: impl Fn(selfchat_core::CoreEvent) + Send + Sync + 'static) {
    let _events = EVENTS.lock().unwrap_or_else(|p| p.into_inner());
    UI_RUNNING.store(true, Ordering::SeqCst);
    core.set_event_sink(sink);
    here();
}

/// Held while deciding who hears the engine's events. The background
/// connection and the screens start together when the app opens: without
/// this, the connection could take the events after the screens did, and
/// nothing on them would change until selfchat was opened again.
static EVENTS: Mutex<()> = Mutex::new(());

/// Hears the engine's events without the app's screens, unless they've
/// started.
fn set_background_sink(core: &Core, sink: impl Fn(selfchat_core::CoreEvent) + Send + Sync + 'static) {
    let _events = EVENTS.lock().unwrap_or_else(|p| p.into_inner());
    if !UI_RUNNING.load(Ordering::SeqCst) {
        core.set_event_sink(sink);
    }
}

/// How long after you leave the app on a phone you show as Away. Its
/// screens can't say: Android stops their timers once they're hidden.
const AWAY_AFTER_LEAVING: std::time::Duration = std::time::Duration::from_secs(60);
/// Counts the app appearing and going away, so an old wait does nothing.
static VISITS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// You're looking at the app: online again.
fn here() {
    if let Some(core) = current_core() {
        core.set_woken(false);
        core.set_idle(false);
    }
}

/// Away once you've been gone from the app for a minute, unless you're in
/// a call or turned Away off.
async fn away_after_leaving(visit: u32) {
    loop {
        tokio::time::sleep(AWAY_AFTER_LEAVING).await;
        if VISITS.load(Ordering::SeqCst) != visit {
            return;
        }
        if call_net().is_none_or(|n| n.current_call().is_none()) {
            break;
        }
    }
    let Some(core) = current_core() else { return };
    if core.state().is_ok_and(|s| s.settings.away_after_min > 0) {
        core.set_idle(true);
    }
}

/// The app's screens appeared or went away.
pub fn set_ui_visible(visible: bool) {
    UI_VISIBLE.store(visible, Ordering::SeqCst);
    let visit = VISITS.fetch_add(1, Ordering::SeqCst) + 1;
    if visible {
        here();
    } else {
        tauri::async_runtime::spawn(away_after_leaving(visit));
    }
    // The app's own screen shows a ringing call; the notification is for
    // when it isn't showing.
    ring_notice();
}

/// The network a call rings on: the app's, the background connection's,
/// or the one a call wake-up started.
static CALL_NET: Mutex<Option<std::sync::Weak<selfchat_core::net::Net>>> = Mutex::new(None);

/// Calls ring on `net` from now on.
pub fn set_call_net(net: &Arc<selfchat_core::net::Net>) {
    *CALL_NET.lock().unwrap_or_else(|p| p.into_inner()) = Some(Arc::downgrade(net));
}

fn call_net() -> Option<Arc<selfchat_core::net::Net>> {
    CALL_NET.lock().unwrap_or_else(|p| p.into_inner()).as_ref().and_then(|w| w.upgrade())
}

/// Shows a ringing call as a notification while the app's screens aren't
/// showing (the phone is closed, or the app is in the background), and
/// takes it away once the call stops ringing. Run whenever a call changes.
pub fn ring_notice() {
    let ringing = call_net()
        .and_then(|n| n.current_call())
        .filter(|c| !c.outgoing && c.state == selfchat_core::CallState::Ringing && !UI_VISIBLE.load(Ordering::SeqCst));
    #[cfg(target_os = "android")]
    match ringing {
        Some(c) => {
            let json = serde_json::json!({
                "callId": c.id,
                "chatId": c.chat_id,
                "name": c.friend_name,
                "group": c.group,
                "ringtone": ringtone(),
            });
            jni_entry::ring(&json.to_string());
        }
        None => jni_entry::stop_ring(),
    }
    #[cfg(not(target_os = "android"))]
    let _ = ringing;
}

/// How a call rings: "ring", selfchat's ringtone, or "quiet" on Do not disturb unless
/// calls may ring through it: the same rule as the app's own ringing.
fn ringtone() -> String {
    let Some(s) = current_core().and_then(|c| c.state().ok()).map(|s| s.settings) else { return "ring".into() };
    let now = selfchat_core::now_ms();
    let dnd = s.status == selfchat_core::UserStatus::DoNotDisturb && s.status_until.is_none_or(|t| t > now);
    if (dnd && !s.ring_on_dnd) || s.ring_volume == 0 {
        "quiet".into()
    } else {
        "ring".into()
    }
}

/// Declines the call ringing here (the notification's Decline).
/// Called from an Android thread: the decline is sent from the app's async
/// runtime, which telling the caller needs.
pub fn decline_ringing() {
    if let Some(n) = call_net() {
        tauri::async_runtime::block_on(async move { n.decline_call() });
    }
}

/// Ends the call that's on (the ongoing call notification's Hang up).
/// Called from an Android thread, like [`decline_ringing`].
#[cfg(target_os = "android")]
pub fn hang_up() {
    if let Some(n) = call_net() {
        tauri::async_runtime::block_on(async move { n.hang_up() });
    }
}

/// Tells the phone who you're in a call with, so the call goes on while
/// another app is in front. A call that's only ringing here isn't on yet.
#[cfg(target_os = "android")]
fn call_goes_on() {
    let on = call_net().and_then(|n| n.current_call()).filter(|c| c.outgoing || c.state != selfchat_core::CallState::Ringing);
    crate::phone::set_call(on.as_ref().map(|c| c.friend_name.as_str()));
}

/// An event from the engine while the app's screens own it. A new message
/// that comes while they aren't showing (the phone's app is in the
/// background, or swiped away with the background connection running) is
/// shown natively; while they are showing, the app shows its own chime.
/// The app's own system notifications are off on Android, so no message is
/// ever shown twice.
pub fn after_event(core: &Core, event: &selfchat_core::CoreEvent) {
    if matches!(event, selfchat_core::CoreEvent::Call) {
        ring_notice();
        #[cfg(target_os = "android")]
        call_goes_on();
        return;
    }
    if !matches!(event, selfchat_core::CoreEvent::Incoming { .. }) || UI_VISIBLE.load(Ordering::SeqCst) {
        return;
    }
    #[cfg(target_os = "android")]
    if let Ok(n) = core.notifications_for(vec![event.clone()]) {
        if !n.is_empty() {
            if let Ok(json) = serde_json::to_string(&n) {
                jni_entry::notify_native(&json);
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = core;
}

/// The engine open in this process, if any.
fn current_core() -> Option<Arc<Core>> {
    CORE.lock().unwrap_or_else(|p| p.into_inner()).as_ref().map(|(_, c)| c.clone())
}

/// A relay wake target for this phone's push token.
pub fn relay_target(platform: &str, token: &str) -> Result<WakeTarget, Error> {
    let platform = match platform {
        "fcm" => PushPlatform::Fcm,
        "apns" => PushPlatform::Apns,
        "apnsSandbox" => PushPlatform::ApnsSandbox,
        _ => return Err(Error::Protocol("That isn't a push service selfchat knows.".into())),
    };
    Ok(WakeTarget::Relay { relay: DEFAULT_RELAY.into(), platform, token: token.trim().to_owned() })
}

/// Gives the core a push token from Google or Apple, only when you chose
/// that (Settings: push via Google). selfchat's push relay is never used
/// otherwise.
pub fn set_relay_token(core: &Core, platform: &str, token: &str) -> Result<(), Error> {
    if !core.state()?.settings.push_via_google {
        return Err(Error::Protocol("Turn on push through Google first.".into()));
    }
    set_target(core, Some(relay_target(platform, token)?))
}

/// Gives the core this phone's wake target. Before there's an account it's
/// kept for [`apply_pending`].
pub fn set_target(core: &Core, target: Option<WakeTarget>) -> Result<(), Error> {
    match core.set_wake_target(target.clone()) {
        Err(Error::NoAccount) => {
            *PENDING.lock().unwrap_or_else(|p| p.into_inner()) = target;
            Ok(())
        }
        other => other,
    }
}

/// Gives the core the push token that arrived before the account did.
pub fn apply_pending(core: &Core) {
    let pending = PENDING.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some(target) = pending {
        if let Err(e) = core.set_wake_target(Some(target)) {
            tracing::warn!(error = %e, "couldn't set where to wake this device");
        }
    }
}

/// A wake-up: the notifications to show for mail that just arrived. When
/// the app's screens are running the network is just nudged to collect now,
/// and the app shows its own notifications (so: none here).
pub fn sync_once(data_dir: &Path) -> Vec<WakeNotification> {
    if UI_RUNNING.load(Ordering::SeqCst) || service_running() {
        if let Some(core) = current_core() {
            core.nudge();
        }
        return vec![];
    }
    #[cfg(target_os = "android")]
    selfchat_core::secrets::set_android_dir(data_dir.join("secrets"));
    let (dir, user) = data_location(data_dir);
    let core = match open_core(dir, Box::new(KeyringSecrets::new("selfchat", user))) {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(error = %e, "couldn't open selfchat to collect mail");
            return vec![];
        }
    };
    apply_pending(&core);
    tauri::async_runtime::block_on(async move {
        let _headless = HEADLESS.lock().await;
        // The screens opened while this waited (or the background connection
        // started): they collect mail themselves.
        if UI_RUNNING.load(Ordering::SeqCst) || service_running() {
            core.nudge();
            return vec![];
        }
        // Collecting mail isn't you being here.
        core.set_woken(true);
        match wake_and_collect(core, NetConfig::default(), COLLECT_FOR).await {
            Ok(n) => n,
            Err(e) => {
                tracing::warn!(error = %e, "couldn't collect mail after a wake-up");
                vec![]
            }
        }
    })
}

/// A push token from the phone's push service, before or without the app's
/// screens: kept, and given to the account's mailboxes on the next wake-up.
pub fn push_token(data_dir: &Path, token: &str) {
    with_core(data_dir, |core| set_relay_token(core, "fcm", token));
}

/// A UnifiedPush endpoint from this phone's distributor (None: it's gone).
pub fn unified_push(data_dir: &Path, endpoint: Option<&str>) {
    let target = endpoint.filter(|e| !e.is_empty()).map(|e| WakeTarget::UnifiedPush { endpoint: e.to_owned() });
    with_core(data_dir, |core| set_target(core, target));
}

/// Stops waking this phone through anything (no push service is in use).
pub fn clear_wake(data_dir: &Path) {
    with_core(data_dir, |core| set_target(core, None));
}

/// Runs `f` on the engine of this process, opening it if the app's screens
/// haven't.
fn with_core(data_dir: &Path, f: impl FnOnce(&Core) -> Result<(), Error>) {
    let core = match current_core() {
        Some(c) => c,
        None => {
            #[cfg(target_os = "android")]
            selfchat_core::secrets::set_android_dir(data_dir.join("secrets"));
            let (dir, user) = data_location(data_dir);
            match open_core(dir, Box::new(KeyringSecrets::new("selfchat", user))) {
                Ok(c) => c,
                Err(e) => return tracing::warn!(error = %e, "couldn't open selfchat"),
            }
        }
    };
    if let Err(e) = f(&core) {
        tracing::warn!(error = %e, "couldn't set where to wake this device");
    }
}

/// What the Android side needs to decide what to run, as JSON.
pub fn status(data_dir: &Path) -> String {
    let mut out = serde_json::json!({ "account": false, "background": false, "google": false });
    with_core(data_dir, |core| {
        if core.has_account() {
            let s = core.state()?.settings;
            out = serde_json::json!({ "account": true, "background": s.background_connection, "google": s.push_via_google });
        }
        Ok(())
    });
    out.to_string()
}

/// The network kept running by the Android background connection, until
/// the app's screens take it over (see `ensure_network`).
static SERVICE_NET: Mutex<Option<Arc<selfchat_core::net::Net>>> = Mutex::new(None);

/// The background connection's network, for the app's screens to take over.
pub fn take_service_net() -> Option<Arc<selfchat_core::net::Net>> {
    SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()).take()
}

fn service_running() -> bool {
    SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()).is_some()
}

/// Stops the background connection's quiet listening, when that's what it
/// runs instead of the network.
static SERVICE_LISTEN: Mutex<Option<tokio::sync::watch::Sender<bool>>> = Mutex::new(None);

/// Failed attempts to listen in a row before the background connection
/// runs the whole network instead, as it does without a mailbox server.
const LISTEN_FAILURES_BEFORE_NETWORK: u32 = 3;

fn listening() -> bool {
    SERVICE_LISTEN.lock().unwrap_or_else(|p| p.into_inner()).is_some()
}

/// Stops listening (the app's screens are taking over, or the background
/// connection is stopping).
pub fn stop_listening() {
    if let Some(stop) = SERVICE_LISTEN.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let _ = stop.send(true);
    }
}

type Notify = Arc<dyn Fn(Vec<WakeNotification>) + Send + Sync>;

/// The background connection with a mailbox server that can wake this
/// phone: one quiet connection to it, collecting each time it says so.
/// Mail from before (the phone was off) is collected first.
fn start_listening(core: Arc<Core>, notify: Notify) {
    set_call_sink(&core);
    let (stop_tx, mut stop) = tokio::sync::watch::channel(false);
    *SERVICE_LISTEN.lock().unwrap_or_else(|p| p.into_inner()) = Some(stop_tx);
    tauri::async_runtime::spawn(async move {
        use selfchat_core::net::listen::{listen_until_woken, retry_after, Woken};
        collect_now(&core, &notify).await;
        let cfg = NetConfig::default();
        let mut failures = 0;
        loop {
            let woken = tokio::select! {
                w = listen_until_woken(&core, &cfg) => w,
                _ = stop.changed() => return,
            };
            match woken {
                Ok(Woken::Call) => {
                    failures = 0;
                    run_woken(&core, &notify, true).await;
                    if UI_RUNNING.load(Ordering::SeqCst) {
                        return;
                    }
                }
                Ok(Woken::Mail) => {
                    failures = 0;
                    collect_now(&core, &notify).await;
                }
                Err(e) if failures + 1 >= LISTEN_FAILURES_BEFORE_NETWORK => {
                    tracing::info!(error = %e, "can't listen to your mailbox server; keeping the whole network up instead");
                    run_network(core, notify, &mut stop).await;
                    return;
                }
                Err(e) => {
                    failures += 1;
                    tracing::debug!(error = %e, "couldn't listen to your mailbox server; trying again");
                    tokio::select! {
                        _ = tokio::time::sleep(retry_after(failures)) => {}
                        _ = stop.changed() => return,
                    }
                }
            }
        }
    });
}

/// How long a call wake-up waits for the call to reach this device (the
/// caller rings again every few seconds), and the longest it keeps the
/// network for one call that's ringing.
const CALL_ARRIVES_WITHIN: std::time::Duration = std::time::Duration::from_secs(20);
const CALL_RINGS_AT_MOST: std::time::Duration = std::time::Duration::from_secs(120);

/// A wake-up: runs the whole network for a moment. For mail, it collects
/// and shows what's new; for a call, it waits for the call to reach this
/// device. Either way a call that rings meanwhile keeps the network up, with
/// a ringing notification, so it can be answered. Opening the app takes the
/// network over (with the call); otherwise it stops once nothing rings.
async fn run_woken(core: &Arc<Core>, notify: &Notify, call: bool) {
    let net = {
        let _headless = HEADLESS.lock().await;
        if UI_RUNNING.load(Ordering::SeqCst) || service_running() {
            return;
        }
        set_notify_sink(core, notify.clone());
        core.set_woken(true);
        match selfchat_core::net::Net::start(core.clone(), NetConfig::default()).await {
            Ok(net) => net,
            Err(e) => {
                tracing::warn!(error = %e, "couldn't start the network for a call");
                set_call_sink(core);
                return;
            }
        }
    };
    set_call_net(&net);
    *SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()) = Some(net.clone());
    let started = std::time::Instant::now();
    // A moment after collecting for friends' live devices to hand over what
    // they hold; for a call, long enough for the caller's next ring.
    let wait = if call {
        CALL_ARRIVES_WITHIN
    } else {
        let _ = tokio::time::timeout(COLLECT_FOR, net.collect_once()).await;
        started.elapsed() + std::time::Duration::from_secs(2)
    };
    let mut rang = false;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        // The app opened and has the network (and the call) now.
        if !SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|n| Arc::ptr_eq(n, &net)) {
            return;
        }
        let call = net.current_call();
        rang |= call.is_some();
        let waited = started.elapsed();
        if (call.is_none() && (rang || waited >= wait)) || waited >= CALL_RINGS_AT_MOST {
            break;
        }
    }
    let ours = SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()).take_if(|n| Arc::ptr_eq(n, &net)).is_some();
    if ours {
        net.shutdown().await;
        set_call_sink(core);
        ring_notice();
    }
}

/// A call wake-up from a push service: rings here until the call stops.
pub fn ring_once(data_dir: &Path, notify: impl Fn(Vec<WakeNotification>) + Send + Sync + 'static) {
    if UI_RUNNING.load(Ordering::SeqCst) || service_running() || listening() {
        // Something already has the network; the call reaches it.
        return;
    }
    #[cfg(target_os = "android")]
    selfchat_core::secrets::set_android_dir(data_dir.join("secrets"));
    let (dir, user) = data_location(data_dir);
    let Ok(core) = open_core(dir, Box::new(KeyringSecrets::new("selfchat", user))) else { return };
    if !core.has_account() {
        return;
    }
    let notify: Notify = Arc::new(notify);
    tauri::async_runtime::block_on(run_woken(&core, &notify, true));
}

/// Between call wake-ups the engine only needs to say when a call changes.
fn set_call_sink(core: &Arc<Core>) {
    set_background_sink(core, |event| {
        if matches!(event, selfchat_core::CoreEvent::Call) {
            ring_notice();
        }
    });
}

/// Collects what's waiting, the way a push wake-up does, and shows it.
async fn collect_now(core: &Arc<Core>, notify: &Notify) {
    run_woken(core, notify, false).await;
}

/// The whole network, for when listening isn't possible.
async fn run_network(core: Arc<Core>, notify: Notify, stop: &mut tokio::sync::watch::Receiver<bool>) {
    let _headless = HEADLESS.lock().await;
    if UI_RUNNING.load(Ordering::SeqCst) || *stop.borrow() {
        return;
    }
    set_notify_sink(&core, notify);
    match selfchat_core::net::Net::start(core, NetConfig::default()).await {
        Ok(net) => {
            set_call_net(&net);
            *SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()) = Some(net);
        }
        Err(e) => tracing::warn!(error = %e, "couldn't start the background connection"),
    }
    *SERVICE_LISTEN.lock().unwrap_or_else(|p| p.into_inner()) = None;
}

/// Shows a notification for each new message the engine gets.
fn set_notify_sink(core: &Arc<Core>, notify: Notify) {
    let sink_core = Arc::downgrade(core);
    set_background_sink(core, move |event| {
        let Some(core) = sink_core.upgrade() else { return };
        if matches!(event, selfchat_core::CoreEvent::Call) {
            ring_notice();
        } else if matches!(event, selfchat_core::CoreEvent::Incoming { .. }) {
            if let Ok(n) = core.notifications_for(vec![event]) {
                if !n.is_empty() {
                    notify(n);
                }
            }
        } else if matches!(event, selfchat_core::CoreEvent::SignedOut) {
            // The next sign-in needs its own connection, even if the phone
            // received the removal while the screens were closed.
            if let Some(net) = take_service_net() {
                tauri::async_runtime::spawn(async move { net.shutdown().await });
            }
            stop_listening();
            sync_connection();
        }
    });
}

/// The background connection: starts the engine without a screen and keeps
/// it running, telling `notify` about each message to show. False when
/// there's no account (or nothing to start). When the app's screens have
/// the engine already, it's theirs and nothing starts.
pub fn start_connection(data_dir: &Path, notify: impl Fn(Vec<WakeNotification>) + Send + Sync + 'static) -> bool {
    if UI_RUNNING.load(Ordering::SeqCst) || service_running() || listening() {
        return true;
    }
    #[cfg(target_os = "android")]
    selfchat_core::secrets::set_android_dir(data_dir.join("secrets"));
    let (dir, user) = data_location(data_dir);
    let Ok(core) = open_core(dir, Box::new(KeyringSecrets::new("selfchat", user))) else { return false };
    if !core.has_account() {
        return false;
    }
    apply_pending(&core);
    let notify: Notify = Arc::new(notify);
    // A mailbox server that can wake this phone: just listen to it.
    if core.listen_servers().is_ok_and(|s| !s.is_empty()) {
        start_listening(core, notify);
        return true;
    }
    set_notify_sink(&core, notify);
    tauri::async_runtime::block_on(async move {
        let _headless = HEADLESS.lock().await;
        if UI_RUNNING.load(Ordering::SeqCst) {
            return true;
        }
        // Reachable all the time, but you're not at the app: Away.
        core.set_woken(false);
        core.set_idle(true);
        match selfchat_core::net::Net::start(core, NetConfig::default()).await {
            Ok(net) => {
                set_call_net(&net);
                *SERVICE_NET.lock().unwrap_or_else(|p| p.into_inner()) = Some(net);
                true
            }
            Err(e) => {
                tracing::warn!(error = %e, "couldn't start the background connection");
                false
            }
        }
    })
}

/// Stops the background connection (unless the app's screens took it over).
pub fn stop_connection() {
    stop_listening();
    if let Some(net) = take_service_net() {
        tauri::async_runtime::block_on(net.shutdown());
    }
}

/// Entries Kotlin calls: `WakeWorker.syncOnce` and `WakeWorker.pushToken`.
#[cfg(target_os = "android")]
mod jni_entry {
    use std::path::PathBuf;

    use jni::objects::{JClass, JString};
    use jni::sys::jstring;
    use jni::JNIEnv;

    /// The JVM and `ConnectionService`, found on a Java thread (native
    /// threads can't find app classes) for later calls from any thread.
    static KOTLIN: std::sync::OnceLock<(jni::JavaVM, jni::objects::GlobalRef)> = std::sync::OnceLock::new();

    fn remember(env: &mut JNIEnv) {
        if KOTLIN.get().is_some() {
            return;
        }
        let (Ok(vm), Ok(class)) = (env.get_java_vm(), env.find_class("app/selfchat/ConnectionService")) else {
            let _ = env.exception_clear();
            return;
        };
        if let Ok(global) = env.new_global_ref(class) {
            let _ = KOTLIN.set((vm, global));
        }
    }

    /// The app's screens appeared (true) or went away (false).
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_uiVisible(mut env: JNIEnv, _class: JClass, visible: jni::sys::jboolean) {
        remember(&mut env);
        super::set_ui_visible(visible != 0);
    }

    pub(super) fn notify_native(json: &str) {
        call_kotlin("notify", "(Ljava/lang/String;)V", json);
    }

    fn text(env: &mut JNIEnv, s: &JString) -> Option<String> {
        env.get_string(s).ok().map(Into::into)
    }

    /// Collects mail and returns the notifications to show, as JSON
    /// (`[{"chatId","title","body","missedCall"}]`).
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_syncOnce(mut env: JNIEnv, _class: JClass, data_dir: JString) -> jstring {
        let json = text(&mut env, &data_dir)
            .and_then(|dir| std::panic::catch_unwind(|| super::sync_once(&PathBuf::from(dir))).ok())
            .and_then(|n| serde_json::to_string(&n).ok())
            .unwrap_or_else(|| "[]".into());
        env.new_string(json).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
    }

    /// Hands over a UnifiedPush endpoint (empty: there is none now).
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_unifiedPush(mut env: JNIEnv, _class: JClass, data_dir: JString, endpoint: JString) {
        let (Some(dir), Some(endpoint)) = (text(&mut env, &data_dir), text(&mut env, &endpoint)) else { return };
        let _ = std::panic::catch_unwind(|| super::unified_push(&PathBuf::from(dir), Some(&endpoint)));
    }

    /// No push service is in use: nothing wakes this phone.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_clearWake(mut env: JNIEnv, _class: JClass, data_dir: JString) {
        let Some(dir) = text(&mut env, &data_dir) else { return };
        let _ = std::panic::catch_unwind(|| super::clear_wake(&PathBuf::from(dir)));
    }

    /// `{"account","background","google"}` as JSON.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_status(mut env: JNIEnv, _class: JClass, data_dir: JString) -> jstring {
        let json = text(&mut env, &data_dir)
            .and_then(|dir| std::panic::catch_unwind(|| super::status(&PathBuf::from(dir))).ok())
            .unwrap_or_else(|| "{}".into());
        env.new_string(json).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
    }

    /// Starts the background connection (called by the foreground service).
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_startConnection(mut env: JNIEnv, _class: JClass, data_dir: JString) -> jni::sys::jboolean {
        let Some(dir) = text(&mut env, &data_dir) else { return 0 };
        remember(&mut env);
        let ok = std::panic::catch_unwind(|| {
            super::start_connection(&PathBuf::from(dir), |n| {
                if let Ok(json) = serde_json::to_string(&n) {
                    call_kotlin("notify", "(Ljava/lang/String;)V", &json);
                }
            })
        })
        .unwrap_or(false);
        ok as jni::sys::jboolean
    }

    /// Stops the background connection.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_stopConnection(_env: JNIEnv, _class: JClass) {
        let _ = std::panic::catch_unwind(super::stop_connection);
    }

    /// Calls a static method of `ConnectionService` that takes a string
    /// (or none, for a signature starting `()`), from any thread: the class
    /// comes from the app's own class loader, which native threads can't search.
    fn call_kotlin(method: &str, sig: &str, arg: &str) {
        let _ = std::panic::catch_unwind(|| {
            let Some((vm, global)) = KOTLIN.get() else { return };
            let Ok(mut env) = vm.attach_current_thread() else { return };
            let result: jni::errors::Result<()> = (|| {
                // SAFETY: the global reference lives as long as the process.
                // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- JNI needs it; see SAFETY above.
                let class = JClass::from(unsafe { jni::objects::JObject::from_raw(global.as_obj().as_raw()) });
                if sig.starts_with("()") {
                    env.call_static_method(&class, method, sig, &[])?;
                } else {
                    let arg = env.new_string(arg)?;
                    env.call_static_method(&class, method, sig, &[(&arg).into()])?;
                }
                Ok(())
            })();
            if result.is_err() {
                let _ = env.exception_clear();
            }
        });
    }

    /// Shows the ringing call (`{"callId","chatId","name","group"}`).
    pub fn ring(json: &str) {
        call_kotlin("ring", "(Ljava/lang/String;)V", json);
    }

    /// No call rings here any more.
    pub fn stop_ring() {
        call_kotlin("stopRing", "()V", "");
    }

    /// The ringing notification's Decline.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_declineCall(mut env: JNIEnv, _class: JClass) {
        remember(&mut env);
        let _ = std::panic::catch_unwind(super::decline_ringing);
    }

    /// A call wake-up from a push service: rings until the call stops.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_ringOnce(mut env: JNIEnv, _class: JClass, data_dir: JString) {
        let Some(dir) = text(&mut env, &data_dir) else { return };
        remember(&mut env);
        let _ = std::panic::catch_unwind(|| {
            super::ring_once(&PathBuf::from(dir), |n| {
                if let Ok(json) = serde_json::to_string(&n) {
                    call_kotlin("notify", "(Ljava/lang/String;)V", &json);
                }
            })
        });
    }

    /// Tells the Android side to start or stop the background connection
    /// (an account now exists, or a setting changed).
    pub fn sync_connection() {
        call_kotlin("syncFromRust", "()V", "");
    }

    /// Hands over the phone's push token.
    #[no_mangle]
    pub extern "system" fn Java_app_selfchat_WakeWorker_pushToken(mut env: JNIEnv, _class: JClass, data_dir: JString, token: JString) {
        let (Some(dir), Some(token)) = (text(&mut env, &data_dir), text(&mut env, &token)) else { return };
        let _ = std::panic::catch_unwind(|| super::push_token(&PathBuf::from(dir), &token));
    }
}

/// Tells the Android side to start or stop the background connection after
/// an account is made or a setting changes. Nothing elsewhere.
pub fn sync_connection() {
    #[cfg(target_os = "android")]
    jni_entry::sync_connection();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_push_token_makes_a_relay_target() {
        let t = relay_target("fcm", " abc:DEF ").unwrap();
        assert_eq!(t, WakeTarget::Relay { relay: DEFAULT_RELAY.into(), platform: PushPlatform::Fcm, token: "abc:DEF".into() });
        assert!(t.is_valid());
        assert!(relay_target("carrier-pigeon", "x").is_err());
    }

    /// Opening the app starts the background connection too, and either may
    /// be first to hear the engine: the screens keep it.
    #[test]
    fn the_screens_keep_the_engines_events() {
        use std::sync::atomic::AtomicUsize;
        let dir = tempfile::tempdir().unwrap();
        let core = Core::open(dir.path(), Box::new(selfchat_core::secrets::MemorySecrets::default())).unwrap();
        let (background, screens) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let count = |n: &Arc<AtomicUsize>| {
            let n = n.clone();
            move |_| {
                n.fetch_add(1, Ordering::SeqCst);
            }
        };
        set_background_sink(&core, count(&background));
        ui_started(&core, count(&screens));
        set_background_sink(&core, count(&background));
        core.create_account("Alice", "#c8f542").unwrap();
        core.set_idle(true);
        UI_RUNNING.store(false, Ordering::SeqCst);
        assert_eq!(background.load(Ordering::SeqCst), 0);
        assert!(screens.load(Ordering::SeqCst) > 0);
    }
}
