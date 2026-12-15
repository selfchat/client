//! Which running programs are games, and what they're called, from where
//! the program is on the disk. Window titles are never read.
//!
//! A program is a game when Windows itself has marked it as one (the list
//! the Xbox Game Bar keeps), when it's in a game store's folder, when it's
//! built with a common game engine, or when it's one of a few well-known
//! games that live elsewhere. Its name comes from the store's own records
//! where it has them, then from the program itself, then from its folder.

use std::collections::HashSet;
use std::path::Path;

/// Words in a program's file name that mean it isn't the game itself.
const HELPERS: [&str; 12] =
    ["launcher", "crashreport", "crashpad", "crashhandler", "unins", "updater", "anticheat", "easyanticheat", "beservice", "setup", "redist", "webhelper"];

/// Programs found among games that aren't games, by file name.
const NOT_GAMES: [&str; 22] = [
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "explorer.exe", "steam.exe", "obs64.exe", "obs32.exe", "streamlabs obs.exe",
    "vlc.exe", "spotify.exe", "code.exe", "selfchat-app.exe", "wallpaper32.exe", "wallpaper64.exe", "ui32.exe", "blender.exe", "soundpad.exe",
    "losslessscaling.exe", "vtube studio.exe", "epicgameslauncher.exe",
];

/// Folders in a game store that hold tools, not games.
const NOT_GAME_FOLDERS: [&str; 8] =
    ["wallpaper_engine", "steamvr", "steamworks shared", "obs studio", "3dmark", "launcher", "riot client", "directxredist"];

/// Where game stores keep their games: the next folder is the game's.
const STORES: [&str; 8] = [
    "/steamapps/common/", "/xboxgames/", "/epic games/", "/gog galaxy/games/", "/gog games/", "/riot games/", "/ubisoft game launcher/games/", "/ea games/",
];

/// Games that don't say who they are: the start of the file's name, and the game.
const KNOWN: [(&str, &str); 12] = [
    ("fivem", "FiveM"), ("redm", "RedM"), ("robloxplayer", "Roblox"), ("minecraft.windows", "Minecraft"), ("valorant", "VALORANT"),
    ("fortniteclient", "Fortnite"), ("league of legends", "League of Legends"), ("gta5", "Grand Theft Auto V"), ("cs2.exe", "Counter-Strike 2"),
    ("overwatch", "Overwatch"), ("wow.exe", "World of Warcraft"), ("osu!", "osu!"),
];

/// Folders inside a game that don't name it.
const PLAIN_FOLDERS: [&str; 22] = [
    "bin", "bin64", "binaries", "win32", "win64", "x64", "x86", "x64_retail", "retail", "client", "client_pc", "pc", "root", "game", "games", "latest",
    "package", "release", "content", "engine", "system", "install",
];

/// A path as it's compared: lower case, with `/`.
pub fn normal(path: &str) -> String {
    path.to_lowercase().replace('\\', "/")
}

fn file_name(lower: &str) -> &str {
    lower.rsplit('/').next().unwrap_or_default()
}

/// The game's own folder in a store (its spelling kept), and what's before it.
fn store_folder(path: &str) -> Option<(String, String)> {
    let slashed = path.replace('\\', "/");
    // Only ASCII is lowered here, so positions match the original.
    let lower = slashed.to_ascii_lowercase();
    let (at, store) = STORES.iter().find_map(|s| lower.find(s).map(|at| (at, s)))?;
    let rest = &slashed[at + store.len()..];
    let (folder, _) = rest.split_once('/')?;
    Some((slashed[..at + store.len()].to_string(), folder.to_string()))
}

fn minecraft(lower: &str) -> bool {
    file_name(lower) == "javaw.exe" && (lower.contains("minecraft") || lower.contains("/java-runtime-"))
}

fn known(lower: &str) -> Option<&'static str> {
    if minecraft(lower) {
        return Some("Minecraft");
    }
    let file = file_name(lower);
    KNOWN.iter().find(|(start, _)| file.starts_with(start)).map(|(_, name)| *name)
}

/// Whether the program at `path` is a game. `marked` are the ones Windows
/// marked, as [`normal`] paths.
pub fn is_game(path: &str, marked: &HashSet<String>) -> bool {
    let lower = normal(path);
    // Never look on a network path.
    if lower.starts_with("//") || !lower.ends_with(".exe") {
        return false;
    }
    let file = file_name(&lower);
    if HELPERS.iter().any(|w| file.contains(w)) || NOT_GAMES.contains(&file) {
        return false;
    }
    let store = store_folder(path).map(|(_, folder)| folder.to_lowercase());
    if store.as_deref().is_some_and(|f| NOT_GAME_FOLDERS.contains(&f)) {
        return false;
    }
    if store.is_some() || marked.contains(&lower) || known(&lower).is_some() || file.ends_with("-win64-shipping.exe") {
        return true;
    }
    Path::new(path).parent().is_some_and(|dir| dir.join("UnityPlayer.dll").is_file() || dir.join("gameinfo.txt").is_file())
}

/// Whether someone could add the program at `path` as a game: not selfchat
/// or Windows itself, and not on a network path.
pub fn can_be_added(path: &str) -> bool {
    let lower = normal(path);
    !lower.starts_with("//") && lower.ends_with(".exe") && !lower.contains(":/windows/") && !matches!(file_name(&lower), "selfchat-app.exe" | "explorer.exe")
}

/// What a Steam game is called, from the store's record of it.
fn steam_name(path: &str) -> Option<String> {
    let (common, folder) = store_folder(path)?;
    let apps = common.to_ascii_lowercase().ends_with("/steamapps/common/").then(|| common[..common.len() - "common/".len()].to_string())?;
    for entry in std::fs::read_dir(apps).ok()?.flatten() {
        let file = entry.file_name().to_string_lossy().to_lowercase();
        if !file.starts_with("appmanifest_") || !file.ends_with(".acf") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
        if manifest_value(&text, "installdir").is_some_and(|d| d.eq_ignore_ascii_case(&folder)) {
            return manifest_value(&text, "name");
        }
    }
    None
}

/// `"key"   "value"` in a Steam record.
fn manifest_value(text: &str, key: &str) -> Option<String> {
    let quoted = format!("\"{key}\"");
    text.lines().find_map(|line| {
        let rest = line.trim().strip_prefix(&quoted)?.trim();
        Some(rest.strip_prefix('"')?.strip_suffix('"')?.to_string())
    })
}

/// Names engines give every game made with them.
fn says_nothing(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.is_empty() || lower.contains("bootstrappackagedgame") || lower.contains("shipping") || lower.contains("unity") || lower.ends_with(".exe")
        || matches!(lower.as_str(), "game" | "client" | "application")
}

/// What to call the game at `path`. `described` is the name the program
/// gives itself, if any.
pub fn name(path: &str, described: Option<String>) -> Option<String> {
    let lower = normal(path);
    let found = known(&lower)
        .map(str::to_string)
        .or_else(|| steam_name(path))
        .or_else(|| described.filter(|d| !says_nothing(d.trim())))
        .or_else(|| store_folder(path).map(|(_, folder)| folder))
        .or_else(|| {
            let folders: Vec<String> = Path::new(path).parent()?.iter().skip(2).map(|f| f.to_string_lossy().to_string()).collect();
            folders.into_iter().rev().find(|f| !PLAIN_FOLDERS.contains(&f.to_lowercase().as_str()))
        })
        .or_else(|| Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()))?;
    let found = found.replace(['™', '®'], "").trim().to_string();
    // The longest name a voice channel shows.
    (!found.is_empty() && found.len() <= 96).then_some(found)
}

/// The programs Windows has marked as games on this computer.
pub fn marked_by_windows() -> HashSet<String> {
    let Ok(all) = windows_registry::CURRENT_USER.open("System\\GameConfigStore\\Children") else { return HashSet::new() };
    let Ok(keys) = all.keys() else { return HashSet::new() };
    keys.filter_map(|k| all.open(k).ok()?.get_string("MatchedExeFullPath").ok()).filter(|p| !p.is_empty()).map(|p| normal(&p)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(path: &str) -> bool {
        is_game(path, &HashSet::new())
    }

    #[test]
    fn finds_games_by_where_they_are() {
        for path in [
            "C:/Library/SteamApps/Common/Chess/Chess.exe",
            "C:\\XboxGames\\Chess\\Content\\Chess.exe",
            "C:/Program Files/Epic Games/Chess/Chess.exe",
            "C:/Games/Chess-Win64-Shipping.exe",
            "C:/Users/alice/AppData/Local/FiveM/FiveM.app/data/cache/subprocess/FiveM_b3095_GTAProcess.exe",
            "C:/Users/alice/AppData/Roaming/.minecraft/runtime/bin/javaw.exe",
        ] {
            assert!(game(path), "{path}");
        }
    }

    #[test]
    fn leaves_other_programs_alone() {
        for path in [
            "C:/Library/steamapps/common/Chess/CrashReporter.exe",
            "C:/Library/steamapps/common/wallpaper_engine/wallpaper64.exe",
            "C:/Program Files (x86)/Epic Games/Launcher/Portal/Binaries/Win64/EpicGamesLauncher.exe",
            "C:/Riot Games/Riot Client/RiotClientServices.exe",
            "C:/Program Files/Java/bin/javaw.exe",
            "C:/Tools/Notes.exe",
            "//remote/steamapps/common/Chess/Chess.exe",
        ] {
            assert!(!game(path), "{path}");
        }
    }

    #[test]
    fn trusts_what_windows_marked_except_browsers() {
        let marked = HashSet::from([normal("D:\\Games\\Chess\\Chess.exe"), normal("C:\\Apps\\chrome.exe")]);
        assert!(is_game("D:\\Games\\Chess\\chess.exe", &marked));
        assert!(!is_game("C:\\Apps\\chrome.exe", &marked));
    }

    #[test]
    fn only_programs_of_yours_can_be_added() {
        assert!(can_be_added("C:/Tools/Cards.exe"));
        for path in ["C:/Windows/System32/notepad.exe", "C:/Apps/selfchat/selfchat-app.exe", "//remote/Cards.exe", "C:/Tools/Cards.txt"] {
            assert!(!can_be_added(path), "{path}");
        }
    }

    #[test]
    fn names_a_game_the_way_people_know_it() {
        let dir = std::env::temp_dir().join(format!("selfchat-games-{}", std::process::id()));
        let apps = dir.join("steamapps");
        std::fs::create_dir_all(apps.join("common/ChessFolder")).unwrap();
        std::fs::write(apps.join("appmanifest_1.acf"), "\"AppState\"\n{\n\t\"name\"\t\t\"Chess™ Masters\"\n\t\"installdir\"\t\t\"ChessFolder\"\n}\n").unwrap();
        let exe = apps.join("common/ChessFolder/Chess-Win64-Shipping.exe");
        assert_eq!(name(&exe.to_string_lossy(), Some("BootstrapPackagedGame".into())).as_deref(), Some("Chess Masters"));
        std::fs::remove_dir_all(&dir).unwrap();

        assert_eq!(name("D:/Games/Chess/bin/x64/c.exe", Some("Grand Chess".into())).as_deref(), Some("Grand Chess"));
        assert_eq!(name("D:/Games/Chess/bin/x64/c.exe", None).as_deref(), Some("Chess"));
        assert_eq!(name("C:/XboxGames/Card Night/Content/gamelaunch.exe", None).as_deref(), Some("Card Night"));
    }
}
