//! Where the sign-in page sends you back: a small server on this computer
//! that waits for one answer, then closes. Only an answer carrying the
//! `state` this sign-in made counts; anything else asking is turned away.

use std::future::pending;
use std::io::ErrorKind;
use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use zeroize::Zeroizing;

use super::signin::Account;
use crate::{Error, Result};

/// The most read of a request.
const MAX_HEAD: usize = 16 * 1024;
/// How long a connection has to say what it wants.
const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// The most connections listened to at once.
const MAX_CONNECTIONS: usize = 32;
/// Ports tried to find one free on both addresses of `localhost`.
const PORT_TRIES: usize = 8;

pub(super) struct Loopback {
    listeners: Vec<TcpListener>,
    port: u16,
}

/// What the sign-in page sent back.
pub(super) enum Redirect {
    Code(Zeroizing<String>),
    Refused { error: String, description: String },
}

/// The browser tab that came back, waiting to be told how it went.
pub(super) struct Tab(TcpStream);

fn cant_listen() -> Error {
    Error::Network("selfchat couldn't get ready for the sign-in. Try again.".into())
}

impl Loopback {
    /// Listens on this computer only. For `localhost` that's both its IPv4
    /// and IPv6 address on the same port, since a browser may try either.
    pub(super) async fn bind(account: Account) -> Result<Self> {
        for _ in 0..PORT_TRIES {
            let v4 = TcpListener::bind("127.0.0.1:0").await.map_err(|_| cant_listen())?;
            let port = v4.local_addr().map_err(|_| cant_listen())?.port();
            if account == Account::Google {
                return Ok(Self { listeners: vec![v4], port });
            }
            match TcpListener::bind(("::1", port)).await {
                Ok(v6) => return Ok(Self { listeners: vec![v4, v6], port }),
                // Something else has it there: another port.
                Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
                // No IPv6 here.
                Err(_) => return Ok(Self { listeners: vec![v4], port }),
            }
        }
        Err(cant_listen())
    }

    pub(super) fn port(&self) -> u16 {
        self.port
    }

    /// Waits for the browser to come back with `state`.
    pub(super) async fn wait(self, state: &str, timeout: Duration) -> Result<(Redirect, Tab)> {
        let (found, mut answer) = mpsc::channel(1);
        // Dropped with this future, so nothing is left listening.
        let mut serving = JoinSet::new();
        let late = tokio::time::sleep(timeout);
        tokio::pin!(late);
        loop {
            tokio::select! {
                Some(answer) = answer.recv() => return Ok(answer),
                socket = accept(&self.listeners) => match socket {
                    Ok(socket) if serving.len() < MAX_CONNECTIONS => {
                        serving.spawn(serve(socket, state.to_owned(), found.clone()));
                    }
                    Ok(_) => {}
                    Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                },
                Some(_) = serving.join_next() => {}
                _ = &mut late => return Err(Error::Network("Signing in took too long. Choose Sign in again.".into())),
            }
        }
    }
}

async fn accept(listeners: &[TcpListener]) -> std::io::Result<TcpStream> {
    let socket = match listeners {
        [one] => one.accept().await,
        [one, two, ..] => tokio::select! {
            c = one.accept() => c,
            c = two.accept() => c,
        },
        [] => pending().await,
    };
    socket.map(|(socket, _)| socket)
}

async fn read_head(socket: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 2048];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = socket.read(&mut chunk).await.ok()?;
        if n == 0 || head.len() + n > MAX_HEAD {
            return None;
        }
        head.extend_from_slice(&chunk[..n]);
    }
    String::from_utf8(head).ok()
}

/// The sign-in's answer in a request, if it is one.
fn parse(head: &str, state: &str) -> Option<Redirect> {
    let mut first = head.lines().next()?.split(' ');
    if first.next()? != "GET" {
        return None;
    }
    let query = first.next()?.strip_prefix("/?")?;
    let (mut code, mut error, mut description, mut theirs) = (None, None, String::new(), None);
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match name.as_ref() {
            "code" => code = Some(Zeroizing::new(value.into_owned())),
            "error" => error = Some(value.into_owned()),
            "error_description" => description = value.into_owned(),
            "state" => theirs = Some(value.into_owned()),
            _ => {}
        }
    }
    if theirs.as_deref() != Some(state) {
        return None;
    }
    match (error, code) {
        (Some(error), _) => Some(Redirect::Refused { error, description }),
        (None, Some(code)) if !code.is_empty() => Some(Redirect::Code(code)),
        _ => None,
    }
}

async fn serve(mut socket: TcpStream, state: String, found: mpsc::Sender<(Redirect, Tab)>) {
    let Ok(Some(head)) = tokio::time::timeout(READ_TIMEOUT, read_head(&mut socket)).await else { return };
    match parse(&head, &state) {
        Some(redirect) => {
            let _ = found.send((redirect, Tab(socket))).await;
        }
        None => respond(socket, "404 Not Found", "Nothing here", "Go back to selfchat.").await,
    }
}

async fn respond(mut socket: TcpStream, status: &str, title: &str, text: &str) {
    // Only our own words go in the page.
    let body = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>selfchat</title>\
         <style>:root{{color-scheme:light dark}}body{{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;\
         min-height:90vh;margin:0;padding:16px;text-align:center}}h1{{font-size:22px;margin:0 0 8px}}p{{margin:0}}</style>\
         <main><h1>{title}</h1><p>{text}</p></main></html>"
    );
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.write_all(body.as_bytes()).await;
    let _ = socket.shutdown().await;
}

impl Tab {
    pub(super) async fn show(self, signed_in: bool) {
        let (title, text) = if signed_in {
            ("You're signed in", "You can close this tab and go back to selfchat.")
        } else {
            ("Sign-in didn't finish", "Go back to selfchat to see why. You can close this tab.")
        };
        respond(self.0, "200 OK", title, text).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn get(port: u16, path: &str) -> (u16, String) {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n");
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        socket.read_to_string(&mut answer).await.unwrap();
        (answer.split(' ').nth(1).unwrap().parse().unwrap(), answer)
    }

    #[test]
    fn only_an_answer_with_this_sign_ins_state_counts() {
        let head = |query: &str| format!("GET /{query} HTTP/1.1\r\nHost: x\r\n\r\n");
        assert!(matches!(parse(&head("?code=a%2Fb&state=right"), "right"), Some(Redirect::Code(c)) if c.as_str() == "a/b"));
        assert!(matches!(
            parse(&head("?error=access_denied&error_description=No+thanks&state=right"), "right"),
            Some(Redirect::Refused { error, description }) if error == "access_denied" && description == "No thanks"
        ));
        for query in ["?code=a&state=wrong", "?code=a", "?state=right", "?code=&state=right", "", "favicon.ico?code=a&state=right"] {
            assert!(parse(&head(query), "right").is_none(), "{query}");
        }
        assert!(parse("POST /?code=a&state=right HTTP/1.1\r\n\r\n", "right").is_none());
    }

    #[tokio::test]
    async fn waits_for_the_right_answer_and_tells_the_tab() {
        let loopback = Loopback::bind(Account::Google).await.unwrap();
        let port = loopback.port();
        let waiting = tokio::spawn(async move {
            let (redirect, tab) = loopback.wait("right", Duration::from_secs(20)).await.unwrap();
            tab.show(true).await;
            redirect
        });
        // A connection that says nothing doesn't hold the others up.
        let _silent = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        assert_eq!(get(port, "/?code=stolen&state=guess").await.0, 404);
        assert_eq!(get(port, "/favicon.ico").await.0, 404);
        let (status, page) = get(port, "/?code=good&state=right").await;
        assert_eq!(status, 200);
        assert!(page.contains("close this tab") && !page.contains("good"), "{page}");
        assert!(matches!(waiting.await.unwrap(), Redirect::Code(c) if c.as_str() == "good"));
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err(), "one answer, then closed");
    }

    #[tokio::test]
    async fn localhost_answers_on_the_same_port_and_gives_up_in_the_end() {
        let loopback = Loopback::bind(Account::Microsoft).await.unwrap();
        let port = loopback.port();
        let both = loopback.listeners.len() == 2;
        let waiting = tokio::spawn(loopback_wait(loopback));
        if both {
            assert!(TcpStream::connect(("::1", port)).await.is_ok());
        }
        assert!(waiting.await.unwrap().to_string().contains("too long"));
    }

    async fn loopback_wait(loopback: Loopback) -> Error {
        match loopback.wait("right", Duration::from_millis(200)).await {
            Ok(_) => panic!("nobody came"),
            Err(e) => e,
        }
    }
}
