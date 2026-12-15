//! Wallpapers: what's behind a chat's messages, or behind your home screen.
//! They're yours alone: the people in a chat never hear of them. They reach
//! your other devices as own-device notes, and are in your backups.

use selfchat_proto::dm::Banner;

use crate::own::OwnNote;
use crate::{now_ms, Core, CoreEvent, Error, PlacedWallpaper, Result, Session, Wallpaper};

/// The home screen's place; every other place is a chat's id.
pub const HOME: &str = "home";
/// The most a picture is blurred, in pixels.
const MAX_BLUR: u8 = 24;

impl Wallpaper {
    /// A wallpaper this version can show. Backgrounds have the same forms
    /// and limits as a profile banner.
    fn usable(&self) -> bool {
        Banner::parse(&self.background).is_some() && self.dim <= 100 && self.blur <= MAX_BLUR
    }
}

impl Core {
    /// Every wallpaper you've set, by place.
    pub fn wallpapers(&self) -> Result<Vec<PlacedWallpaper>> {
        self.with(|s| {
            Ok(s.store
                .wallpapers()?
                .into_iter()
                .filter_map(|r| r.wallpaper.map(|wallpaper| PlacedWallpaper { place: r.place, wallpaper }))
                .collect())
        })
    }

    /// Sets the wallpaper of a chat or of [`HOME`], or goes back to the
    /// usual background (`None`), here and on your other devices.
    pub fn set_wallpaper(&self, place: &str, wallpaper: Option<Wallpaper>) -> Result<()> {
        if wallpaper.as_ref().is_some_and(|w| !w.usable()) {
            return Err(Error::Protocol("That wallpaper can't be used. Try a smaller picture.".into()));
        }
        self.with(|s| {
            if place != HOME && !s.store.chat_exists(place)? {
                return Err(Error::UnknownChat);
            }
            // Later than the last change, even if the clock went back.
            let at = now_ms().max(s.store.wallpaper_changed_at(place)? + 1);
            s.store.put_wallpaper(place, wallpaper.as_ref(), at)?;
            self.tell_own(s, &OwnNote::Wallpaper { place: place.to_owned(), wallpaper, at })
        })?;
        self.emit(CoreEvent::Profile);
        Ok(())
    }

    /// A wallpaper set on another of your devices, if it's newer.
    pub(crate) fn apply_wallpaper(&self, s: &Session, place: &str, wallpaper: Option<Wallpaper>, at: i64) -> Result<()> {
        let known = place == HOME || s.store.chat_exists(place)?;
        if !known || at <= s.store.wallpaper_changed_at(place)? || wallpaper.as_ref().is_some_and(|w| !w.usable()) {
            return Ok(());
        }
        s.store.put_wallpaper(place, wallpaper.as_ref(), at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;

    fn plain(background: &str) -> Wallpaper {
        Wallpaper { background: background.into(), dim: 20, blur: 0 }
    }

    #[test]
    fn a_wallpaper_is_checked_and_kept_until_removed() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        let chat = alice.add_friend(&bob.friend_link().unwrap().full).unwrap();

        let blue = plain("color:#42d6f5");
        alice.set_wallpaper(&chat.id, Some(blue.clone())).unwrap();
        alice.set_wallpaper(HOME, Some(plain("gradient:#c8f542,#42d6f5,135"))).unwrap();
        assert_eq!(alice.wallpapers().unwrap().len(), 2);
        assert!(alice.wallpapers().unwrap().contains(&PlacedWallpaper { place: chat.id.clone(), wallpaper: blue }));

        assert!(alice.set_wallpaper("nope", Some(plain("color:#42d6f5"))).is_err(), "no such chat");
        assert!(alice.set_wallpaper(HOME, Some(plain("https://example.com/a.png"))).is_err(), "never fetched from anywhere");
        assert!(alice.set_wallpaper(HOME, Some(Wallpaper { blur: 99, ..plain("color:#42d6f5") })).is_err());

        alice.set_wallpaper(HOME, None).unwrap();
        assert_eq!(alice.wallpapers().unwrap().len(), 1);
    }

    #[test]
    fn wallpapers_follow_you_to_your_other_devices_unless_older() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (phone, _) = core(dirs[0].path());
        let (laptop, _) = core(dirs[1].path());
        let acct = phone.create_account("Alice", "#c8f542").unwrap();
        laptop.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let send = |place: &str, wallpaper: Option<Wallpaper>, at: i64| {
            let note = OwnNote::Wallpaper { place: place.into(), wallpaper, at };
            let (cert, sealed) = phone.with(|s| Ok((s.cert.clone(), Core::seal_own(s, &note)?))).unwrap();
            laptop.with(|s| laptop.handle_own(s, &cert, &sealed)).unwrap();
        };
        let shown = || laptop.wallpapers().unwrap().into_iter().map(|w| w.wallpaper.background).collect::<Vec<_>>();
        send(HOME, Some(plain("color:#42d6f5")), 10);
        assert_eq!(shown(), ["color:#42d6f5"]);
        send(HOME, Some(plain("color:#000000")), 5);
        assert_eq!(shown(), ["color:#42d6f5"], "an older change is ignored");
        send("not-a-chat-here", Some(plain("color:#000000")), 20);
        assert_eq!(shown().len(), 1);
        send(HOME, None, 20);
        assert!(shown().is_empty());
        send(HOME, Some(plain("color:#42d6f5")), 15);
        assert!(shown().is_empty(), "taken away later than that");
    }

    #[test]
    fn wallpapers_come_back_with_a_backup() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (phone, _) = core(dirs[0].path());
        let (laptop, _) = core(dirs[1].path());
        let acct = phone.create_account("Alice", "#c8f542").unwrap();
        phone.set_wallpaper(HOME, Some(plain("color:#42d6f5"))).unwrap();
        laptop.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let backup = phone.with(|s| crate::backup::BackupData::collect(&s.store)).unwrap();
        let json = serde_json::to_string(&backup).unwrap();
        laptop.with(|s| serde_json::from_str::<crate::backup::BackupData>(&json).unwrap().apply(&s.store)).unwrap();
        assert_eq!(laptop.wallpapers().unwrap(), phone.wallpapers().unwrap());
    }
}
