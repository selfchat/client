# selfchat-app

The selfchat app for Windows, macOS and Linux (iOS and Android after the POC):
private messages and calls that need no server, and community spaces on servers
people run themselves. The servers live in the companion repository,
`selfchat-server`.

## Status

Phase 1 (POC), milestone 1 is under way. What works today:

| Area | State |
| --- | --- |
| Identity from 24 recovery words, per-device keys certified by it | Done (`crates/selfchat-core/src/identity.rs`) |
| Recovery words: show, save as a file, print, confirm three words, reminder until saved | Done |
| Signed friend links and QR codes, safety codes | Done |
| Encrypted local database (SQLCipher, key in the OS key store) | Done |
| DM list, chat, outbox ("Waiting"), unread counts, inspector | Done |
| Encrypted backup file locked with the recovery words, restore from it | Done |
| Settings, connection check, Ctrl K launcher, Graphite and Paper themes | Done |
| iroh connections (Mainline DHT and mDNS lookup) | Next |
| MLS (OpenMLS) groups, so messages leave the outbox | Next |
| Personal node switch, linking devices, photos and videos, calls | Milestones 2 and 3 |

Screens that depend on unbuilt parts say so in plain words ("arrives in a later
update") rather than pretending to work.

## Layout

```
src/                 React UI (Vite, TanStack Router and Query, Zustand, Tailwind)
  app/core/          bindings.ts (generated), the Tauri client and a browser preview
  app/routes/        welcome, restore, direct, direct/$chatId, settings
src-tauri/           Tauri 2 shell: typed commands over selfchat-core
crates/selfchat-core App engine: keys, store, backups (MLS, sync, media, calls to come)
packages/ui/         selfchat design system: tokens, components
plugins/ios|android  Phone add-ons (phase 3)
web/                 Web client, spaces only (phase 2)
site/                Next.js marketing site and docs (phase 4)
e2e/                 End-to-end tests against the selfchat-server image
```

`selfchat-proto` and `selfchat-node` will be pinned from `selfchat-server` once
that repository exists. Until then the identity and friend-link formats live in
`selfchat-core`; their derivation labels (`selfchat/identity/v1` and so on) are
the contract and must not change when they move.

## Develop

Needs Rust (stable), Node 22+, pnpm 10, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm dev            # desktop app with hot reload
pnpm dev:browser    # UI only, in a browser, backed by an in-memory preview
pnpm test           # Rust tests
pnpm typecheck
pnpm bindings       # regenerate src/app/core/bindings.ts from the Rust commands
pnpm build          # signed release bundles
```

**Windows:** SQLCipher builds OpenSSL from source, which needs a Windows Perl.
Install Strawberry Perl (`winget install StrawberryPerl.StrawberryPerl`) and
build from PowerShell or cmd. Git Bash's own Perl lacks modules OpenSSL needs;
from Git Bash, set `OPENSSL_SRC_PERL=C:/Strawberry/perl/bin/perl.exe`.

Dev builds keep their own account (`device-dev` in the OS key store, data in
`<app data>/dev`), so they never touch a real one.

The browser preview (`pnpm dev:browser`) shows a "Browser preview" badge. It
stores data in localStorage, unencrypted, and is only for working on screens.
