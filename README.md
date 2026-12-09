# selfchat

Private chats, calls and communities, with no account, no phone number and
nobody in the middle. Messages, files and calls are end-to-end encrypted,
go straight from your device to your friends', and live on your own
devices, not in someone's cloud.

This is the app, for Windows, macOS and Linux, with iPhone and Android on
the way. It's free and open source: read it, build it, change it, and help
make it better.

**[Download selfchat](https://github.com/selfchat/client/releases/latest)**

| Your computer | Download |
| --- | --- |
| Windows 10 or 11 | `selfchat_x.y.z_x64-setup.exe` |
| Mac with Apple silicon (M1 and later) | `selfchat_x.y.z_aarch64.dmg` |
| Mac with an Intel processor | `selfchat_x.y.z_x64.dmg` |
| Linux | `selfchat_x.y.z_amd64.AppImage`, or the `.deb` |

Once installed, selfchat updates itself. Every update is signed, and the app
checks the signature before installing it.

## First launch

These early builds aren't signed with an Apple or Microsoft certificate yet:

- **Windows:** if SmartScreen says it protected your PC, choose **More info**,
  then **Run anyway**.
- **Mac:** right-click the app, choose **Open**, then **Open** again. If macOS
  says the app is damaged, run `xattr -cr /Applications/selfchat.app` in
  Terminal once.

## What it does

- **Direct chats and groups:** replies, reactions, pins, edits and search;
  files up to 100 MB, GIFs and link previews; groups with owners and
  permissions.
- **Voice calls:** with a friend, or everyone in a group of up to 5
  people, straight between your devices.
- **Communities** (coming soon): channels, voice channels, roles and
  invites, on a community server anyone can run.
- **Friend requests you approve:** nobody can write to you out of the blue
  unless you let them.
- **All your devices:** add another computer with a short code, and your
  friends and chats come along.
- **A mailbox you choose:** a mailbox server holds new messages while
  you're offline, in sealed envelopes it can't read or trace.

## How it works

| Area | How |
| --- | --- |
| Your account | a key from 24 recovery words; each device gets its own key, signed by it. No sign-up server exists. |
| Encryption | MLS (OpenMLS), the IETF standard for encrypted group messaging: one group per chat, every device a member |
| Finding each other | signed records on the Mainline DHT (relay addresses only, no IP addresses) and mDNS on the local network |
| Connecting | iroh over QUIC: direct first, through a relay that can't read the packets when a direct path fails |
| Offline delivery | mailbox servers hold padded, sealed envelopes under anonymous inboxes |
| Storage | SQLCipher, with its key in the OS key store |
| Updates | signed; the app checks the signature before installing |

The guides, with more on each of these, are in
[selfchat/website](https://github.com/selfchat/website).

## Status

selfchat is in early releases. Encrypted chats, offline delivery, sync,
backups, everyday messaging and voice calls are done. Communities, video
calls and the phone apps are being built. The plan is the
[milestones](https://github.com/selfchat/client/milestones).

## Layout

```
src/                 React UI (Vite, TanStack Router and Query, Zustand, Tailwind)
  app/core/          bindings.ts (generated), the Tauri client, a browser preview, updates
src-tauri/           Tauri 2 shell: typed commands, events to the UI, networking, updater
crates/selfchat-core App engine: keys, SQLCipher store, MLS (mls.rs), chats (messaging.rs), iroh (net.rs)
packages/ui/         selfchat design system: tokens, components
scripts/release.mjs  Ships a version
src-tauri/gen/       The Android and iPhone/iPad projects
e2e/                 End-to-end tests
brand/               Logo, app icon and colours
```

## Develop

Needs Rust (stable), Node 26, pnpm 10, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). The
protocol (selfchat/proto) and the mailbox engine (selfchat/mailbox-server)
are fetched from their repositories by cargo.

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
SELFCHAT_PROFILE=alice target/debug/selfchat-app &
SELFCHAT_PROFILE=bob   target/debug/selfchat-app &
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

Merging a pull request into `main` releases it: the version goes up, `main`
is tagged, and [the build](.github/workflows/build.yml) makes Windows,
macOS (Apple silicon and Intel, side by side) and Linux, signs the updates
with the updater key, and publishes them here with `latest.json`. It then
copies the release to
[selfchat/client-releases](https://github.com/selfchat/client-releases),
where apps from before 0.18.1 look for updates.
Installed apps offer the update within a few hours, or straight away from
Settings → About and updates. Labels and release notes are explained in
[CONTRIBUTING.md](CONTRIBUTING.md#releases).

The updater's private key and password are GitHub secrets in
selfchat/client. Keep the copy in `~/.tauri/selfchat-updater.key` (and its
`.password`) somewhere safe: without them no update can be signed, and
installed apps would never update again.

## Contributing

Issues and pull requests are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md): how we pick up work, branch, write and
release. Found a security problem? Please don't open an issue: report it
privately from the [Security tab](https://github.com/selfchat/client/security).

## selfchat's repositories

| Repository | What's in it |
| --- | --- |
| [client](https://github.com/selfchat/client) | The app, for Windows, macOS and Linux (you are here) |
| [proto](https://github.com/selfchat/proto) | The protocol, shared by the app and every server |
| [mailbox-server](https://github.com/selfchat/mailbox-server) | The mailbox server, which holds your messages while you're offline, and the push relay |
| [community-server](https://github.com/selfchat/community-server) | The community server |
| [gif-relay](https://github.com/selfchat/gif-relay) | The GIF relay |
| [website](https://github.com/selfchat/website) | The landing page and guides |
| [client-releases](https://github.com/selfchat/client-releases), [mailbox-server-releases](https://github.com/selfchat/mailbox-server-releases), [community-server-releases](https://github.com/selfchat/community-server-releases) | Copies of the downloads, for apps and servers from before downloads moved to each repository's own releases page |

## Licence

selfchat is free software under the [GNU Affero General Public License v3.0
or later](LICENSE). You may use, study, change and share it. If you share a
changed version, or run one for other people to use, you have to publish
your changes under the same licence.
