//! Your status, on every device of yours, and how friends' devices make one
//! status each.
//!
//! The status you choose follows you to your other devices. Each device
//! then sends friends and communities its own (Away when you've left it),
//! and whoever shows it puts a person's devices together with the
//! protocol's one rule, [`ShownStatus::of`].

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use selfchat_proto::dm::{PresenceState, ShownStatus};

use crate::own::OwnNote;
use crate::{now_ms, Core, CoreEvent, GameActivity, OnlineTo, Presence, Result, Session, Settings, UserStatus};

/// Whether this device is a phone or tablet.
pub(crate) const PHONE_HERE: bool = cfg!(any(target_os = "android", target_os = "ios"));

/// Meta key: when you last chose a status (ms), to sync it.
const STATUS_AT: &str = "status_changed_at";

/// What each device of a person says, and until when that counts.
type Devices = HashMap<String, (ShownStatus, i64)>;

/// What people's devices say, by person.
#[derive(Default)]
pub(crate) struct Statuses(Mutex<HashMap<String, Devices>>);

impl Statuses {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Devices>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// How someone shows, if any device of theirs was heard from lately.
    pub(crate) fn of(&self, identity: &str, now: i64) -> Option<ShownStatus> {
        let people = self.lock();
        let mut live = people.get(identity)?.values().filter(|(_, until)| *until > now).map(|(s, _)| *s).peekable();
        live.peek()?;
        Some(ShownStatus::of(live))
    }

    /// A device said its status. True if how its person shows changed.
    fn heard(&self, identity: &str, device: &str, status: ShownStatus, until: i64) -> bool {
        let now = now_ms();
        let before = self.of(identity, now);
        {
            let mut people = self.lock();
            let devices = people.entry(identity.to_owned()).or_default();
            devices.retain(|_, (_, until)| *until > now);
            devices.insert(device.to_owned(), (status, until));
        }
        self.of(identity, now) != before
    }

    /// A friend moved to a new key: their status goes with them.
    pub(crate) fn moved(&self, old: &str, new: &str) {
        let mut people = self.lock();
        if let Some(v) = people.remove(old) {
            people.insert(new.to_owned(), v);
        }
    }
}

pub(crate) fn presence_of(state: PresenceState) -> Presence {
    match state {
        PresenceState::Online => Presence::Online,
        PresenceState::Away => Presence::Away,
        PresenceState::Busy => Presence::Busy,
        PresenceState::Offline => Presence::Offline,
    }
}

impl Core {
    /// Records a person's status on one device for `ttl_secs`, and the game
    /// that device is playing. `mine`: it's another device of yours.
    pub(crate) fn set_presence(&self, mine: bool, identity: &str, device: &str, status: ShownStatus, game: Option<GameActivity>, ttl_secs: u32) {
        self.checked.lock().unwrap_or_else(|p| p.into_inner()).insert(identity.to_owned());
        let until = now_ms() + i64::from(ttl_secs.min(3600)) * 1000;
        let game = self.games.heard(identity, device, game, until);
        let changed = self.statuses.heard(identity, device, status, until);
        if changed || game {
            self.emit(CoreEvent::Chats);
            // How you show may be different now.
            if mine {
                self.emit(CoreEvent::Profile);
            }
        }
    }

    /// This device's status, as friends should see it.
    pub fn my_status(&self) -> ShownStatus {
        let settings = self.with(|s| s.store.settings()).unwrap_or_default();
        self.status_from(&settings)
    }

    fn status_from(&self, settings: &Settings) -> ShownStatus {
        // "Show when I'm online: nobody": you show as offline, and Away
        // doesn't apply. Woken for a moment to collect mail isn't you
        // being here either.
        if settings.privacy.online_to == OnlineTo::Nobody || self.woken.load(Ordering::Relaxed) {
            return ShownStatus::OFFLINE;
        }
        let status = match settings.status_until {
            Some(until) if until <= now_ms() => UserStatus::Online,
            _ => settings.status,
        };
        let idle = *self.idle.lock().unwrap_or_else(|p| p.into_inner());
        let state = match status {
            UserStatus::Online if idle => PresenceState::Away,
            UserStatus::Online => PresenceState::Online,
            UserStatus::Away => PresenceState::Away,
            UserStatus::DoNotDisturb => PresenceState::Busy,
            UserStatus::Invisible => return ShownStatus::OFFLINE,
        };
        ShownStatus { state, phone: self.phone.load(Ordering::Relaxed) }
    }

    /// Your status on this device, as friends should see it.
    pub fn my_presence(&self) -> Presence {
        presence_of(self.my_status().state)
    }

    /// Your status for a community server's communities, as your privacy
    /// settings allow. A server hears one status for all its communities, so
    /// hidden from one of them is hidden from all: never shown where you
    /// chose not to be.
    pub fn community_status(&self, server: &str) -> ShownStatus {
        let read = self.with(|s| Ok((s.store.settings()?, s.store.communities()?)));
        let Ok((settings, communities)) = read else { return ShownStatus::OFFLINE };
        let mut here = communities.iter().filter(|c| c.server == server).map(|c| c.id.as_str()).peekable();
        let shown = match here.peek() {
            Some(_) => here.all(|id| settings.privacy.online_in(id)),
            // Signing in to join the first one there: none has a choice yet.
            None => settings.privacy.online_in(""),
        };
        if shown {
            self.status_from(&settings)
        } else {
            ShownStatus::OFFLINE
        }
    }

    /// How you show with all your devices together.
    pub(crate) fn shown_status(&self, me: &str, settings: &Settings) -> ShownStatus {
        let mine = self.status_from(settings);
        ShownStatus::of([mine].into_iter().chain(self.statuses.of(me, now_ms())))
    }

    /// Sets your status, optionally until a time, on all your devices.
    pub fn set_status(&self, status: UserStatus, until: Option<i64>) -> Result<Settings> {
        let settings = self.with(|s| {
            let until = until.filter(|_| status != UserStatus::Online);
            let at = now_ms().max(Self::status_at(s)? + 1);
            let settings = Self::keep_status(s, status, until, at)?;
            self.tell_own(s, &OwnNote::Status { status, until, at })?;
            Ok(settings)
        })?;
        self.emit(CoreEvent::Network);
        self.emit(CoreEvent::Profile);
        self.wake();
        Ok(settings)
    }

    fn keep_status(s: &Session, status: UserStatus, until: Option<i64>, at: i64) -> Result<Settings> {
        let mut settings = s.store.settings()?;
        settings.status = status;
        settings.status_until = until;
        s.store.put_settings(&settings)?;
        s.store.set_meta(STATUS_AT, &at.to_string())?;
        Ok(settings)
    }

    fn status_at(s: &Session) -> Result<i64> {
        Ok(s.store.meta(STATUS_AT)?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
    }

    /// The status you chose on another of your devices, if it's newer.
    pub(crate) fn apply_status(&self, s: &Session, status: UserStatus, until: Option<i64>, at: i64) -> Result<()> {
        if at > Self::status_at(s)? {
            Self::keep_status(s, status, until, at)?;
            self.wake();
        }
        Ok(())
    }

    /// Tells a device of yours this one just met which status you chose.
    pub(crate) fn share_status_with(&self, s: &Session, device: &str) -> Result<()> {
        let at = Self::status_at(s)?;
        if at == 0 {
            return Ok(());
        }
        let settings = s.store.settings()?;
        self.tell_one(s, device, &OwnNote::Status { status: settings.status, until: settings.status_until, at })
    }

    /// You've left this device for a while (or are back at it).
    pub fn set_idle(&self, idle: bool) {
        let changed = {
            let mut i = self.idle.lock().unwrap_or_else(|p| p.into_inner());
            std::mem::replace(&mut *i, idle) != idle
        };
        if changed {
            self.emit(CoreEvent::Profile);
            self.wake();
        }
    }

    /// The phone woke selfchat for a moment without you opening it: this
    /// device shows as offline until you do.
    pub fn set_woken(&self, woken: bool) {
        if self.woken.swap(woken, Ordering::Relaxed) != woken {
            self.wake();
        }
    }

    /// Whether this device counts as a phone. Only tests change it.
    #[doc(hidden)]
    pub fn set_on_phone(&self, phone: bool) {
        self.phone.store(phone, Ordering::Relaxed);
        self.wake();
    }
}
