//! The game you're playing, and the ones your friends are.
//!
//! The app finds the running game and says so with [`Core::set_game`].
//! Friends get it with your status, and community servers as
//! `SetGame` (see `net/community.rs`). It's kept in memory only. Whoever
//! sees you offline (Invisible, or "Show when I'm online: nobody") never
//! sees a game either.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use crate::{now_ms, Core, CoreEvent, GameActivity, Presence};

#[derive(Default)]
struct Mine {
    game: Option<GameActivity>,
    hide_from_friends: bool,
    /// Communities that don't see it.
    hidden_in: Vec<String>,
}

/// By device: its game, and when that stops counting.
type Devices = HashMap<String, (GameActivity, i64)>;

#[derive(Default)]
pub(crate) struct Games {
    mine: Mutex<Mine>,
    /// What friends are playing, by person and then by device (only the
    /// device with the game says so), and when each stops counting.
    friends: Mutex<HashMap<String, Devices>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl Games {
    /// What a friend is playing. The one started last, if it's several.
    pub(crate) fn of(&self, identity: &str, now: i64) -> Option<GameActivity> {
        lock(&self.friends)
            .get(identity)?
            .values()
            .filter(|(_, until)| *until > now)
            .max_by_key(|(g, _)| g.started)
            .map(|(g, _)| g.clone())
    }

    /// A friend's device said what it's playing. True if that changed.
    pub(crate) fn heard(&self, identity: &str, device: &str, game: Option<GameActivity>, until: i64) -> bool {
        let now = now_ms();
        let before = self.of(identity, now);
        {
            let mut friends = lock(&self.friends);
            let devices = friends.entry(identity.to_owned()).or_default();
            devices.retain(|_, (_, until)| *until > now);
            match game.filter(GameActivity::valid) {
                Some(g) => devices.insert(device.to_owned(), (g, until)),
                None => devices.remove(device),
            };
            if devices.is_empty() {
                friends.remove(identity);
            }
        }
        self.of(identity, now) != before
    }

    /// A friend moved to a new key: their game goes with them.
    pub(crate) fn moved(&self, old: &str, new: &str) {
        let mut friends = lock(&self.friends);
        if let Some(v) = friends.remove(old) {
            friends.insert(new.to_owned(), v);
        }
    }
}

impl Core {
    /// The game you're playing, or that you stopped, and who doesn't see it.
    pub fn set_game(&self, game: Option<GameActivity>, hide_from_friends: bool, hidden_in: Vec<String>) {
        *lock(&self.games.mine) = Mine { game: game.filter(GameActivity::valid), hide_from_friends, hidden_in };
        self.emit(CoreEvent::Network);
        self.wake();
    }

    /// Your game as friends see it.
    pub(crate) fn game_for_friends(&self) -> Option<GameActivity> {
        let game = {
            let mine = lock(&self.games.mine);
            mine.game.clone().filter(|_| !mine.hide_from_friends)
        }?;
        (self.my_presence() != Presence::Offline).then_some(game)
    }

    /// Your game as the members of a community, on `server`, see it.
    pub(crate) fn game_for_community(&self, server: &str, community: &str) -> Option<GameActivity> {
        let game = {
            let mine = lock(&self.games.mine);
            mine.game.clone().filter(|_| !mine.hidden_in.iter().any(|c| c == community))
        }?;
        (self.community_status(server) != selfchat_proto::dm::ShownStatus::OFFLINE).then_some(game)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(title: &str, started: u64) -> GameActivity {
        GameActivity { title: title.into(), details: String::new(), join: String::new(), started }
    }

    #[test]
    fn a_friends_game_comes_from_the_device_that_has_it() {
        let g = Games::default();
        let later = now_ms() + 60_000;
        assert!(g.heard("bob", "pc", Some(game("Chess", 1)), later));
        // Their phone has no game, and says nothing about the computer's.
        assert!(!g.heard("bob", "phone", None, later));
        assert_eq!(g.of("bob", now_ms()).unwrap().title, "Chess");
        // Saying it again changes nothing.
        assert!(!g.heard("bob", "pc", Some(game("Chess", 1)), later));
        g.moved("bob", "bob2");
        assert!(g.of("bob", now_ms()).is_none());
        assert!(g.of("bob2", later).is_none(), "it stops counting");
        assert!(g.heard("bob2", "pc", None, later));
        assert!(g.of("bob2", now_ms()).is_none());
    }

    #[test]
    fn something_that_isnt_a_game_is_ignored() {
        let g = Games::default();
        assert!(!g.heard("bob", "pc", Some(game(" ", 1)), now_ms() + 60_000));
    }
}
