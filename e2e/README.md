# End-to-end tests

Two- and three-device UI tests. Each device is a debug build of the app
started with its own profile (`SELFCHAT_PROFILE`), so it has its own data
folder and key-store entry under a `dev-…` name. That means an installed
copy is never touched. Each device also gets its own web view folder and
debugging port, and [Playwright](https://playwright.dev) drives each window
over that port.

They run on Windows, where the web view has a debugging port.

```sh
pnpm install
pnpm tauri build --debug --no-bundle   # builds target/debug/selfchat-app.exe
pnpm --filter @selfchat/e2e test
```

- `two-people.spec.ts`: messages both ways, a file, a reaction, deleting for
  everyone, and blocking.
- `groups.spec.ts`: a group of three, with the owner letting one member
  rename it.
- `text-size.spec.ts`: the largest text size keeps menus and panels inside
  the window.
- `real-network.spec.ts`: friend codes and linking a device over the real
  DHT. These are slow and need the internet, so they run nightly, and
  locally only with `SELFCHAT_E2E_REAL_NETWORK=1`.
- `calls.spec.ts`: a call between two friends, in the chat and in the
  corner, with a shared screen. Needs a microphone and speakers, so it runs
  only with `SELFCHAT_E2E_CALLS=1`.
- `community-voice.spec.ts`: a community voice channel on a real community
  server, with a running game found and shared, and the in-game overlay
  over that game. Leave the computer alone while it runs: the overlay only
  shows while the game is in front. Runs only with
  `SELFCHAT_COMMUNITY_SERVER=path/to/selfchat-community.exe` (built in
  selfchat/community-server).

CI runs them on every pull request (`.github/workflows/ci.yml`, job "UI
tests") and the real-network ones nightly. When a test fails, each device's
screenshot and log are attached to the report, which is uploaded as an
artifact.

Use another app build with `SELFCHAT_APP=path/to/selfchat-app.exe`.
