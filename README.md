# selfchat app

The selfchat desktop app for Windows, macOS and Linux (iOS and Android come
later): private messages between friends, end-to-end encrypted, with no
account, no phone number and no server in the middle. The protocol lives in
[selfchat/proto](https://github.com/selfchat/proto), the mailbox server and
the push relay in [selfchat/mailbox-server](https://github.com/selfchat/mailbox-server), the
community server in [selfchat/community-server](https://github.com/selfchat/community-server)
and the GIF relay in [selfchat/gif-relay](https://github.com/selfchat/gif-relay).
Downloads and automatic updates come from
[selfchat/client-releases](https://github.com/selfchat/client-releases);
selfchat-server and its Docker image from
[selfchat/mailbox-server-releases](https://github.com/selfchat/mailbox-server-releases).

## Status

Phases 1 (Encrypted DMs) and 2 (Offline delivery, sync and backup) are built. Next is phase 3, everyday messaging (search, deleting messages, unread and older history, notifications), then phase 4, calls. The foundations:

| Area | How |
| --- | --- |
| Identity from 24 recovery words, a key per device certified by it | `selfchat-proto` from selfchat/proto |
| Friend links and QR codes, safety codes | signed by the identity key, with a relay hint for a fast first connection |
| Finding each other | Mainline DHT (relay addresses only, no IPs) and mDNS on the local network; iroh's own lookup servers are off |
| Connecting | iroh over QUIC: direct first, iroh's public relays when a direct path fails |
| Encryption | MLS (OpenMLS), one group per chat, every device a member; the MLS signature key is the device key |
| 1:1 and group chats | create groups, add and remove people, rename; both people adding each other at once converges on one group |
| Delivery | an outbox per device, sent in order, with backoff; friends' apps are told when you come online, so waiting messages arrive at once |
| Statuses | Waiting, Delivered and Read |
| Your identity on the DHT | a signed record listing your devices, so friends find all of them |
| Storage | SQLCipher, key in the OS key store; MLS state is stored there too |
| Updates | built in: checks the signed feed in selfchat/client-releases and installs with one click |

Messages show on the other screen in a fraction of a second once two devices
have talked: connections stay open with QUIC keep-alives, and the UI is
pushed every change instead of polling.

Not yet: calls (phase 4), communities (phase 5) and phones (phase 6).

## Layout

```
src/                 React UI (Vite, TanStack Router and Query, Zustand, Tailwind)
  app/core/          bindings.ts (generated), the Tauri client, a browser preview, updates
src-tauri/           Tauri 2 shell: typed commands, events to the UI, networking, updater
crates/selfchat-core App engine: keys, SQLCipher store, MLS (mls.rs), chats (messaging.rs), iroh (net.rs)
packages/ui/         selfchat design system: tokens, components
scripts/release.mjs  Ships a version
plugins/ios|android  Phone add-ons (phase 6)
web/, site/, e2e/    Web client (phase 5), Next.js site (public release), end-to-end tests
```

## Develop

Needs Rust (stable), Node 26, pnpm 10, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). The
protocol (selfchat/proto) and the mailbox engine (selfchat/mailbox-server) come
from private repositories, fetched with your git login.

```sh
pnpm install
pnpm dev            # desktop app with hot reload
pnpm dev:browser    # UI only, in a browser, backed by an in-memory preview
pnpm test           # Rust tests, including devices messaging over iroh on localhost
pnpm typecheck
pnpm bindings       # regenerate src/app/core/bindings.ts from the Rust commands
```

Two copies on one computer, to message yourself:

```sh
pnpm tauri build --debug --no-bundle
SELFCHAT_PROFILE=alice   target/debug/selfchat-app &
SELFCHAT_PROFILE=bob target/debug/selfchat-app &
```

Over the real internet (Mainline DHT and public relays):

```sh
cargo test -p selfchat-core --test real_network -- --ignored --nocapture
```

**All systems:** install `cmake`: calls use Opus, which is built from
source.

**Linux:** install `libssl-dev` (SQLCipher uses the system OpenSSL) and
`libasound2-dev` (the microphone and speakers, for calls). macOS needs
nothing else: it uses Apple's CommonCrypto.

**Windows:** SQLCipher builds OpenSSL from source, which needs a Windows Perl.
Install Strawberry Perl (`winget install StrawberryPerl.StrawberryPerl`) and
build from PowerShell or cmd, or from Git Bash with
`OPENSSL_SRC_PERL=C:/Strawberry/perl/bin/perl.exe`.

Dev builds keep their own account (`device-dev` in the OS key store, data in
`<app data>/dev`), so they never touch a real one.

**Links to the guides.** Settings pages and some dialogs link to the guides
in selfchat/website. Set `VITE_SELFCHAT_DOCS_URL` (like
`https://example.com/docs`) when building a release; without it the links
are hidden. `pnpm dev:browser` links to the website's own dev server at
`http://localhost:3000/docs`.

## Release

```sh
pnpm release 0.2.0
```

Sets the version, tags `v0.2.0`, pushes, and starts the build in
selfchat/client-releases. That workflow builds Windows, macOS (Apple silicon and
Intel) and Linux, signs the updates with the updater key, and publishes them
with `latest.json`. Installed apps offer the update within a few hours, or
straight away from Settings → About and updates.

The updater's private key and password are GitHub secrets in
selfchat/client-releases. Keep the copy in `~/.tauri/selfchat-updater.key` (and its
`.password`) somewhere safe: without them no update can be signed, and
installed apps would never update again.

## Licence

selfchat is free software under the [GNU Affero General Public License v3.0
or later](LICENSE). You may use, study, change and share it. If you share a
changed version, or run one for other people to use, you have to publish
your changes under the same licence.
