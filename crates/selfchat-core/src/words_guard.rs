//! Keeps your recovery words on your devices.
//!
//! People lose accounts by being talked into handing over their words. The
//! app never needs them anywhere but the sign-in screen, so before it sends
//! or saves something you typed, it checks for them. The check compares the
//! text with the words this device already keeps; nothing leaves it.

use selfchat_proto::identity::RecoveryWords;

use crate::{Core, Error, Result, Session};

/// This many of the 24 words, in order, count as giving them away.
const ENOUGH: usize = 20;

/// Whether `text` holds most of `words` in order, whatever is between them
/// (spaces, line breaks, numbers, other words) and whatever their case.
fn holds_words(text: &str, words: &[String]) -> bool {
    let found: Vec<usize> = text
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|t| !t.is_empty())
        .filter_map(|t| words.iter().position(|w| w.eq_ignore_ascii_case(t)))
        .collect();
    if found.len() < ENOUGH {
        return false;
    }
    // The longest run of words in the right order (some may repeat, so the
    // words are compared, not their places).
    let mut longest = vec![0usize; words.len() + 1];
    for &f in &found {
        let mut before = 0;
        for (i, w) in words.iter().enumerate() {
            let here = longest[i + 1];
            if *w == words[f] {
                longest[i + 1] = here.max(before + 1);
            } else {
                longest[i + 1] = here.max(longest[i]);
            }
            before = here;
        }
    }
    longest[words.len()] >= ENOUGH
}

impl Core {
    /// Whether `text` gives away your recovery words (or the ones you just
    /// replaced). False without an account.
    pub fn gives_away_words(&self, text: &str) -> bool {
        self.with(|s| Ok(Self::has_my_words(s, text))).unwrap_or(false)
    }

    pub(crate) fn has_my_words(s: &Session, text: &str) -> bool {
        std::iter::once(&s.words).chain(s.retired.as_ref()).any(|w: &RecoveryWords| holds_words(text, &w.words()))
    }

    /// Refuses text that gives away your recovery words, before it's saved
    /// or sent.
    pub(crate) fn keep_words_safe(&self, text: &str) -> Result<()> {
        if self.gives_away_words(text) {
            return Err(Error::RecoveryWordsInText);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;
    use crate::{CustomStatus, SendOptions};

    fn words() -> Vec<String> {
        RecoveryWords::generate().words()
    }

    #[test]
    fn your_words_are_caught_however_they_are_written() {
        let mine = words();
        let numbered = mine.iter().enumerate().map(|(i, w)| format!("{}. {}", i + 1, w.to_uppercase())).collect::<Vec<_>>().join("\n");
        for text in [mine.join(" "), mine.join("\n\n  "), mine.join(", "), numbered, format!("here you go: {} thanks", mine.join("  "))] {
            assert!(holds_words(&text, &mine), "{text}");
        }
        // 20 of 24 in order, with others among them.
        let most: Vec<&str> = mine.iter().enumerate().map(|(i, w)| if i % 6 == 5 { "banana" } else { w.as_str() }).collect();
        assert!(holds_words(&most.join(" "), &mine));
    }

    #[test]
    fn ordinary_text_and_other_words_are_not() {
        let mine = words();
        assert!(!holds_words("", &mine));
        assert!(!holds_words(&"see you at the usual place later, bring the good chairs ".repeat(50), &mine));
        assert!(!holds_words(&words().join(" "), &mine));
        // Half of them, or all of them the wrong way round.
        assert!(!holds_words(&mine[..12].join(" "), &mine));
        let mut unique = mine.clone();
        unique.sort();
        unique.dedup();
        if unique.len() == mine.len() {
            assert!(!holds_words(&mine.iter().rev().cloned().collect::<Vec<_>>().join(" "), &mine));
        }
    }

    #[test]
    fn nothing_with_your_words_is_sent_or_saved() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        assert!(!alice.gives_away_words(&words().join(" ")), "no account, no words");
        let mine = alice.create_account("Alice", "#c8f542").unwrap().words.join(" ");
        bob.create_account("Bob", "#42d6f5").unwrap();
        let chat = alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
        let refused = |r: Result<()>| assert!(matches!(r, Err(Error::RecoveryWordsInText)), "{r:?}");

        refused(alice.send_message(&chat.id, &mine).map(|_| ()));
        refused(alice.send_message_with(&chat.id, &format!("ok:\n{mine}"), SendOptions::default()).map(|_| ()));
        assert!(alice.messages(&chat.id, None, 10).unwrap().is_empty());
        let sent = alice.send_message(&chat.id, "hello").unwrap();
        refused(alice.edit_message(&sent.id, &mine, vec![]).map(|_| ()));
        assert_eq!(alice.messages(&chat.id, None, 10).unwrap()[0].body, "hello");
        refused(alice.set_about(&mine).map(|_| ()));
        refused(alice.update_profile(&mine, "#c8f542").map(|_| ()));
        refused(alice.set_custom_status(Some(CustomStatus { text: mine.clone(), emoji: None, until: None })).map(|_| ()));
        refused(alice.create_group_chat(&mine, &chat.members.iter().map(|m| m.identity_id.clone()).collect::<Vec<_>>()).map(|_| ()));
        assert_eq!(alice.chats().unwrap().len(), 1);

        // Someone else's words are theirs to look after: this can't know them.
        alice.send_message(&chat.id, &words().join(" ")).unwrap();
    }
}
