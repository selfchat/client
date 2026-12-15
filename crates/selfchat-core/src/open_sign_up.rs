//! Joining a mailbox server with open sign-up: one anyone with its link may
//! join, such as selfchat's own. Its link carries the code [`OPEN_CODE`]
//! instead of one that works once, and the app answers it with a puzzle
//! (the one friend requests use) tied to your account and that server, so
//! joining costs a person a moment and a bot real computing time.
//!
//! The server's side is `open.rs` in selfchat/mailbox-server; the code and
//! the amount of work must match it.

use selfchat_proto::first_contact::{solve, ProofOfWork};

/// The code in an open server's link.
pub const OPEN_CODE: &str = "JOIN";
/// How much work joining takes (leading zero bits).
pub const WORK_BITS: u32 = 22;

/// The pairing code that answers [`OPEN_CODE`].
fn join_code(work: &ProofOfWork) -> String {
    format!("{OPEN_CODE}.{}.{}", work.at, work.nonce)
}

/// The code to pair with: the link's own, or for an open server the solved
/// puzzle. Solving takes a second or more of computing, so call it away
/// from the async threads.
pub(crate) fn code_for(code: &str, me: &str, server: &str) -> String {
    if code != OPEN_CODE {
        return code.to_owned();
    }
    join_code(&solve(me, server, crate::now_ms() / 1000, WORK_BITS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_that_works_once_is_sent_as_it_is() {
        assert_eq!(code_for("K7QM2XPA", "me", "server"), "K7QM2XPA");
    }

    #[test]
    fn the_answer_is_written_the_way_the_server_reads_it() {
        // selfchat/mailbox-server's `read_join_code` splits on these dots.
        assert_eq!(join_code(&ProofOfWork { at: 1_800_000_000, nonce: 42 }), "JOIN.1800000000.42");
    }
}
