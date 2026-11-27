# selfchat

selfchat is community chat that communities run themselves. A group stands up its own selfchat server (or rents one), and the desktop app, built with Tauri, connects to any server address. Spaces, text rooms, voice rooms and threads work like you'd expect from a modern community app, but the server is yours and the app shows it.

The brand has to feel **fast, owned and a little loud**: a tool for gaming groups, mod teams and friends who host things. It is deliberately not Discord: no blurple, no circular server rail, no coloured usernames, no mascot.

## The idea in one line

**Two bubbles make an "s".** The mark is two speech bubbles in 180° rotation, their sharp "tail" corners facing each other: one side of a conversation answering the other, or a chat with your *self*. That one shape (a pill with a single sharp corner) runs through the product: the text-room icon, message grouping, the squircle avatars, the cover.

## Logo

Files are in **Assets › Logos** and **Assets › App icons**.

- **Lockup** (mark + wordmark) is the default. Use `selfchat-lockup-dark` on Graphite and photos, `selfchat-lockup-light` on Paper and white.
- **Mark** alone for avatars, favicons, the titlebar and anywhere under 120px wide. Volt on dark, ink on light or volt.
- **Small mark** (`selfchat-mark-small-volt`) has a wider gap for 24px and below, so the two bubbles don't fuse.
- **Wordmark** is Bricolage Grotesque Bold, outlined, tracked −2.5%. Always lowercase: *selfchat*, never "SelfChat" or "Selfchat", even at the start of a sentence.
- **Duo mark** (volt + pale volt) is for marketing only, never inside the app.
- **App icon**: graphite tile with the volt mark (default), or the volt tile with the ink mark for light docks and store art. The 1024px PNG feeds `tauri icon` to generate every platform size.

Clear space is the height of one bubble (a third of the mark) on every side. Minimum size: mark 16px, lockup 96px wide.

Don't: recolour the bubbles in two unrelated colours, rotate or mirror the mark (it reads as a "z"), add shadows, gradients or outlines, set the wordmark in another face, or put the volt mark on white (use ink).

## Colour

Two themes, same tokens: **Graphite** (dark, the default, listed first) and **Paper** (light).

| Role | Tokens | Rule |
| --- | --- | --- |
| Ground and panes | `chrome` → `panel` → `canvas` → `raised` | Panes float on the chrome with a 6px `gutter`. The chat pane (`canvas`) is the one lifted surface in Graphite. |
| Wells | `field` | Inputs are sunken, not bordered. |
| Text | `ink`, `ink-2`, `ink-3` | All three pass 4.5:1 on panel, canvas, field and raised in both themes. `ink-3` is the floor. |
| Brand | `volt`, `on-volt`, `volt-text`, `volt-soft` | See the volt budget below. |
| Presence | `online`, `idle`, `dnd`, `offline` | Each has a shape too (dot, crescent, bar, ring). |
| Signals | `danger`, `danger-fill`, `warning`, `mention` | Danger only for destructive actions and errors. |
| Roles | `role-volt`, `role-aqua`, `role-sky`, `role-lilac`, `role-rose`, `role-amber` | Dots only, never text. |

**The volt budget.** Volt is loud on purpose, so it is rationed. In any one screen it may appear on: the one primary button, mention counts, the active room's icon, the active tab underline, the speaking ring, the Live pill, and your own reactions. That's it. Never volt body text in Paper (use `volt-text`), never white text on volt (use `on-volt`), never volt as a large background inside the app (marketing may).

## Type

- **Bricolage Grotesque**: display and the wordmark. Headlines 24px and up only: dialog titles, onboarding, empty states, initials on avatars.
- **Geist**: everything in the interface. Messages are `body` (15/22); rows and menus `body-sm` (14/20, weight 450); names and labels `label` (13–14/550).
- **Geist Mono**: timestamps, server addresses, counts, kbd hints, and lowercase section labels ("rooms", "voice"). Mono is how selfchat shows that something is technical or exact.

All three are free on Google Fonts. Load Geist and Geist Mono as variable fonts so the 450 and 550 weights exist.

## Shape

- **Squircles, not circles.** Avatars and space icons use `radius-avatar` (32%).
- Panes and cards `radius-lg` (14px), buttons and fields `radius-md` (10px), rows and menu items `radius-sm` (8px), dialogs and voice tiles `radius-xl` (20px), counts and the Live pill `radius-full`.
- No shadows on panes. `shadow-pop` is only for things that float: menus, popovers, tooltips, dialogs, the message toolbar and the voice dock.

## Iconography

24px grid, 1.75px stroke, round caps and joins, no fills. The app draws every icon itself (`packages/ui/src/icons.tsx`, shown on `brand/icons/sheet.html`, each one also in `brand/icons/`); none come from a stock set. How to draw a new one is in the app's UI design guide (`.claude/skills/ui-design/SKILL.md` › Icons). Our most distinctive glyphs:

- `room`: a text room is a speech bubble with one sharp corner (the logo's bubble). Rooms are never prefixed with `#`.
- `voice`: a waveform, not a speaker.
- `forum`: a stack of three layers.

Icons sit in `ink-3` at rest inside rows, `ink-2` in toolbars, and turn `ink` on hover. The active room's icon is `volt-text`. Never emoji as UI icons; emoji are only user content (reactions, messages).

## Voice and copy

selfchat talks like the person who runs the server: direct, a bit dry, never cute.

- Sentence case everywhere. Lowercase only for the wordmark and section labels.
- Verbs on buttons: "Join space", "Leave voice", "Add a server". Not "OK", "Yes" or "Submit".
- Say what happened and what to do: "Can't reach chat.rustnights.gg. Check the address or try again in a minute." Not "Oops! Something went wrong."
- Words we use: **space** (a community), **room** (text), **voice room**, **thread**, **server** (the machine a space lives on). Not "guild", "channel" or "workspace".
- No exclamation marks in the interface. No emoji in system copy.
- Time is 24-hour by default; the user can switch.

## Motion

Quick and physical: 120ms colour fades on hover, 140ms for switches and tab moves, buttons drop 1px when pressed. Panels never slide in from off-screen; they fade and scale from 98%. The only thing that loops is the speaking ring and the Live dot pulse, and both stop under `prefers-reduced-motion`.

## Not Discord

| Discord | selfchat |
| --- | --- |
| Server icons stacked down the left edge | **Space tabs** in the titlebar, plus a ⌘K/Ctrl K launcher for the rest |
| Flush, edge-to-edge columns | **Floating panes** on a chrome ground, 6px gutters |
| Blurple | **Volt on graphite** |
| Circle avatars | **Squircles** |
| `#channel` names | **Rooms** with type icons (bubble, waveform, stack) |
| Coloured usernames | Names always `ink`; the role shows as a **dot** |
| Voice panel bottom-left | **Live pill** in the titlebar, visible from every space |
| Member list always on the right | **Inspector** with People · Thread · Pins · Files tabs, collapsible |
| Accounts on one central service | **Server address first**: you connect to a host, and every space shows which server it lives on |

## Using this system

- **Tokens**: `tokens.json`, with Graphite first. Every token's note says where it goes.
- **Components**: each component's page has a live preview and its guidelines, including the shadcn/ui equivalent.
- **The app shell** is described in the *App shell* section; the shadcn variable mapping in *shadcn/ui mapping*.
- **On a Design canvas or anywhere outside this page**: load `components/theme.css` (both themes as CSS variables; set `data-theme="light"` on a wrapper for Paper), then `components/bundle.css` (the `sc-` component classes), plus Google Fonts for Bricolage Grotesque, Geist and Geist Mono. Inline icons from the Icons group as SVG with `class="sc-ico"`. There is no JavaScript bundle; these are styles and markup.
