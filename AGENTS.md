# Working on selfchat as an AI agent

Rules for AI coding agents in every selfchat repository: **selfchat/client** (the app), **selfchat/proto** (the protocol), **selfchat/mailbox-server** (the mailbox server and the push relay), **selfchat/community-server** (the community server) and **selfchat/gif-relay** (the GIF relay).
They add to [CONTRIBUTING.md](CONTRIBUTING.md), which applies to everyone; where
the two differ, this file wins for agents.

## Pull requests

- **One pull request per request.** When you're asked for several things at
  once, put them all on one branch and open one pull request, with one
  commit per change. Don't open a pull request per feature.
- Name the branch after the request as a whole, in lowercase with hyphens.
- **Label every pull request when you open it** (`gh pr create --label ...`):
  - one type: `enhancement` (new or changed behaviour), `bug` (a fix) or
    `documentation` (docs only);
  - every area it touches. selfchat/client: `area:core`, `area:ui`,
    `area:shell`, `area:ci`, `area:web`, `area:mobile`. selfchat/proto:
    `area:proto`, `area:ci`. selfchat/mailbox-server: `area:node`, `area:push`,
    `area:deploy`, `area:ci`. selfchat/community-server: `area:community`,
    `area:deploy`, `area:ci`. selfchat/gif-relay: `area:gifs`,
    `area:deploy`, `area:ci`;
  - selfchat/client only: `release:minor` or `release:major` when the change is
    bigger than a patch release, or `no-release` when users won't notice it.
  If a label you need doesn't exist, create it (`gh label create`) and say so
  in the pull request. Keep labels up to date as commits are added.
- Write each commit message for someone reading `git log` later: what
  changed and why.
- The pull request description lists every change, how it was tested, and
  what's left out. Close issues with `Closes #12`, one per line, only for
  issues the pull request finishes; use `Part of #12` for the rest.
- **Mark finished issues complete.** When an issue is 100% complete (every
  item under "Done when" is done and on `main`), close it on GitHub as
  completed with a comment saying what finished it: `gh issue close 12
  --reason completed --comment "Done in #34: ..."`. Do this whenever you
  find one, including issues a merged pull request didn't close on its
  own. If anything is still missing, don't close it: tick what's done and
  comment with what's left.
- **Blocked by, when it is.** When an issue can't start until another is
  done (an app issue that needs server work, or the other way round), mark
  it "blocked by" that issue with GitHub's issue dependencies.
- **Don't merge pull requests.** A person merges them by hand (in selfchat/client,
  merging also tags a version). Push your commits and report what you tested.
  In selfchat/client, full checks run after merging, before the version is tagged. In the other
  repositories, make sure CI passes and fix failures on the branch.
- Exception: a `selfchat-proto` change needs its own selfchat/proto pull
  request first, then a tag. The pull requests in the repositories that use
  it then pin that tag (see CONTRIBUTING.md). Never merge a path
  dependency.

## Releases (selfchat/client)

- Merging a pull request into `main` only tags a version. Nobody gets it
  until a release is published.
- **Publish a release only when someone asks for one:** `pnpm release`
  publishes the newest tag, with the notes of every tag since the last
  published release. Never run it after a merge on your own.
  `pnpm release --dry-run` shows what it would bring.
- Every pull request description needs a `## Release notes` section:
  short bullets for people who use the app, in plain words, no internal
  names. For example: "- You can set a profile picture in Settings".
- Label the pull request `release:minor` for a big step, or `no-release`
  for changes users won't notice (docs, CI): those get no version.

## UI design (selfchat/client)

**Read [`.claude/skills/ui-design/SKILL.md`](.claude/skills/ui-design/SKILL.md)
before building or changing any screen, dialog, menu or component.** It
has the colours and themes, type sizes, spacing, components, patterns and
how to check your work; the sections below are the rules it builds on.

## Animation (selfchat/client)

Use **Motion** (https://motion.dev, `import { motion, AnimatePresence } from
"motion/react"`) for every UI animation. Don't hand-write CSS transitions or
keyframes for things appearing, disappearing or moving; looping indicators
(spinners, typing dots) are the only exception, besides the photo viewer
(PhotoSwipe, `src/app/components/photo-viewer.ts`), whose zoom out of the
picture's place in the chat is its own.

- **Use the presets** in `@selfchat/ui` (`packages/ui/src/motion.ts`):
  `fade` (overlays), `popUp` / `popDown` (menus and popovers opening above
  or below their button), `pop` (dialogs, centred panels), `arrive` (a new
  item in a list), `reactionPop` (a reaction landing on a message), `speaking` (the ring around
  someone talking), `collapse` (bars that open in place), `slide` (the next step of a
  flow replacing the last), `spring.snappy`,
  `spring.smooth` and `spring.bouncy` (small things landing), `ease`. Add a preset there rather than one-off
  values.
- **Animate when it explains a change:** something opening or closing, a
  new message or reaction arriving, a highlight moving between tabs
  (`layoutId`). Don't animate things just sitting there, the first render
  of a list (messages already in a chat don't slide in), or every hover.
- **Wrap conditional UI in `<AnimatePresence>`** so it animates out too;
  give each child a stable `key`.
- **Keep it quick:** 100–250 ms, or a spring from the presets. Animate
  `opacity` and `transform` (`x`, `y`, `scale`), plus `height: "auto"` for
  collapsing bars; never layout properties like `width` or `top`.
- **Reduced motion is handled once:** the app root wraps everything in
  `<MotionConfig reducedMotion="user">`. Don't bypass it.
- Set `transformOrigin` to the side a menu opens from.

## UI components (selfchat/client)

Build UI from **shadcn/ui** components (https://ui.shadcn.com), with
selfchat's look on top. Don't hand-build a dropdown, dialog, menu,
popover, tooltip, tabs, switch, checkbox, slider or the like when shadcn
has one.

- **Where they live:** shadcn components are copied into
  `packages/ui/src/shadcn/` (one file each, as the shadcn CLI writes
  them) and exported from `@selfchat/ui`. The app imports them from
  `@selfchat/ui`, never from a path inside the package.
- **Our look, not shadcn's:** restyle the copied file with our tokens
  (`bg-surface`, `bg-pane`, `border-line`, `text-fg`, `text-muted`,
  `text-faint`, `bg-volt`, `text-volt-text`, `rounded-xl`, `shadow-pane`)
  instead of shadcn's (`bg-popover`, `text-muted-foreground`, …). Both
  themes (Graphite and Paper) must look right; check them both.
- **Motion, not CSS keyframes:** remove shadcn's `animate-in` /
  `animate-out` classes and animate with our presets (see Animation):
  `popDown`/`popUp` for menus and dropdowns, `pop` for dialogs, `fade` for
  overlays. Where a primitive unmounts without warning, animating it in
  is enough.
- **Icons are our own:** `@selfchat/ui/icons`, never `lucide-react`
  (which shadcn components import: change those imports to `./icons`).
  To draw a new icon, follow the ui-design skill › Icons and run
  `pnpm icons`.
- **Keep the accessibility shadcn gives you** (roles, keyboard, focus);
  don't replace a primitive's behaviour with your own.
- **Adding one:** `pnpm dlx shadcn@latest add <name>` in `packages/ui`,
  then restyle it as above. New npm packages wait a week before they can
  be installed (`minimumReleaseAge` in `pnpm-workspace.yaml`); don't turn
  that off to get around it.
- Our own components (`Avatar`, `Button`, `Pane`, chat pieces) stay in
  `packages/ui/src/`. If shadcn later has an equal, move to it.

## Voice and video (selfchat/client)

Calls, group calls and voice channels do the same things. A new voice or
video feature (a camera option, a stream control, a line in Call details)
is built for all three in the same change, and tested in both
`crates/selfchat-core/tests/calls.rs` and `community_server.rs`. Choices
like the codec follow one shared rule, never one per kind. Where a
community server is too old for something, show the button disabled with
the version it needs.

## Messages (selfchat/client)

Direct chats, groups and channels do the same things. A new message
feature (link previews, a kind of file, a formatting rule, a button on a
message) is built for all three in the same change, through one shared
rule (like `sendWithLinks` in `src/app/lib/link-preview.ts`), and tested in
`crates/selfchat-core/tests/community_server.rs` as well as in the core.
Where a community server is too old for something, leave it out quietly or
say which version it needs. Never leave channels for later.

## Sounds (selfchat/client)

Every sound of selfchat's is made in code with the Web Audio API in
`src/app/core/sounds.ts`: no audio files (only Android's copy of the
ringtone, rendered from the same notes), so they're tiny, never
licensed, and match each other. The one exception is a sound you pick
yourself for new messages (Settings › Sounds › Your own sound,
`src/app/lib/custom-sound.ts`); selfchat ships none.

- **A sound is layers of notes** (`tone`, `freq`, `at`, `length`, `gain`,
  `pan`) in `SOUNDS` (`src/app/lib/sound-notes.ts`), each on one of
  selfchat's instruments (`src/app/lib/sound-synth.ts`): `mallet`, `keys`,
  `glass`, `bubble`, `pad`, `glide`, `thud`, `tick`, `air`. One set for the
  whole app and one ringtone: no styles to pick.
- **Never overbearing.** Short (the last note starts within half a second,
  apart from ringing), soft (`level` about 0.3 at most, less for what you
  hear often; only ringing is louder), two or three notes, little `room`,
  and in A major.
- **Tell sounds apart by instrument and rhythm**, not only by their notes:
  messages are struck wood, calls are soft chords, coming and going has a
  breath of air, your own controls are quick steps up (on) or down
  (off), and trouble breaks up. A test
  checks that no two sounds of different things are alike.
- **After changing the ringtone,** run `node scripts/android-ringtone.mts`
  and commit the file. An Android channel's sound can't change, so give
  the channel a new name too (`Notifications.kt`).
- **Meaning by shape:** rising for something arriving or succeeding,
  falling for something ending or failing, a repeated pattern for
  something waiting on you (a call ringing). Two notes is plenty for most.
- **Loops** (ringing, ringback) repeat a pattern with a pause and must
  stop the moment the state changes; play them through a handle that
  stops them, never a timer that guesses.
- **`playSound` decides whether to play:** your sound settings, Do not
  disturb, muted chats, and "not twice within a moment". Add a setting
  per sound people would want to turn off, and a Preview button next to it
  (`playRaw`).
- Name sounds by what happened (`mention`, `callEnded`): add the name and
  its kind (messages or calls) to `SOUND_KINDS` in
  `src/app/lib/sound-rules.ts`, which makes `SoundName`, and its notes to
  `SOUNDS`. The play rules live in `sound-rules.ts` too, with tests
  (`pnpm test:ui`). List new sounds in the Sounds milestone's issues.

## Mac menu bar (selfchat/client)

On a Mac, the menu bar is part of the app: people look there for what it
can do and learn its shortcuts there. It's built in
`src/app/components/mac-menu.ts` (`useMacMenu`, mounted once in
`src/app/routes/_app.tsx`). Windows and Linux have no menu bar. **Keep it
up to date in the same change** whenever you:

- add, rename or remove an app-wide action (a dialog anyone can open, a
  place to go, a panel to show or hide): add or change its item, with the
  same words as its button;
- add or change a keyboard shortcut: add it to `SHORTCUT_GROUPS` and
  `defaultShortcuts` in `src/app/lib/shortcuts.ts` (people can change it in
  Settings › Keyboard shortcuts), make its item with `item(text, name)`,
  which takes the person's key as its accelerator, and check its default
  clashes with no other shortcut or Mac shortcut (a test checks the
  defaults);
- add a top-level place (like Direct messages or Communities): add it to
  View with the next `CmdOrCtrl+number`.

How items work:

- **Where they go:** the selfchat menu (About, Settings, Hide, Quit),
  File (things you create, add or join), Edit (text editing, Find, Jump
  to…), View (places, panels, text size, full screen), Window, Help
  (guides). Keep the order there; separators between groups.
- **Same action as the button:** an item calls the same store action or
  `navigate` the button does (`useUi`, routes); never a second copy of
  the logic. Something only a screen knows (like a chat's search) gets a
  request in `useUi` the screen listens for (see `findInChat`).
- **One place hears each key:** on a Mac the menu hears a shortcut it has
  an accelerator for, and `useAppShortcuts` leaves those keys alone. A key
  on its own (no ⌘, Control or Option) can't be an accelerator, since it
  would stop typing; the window hears it instead. Items only open, never
  toggle.
- **Labels follow the item's state** (`setText`, as "Show details" /
  "Hide details" does), sentence case, `…` when the item opens a dialog
  that asks for more.
- **Keep the system items** (Undo to Select all, Hide, Quit, Minimise,
  Close window): without the Edit ones, copy and paste stop working in
  the window.

## iroh

For anything touching iroh (endpoints, relays, address lookup, QUIC streams, ALPNs, gossip), read `.claude/skills/iroh/SKILL.md` first: the iroh docs, saved page by page, with notes on how this repo uses iroh.

## Safety

- Never install or uninstall selfchat builds on a machine where someone uses
  selfchat for real. Installs share one folder, so a test install replaces
  theirs. Test with `cargo test`, dev builds, or on CI.
- Never delete a real app's data folder or its OS key-store entry.
- Keep secrets out of the repositories, logs and pull requests. Signing keys
  and deploy keys live in GitHub secrets.

## Naming

Every idea in selfchat has one word, the same in every repository and
everywhere in them: app screens, docs, code, command output, logs,
issues, pull requests and release notes. **Read
[`.claude/skills/naming/SKILL.md`](.claude/skills/naming/SKILL.md) before
naming or describing anything**, and use its words. For example, the app
and the server both say *mailbox server*, never *personal node*. A new
idea gets its word there first, in every repository.

## Writing

- Plain words in the app, commits, pull requests, issues and release notes.
- Don't name other products. Describe the behaviour instead.
- Use generic names (Alice, Bob, Carol, Dave) in placeholders, examples,
  sample data, tests and docs. Never a real person's name, including the
  people working on selfchat.

## Titles and descriptions

Everything people read follows one format, so the app and the
repositories sound like one product. Write for someone using the app,
not for someone reading the code.

### In the app (settings, dialogs, empty states)

- **Page and dialog titles:** a short noun or verb phrase in sentence
  case, no full stop: "Privacy", "Blocked people", "Create a community".
- **Page and dialog descriptions:** one sentence, two at most, under
  about 100 characters, saying what you can do here: "Choose who can
  reach you if they aren't your friend." Details go in the rows.
- **Row titles:** the thing itself, sentence case, no full stop, the
  same words as its switch or menu: "Messages from anyone".
- **Row details:** one sentence about what it does or what changes, with
  a full stop: "People who aren't your friends can write to you without
  sending a request first." Leave it out if the title says it all.
- **Buttons:** a verb, sentence case: "Join", "Decline all", "Create
  community". Danger in red, never the only way out.
- Second person ("you", "your"), plain words from the naming skill, no
  jargon, no exclamation marks.

### Pull requests

- **Title:** what people get, as a release-note headline. Sentence
  case, no full stop, about 60 characters at most: "Friend requests you
  approve, and privacy settings". Never an internal name or file.
- **Description,** in this order:
  1. One or two sentences: what changes for people using the app.
  2. `Closes #12` lines, one per issue (`Part of #12` when it doesn't
     finish it).
  3. `## Changes`: bold headings per area, bullets under each, each
     bullet one change in plain words.
  4. `## How it was tested`
  5. `## Left out`: what isn't done and why, with issue links.
  6. `## Release notes` (selfchat/client): short bullets for people who
     use the app.

### Issues

- **Title:** what someone should be able to do, or what's wrong, in
  plain words: "Approve friend requests from your link", "The logo
  fades out on the light theme".
- **Description:** `## Why` (one or two sentences), `## Done when` (a
  checklist people can tick), and `## Not included` when it helps.

## Docs (selfchat/website)

The guides people read are in the selfchat/website repository (`/docs`,
Next.js and Fumadocs). **When a change here alters something people see
or do** (a new setting, a renamed button, a new step, a removed option),
update the docs in the same session: a pull request in selfchat/website,
linked from this one, and listed under "How it was tested" or "Left out".
Follow that repository's AGENTS.md and `.claude/skills/docs/SKILL.md`:
plain words first, technical details folded into an in-depth
`<UnderTheHood>` box checked against the code, the app's exact labels, and
anything not yet released clearly marked as coming. When a planned
feature (calls, communities) ships, remove its "coming" marks in the docs.

## Database changes (selfchat/client)

Every change to the app's database (a table, column, index or trigger)
must reach every existing database when people update. Very important:
a column missing on someone's computer breaks the app for them ("no such
column").

- Add a new step at the end of `MIGRATIONS` in
  `crates/selfchat-core/src/store.rs` (`MIGRATION_N`, then bump
  `SCHEMA_VERSION`). Never edit, reorder or reuse a step that's been
  released or merged: databases that already took it won't take it again.
- Steps only add (`CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`). A new
  column needs a default or must allow NULL, so existing rows still read.
- Two branches adding a step with the same number: whichever merges
  second renumbers its step to the next free one.
- Don't remove the checks: `every_old_version_upgrades_to_the_whole_schema`
  upgrades a database from every past version and compares it with a new
  one, and `repair()` adds anything a database is missing on every start.
- Run `cargo test -p selfchat-core --lib store::tests` after any change.

## Checks before you push

**Work in batches.** In selfchat/client run focused checks while working
and before pushing. The tag workflow runs the full suite once on the
merged commit before tagging it. Changes labelled `no-release` skip it.
If those checks fail, send fixes through a follow-up pull request.
In the other repositories run the full checks once before pushing.

- selfchat/client full suite: `cargo test --workspace`, `cargo clippy --workspace
  --all-targets`, `pnpm typecheck`. After changing Tauri commands or shared
  types, run `pnpm bindings` and commit `src/app/core/bindings.ts`.
- selfchat/proto, selfchat/mailbox-server, selfchat/community-server and
  selfchat/gif-relay: `cargo test --workspace`, `cargo clippy --workspace
  --all-targets`. In selfchat/proto, after changing API types, run
  `cargo run -p selfchat-proto --features specta --bin export-api-types`
  and commit `packages/server-api`.
- On Windows, building OpenSSL needs Strawberry Perl:
  `OPENSSL_SRC_PERL=C:/Strawberry/perl/bin/perl.exe`.
