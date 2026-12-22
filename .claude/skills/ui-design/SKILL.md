---
name: ui-design
description: How selfchat's app looks and behaves, for anyone building or changing UI in selfchat/client - colours and themes, type sizes, spacing and radii, which components to use (shadcn/ui restyled, plus @selfchat/ui), panes, settings rows, dialogs, menus, the Mac menu bar, status dots, motion, sounds, accessibility, and how to check work in the browser preview. Use before adding or changing any screen, dialog, menu, row or component.
---

# selfchat UI design

The app should look and feel like one product, whoever built a screen.
Follow this, AGENTS.md (Animation, UI components, Sounds, Titles and
descriptions) and the naming skill. When in doubt, copy the nearest
screen that already does it right, don't invent a new pattern.

## Before you start

- **Use what exists.** Components come from `@selfchat/ui`: our own
  (`Avatar`, `GroupAvatar`, `Button`, `Input`, `Field`, `Textarea`,
  `Switch`, `Select`, `Dialog`, `Pane`, `PaneHeader`, `RoomRow`, `Spinner`,
  `StatusDot`, `Kbd`) and shadcn/ui components copied into
  `packages/ui/src/shadcn/`. Need something new? Add it from shadcn and
  restyle it (AGENTS.md › UI components). Never build a second copy of
  something that exists; extend it.
- **Keep every feature.** A redesign moves and restyles things; it never
  drops what people could do before.

## The brand kit

`brand/` is the brand kit: logos, app icons for every platform, web icons,
social images, colours (`brand/colors/tokens.json`), icons and the
written guidelines (`brand/design-system/brand-book.md`,
`brand/guidelines/selfchat-brand-guidelines.pdf`). It's the source for the
logo, the app icons and the colour values in `packages/ui/src/styles.css`.
Use its files, never redraw them. Where the brand book's words differ from
the naming skill ("space" for a community), the naming skill wins.

- **Logo:** `LogoMark` and `Wordmark` from `@selfchat/ui`. Pass `small`
  when the mark is 24 px or smaller. The mark is volt on Graphite and ink
  on Paper (`--sc-logo`); never recolour, rotate or mirror it.
- **App icons:** `src-tauri/icons` comes from `brand/app-icon` (desktop
  and Android files as they are; iOS generated with `pnpm tauri icon
  brand/app-icon/selfchat-appicon-1024.png`).

## Colour and themes

- Two themes: **Graphite** (dark) and **Paper** (light). New installs
  follow the system. Every change must look right in both.
- The values come from the brand kit; the token names are the app's.
  Beyond the ones below, the kit's other tokens are there for screens
  that need them: `field` (sunken inputs),
  `composer` with `composer-edge` (the message box: a neutral step up from
  the canvas with a thin edge, so it blends with the theme; the edge turns
  volt only once you type),
  `fg-inverse` (tooltips), `focus`, `danger-fill` with `on-danger`,
  presence (`online`, `idle`, `dnd`, `offline`), `speaking`, `mention`,
  and role dots (`role-volt`, `role-aqua`, `role-sky`, `role-lilac`,
  `role-rose`, `role-amber`; dots only, never text). `shadow-pop` is for
  things that float.
- Only use the tokens (Tailwind names in brackets), never raw colours:
  - surfaces, back to front: `ground` (window) → `pane` (the panels at the
    sides: lists, members, details; the
    communities bar has its own grey, `rail`) → `canvas` (the main pane you read in,
    `<Pane main>`, and dialogs and menus) → `surface` (cards, inputs) →
    `surface-2` (chips, icon wells) and `hover`. The step from `pane` to
    `canvas` is what tells the sides from the middle: subtle, but there
  - lines: `line`, and `line-strong` for hover and focus
  - text: `fg` (titles, messages), `muted` (secondary), `faint` (times,
    hints). All three meet 4.5:1 contrast on panes; don't go lighter.
  - accent: `volt` (primary buttons, highlights) with `on-volt` text;
    `volt-text` for accent-coloured text and icons (readable on both
    themes); `volt-soft` for tinted backgrounds
  - state: `danger`, `warning`, `success`
- Accent sparingly: one primary button per view, plus selection and
  unread counts. Danger is for destroying or blocking, never decoration.
- **Colour comes from people and places.** A pane about a community, a
  friend or a game is lit from the top in its colour (`<Pane glow={color}>`,
  or the `glow` class with `--glow`); a list's background and a group's chat
  stay plain. Never a raw tint: `glow`, `tint` and `tint-ink` keep text
  readable in both themes, and small grey text (`faint`) on a glow or a
  selection takes `muted` (`--sc-faint: var(--sc-muted)`).
- **Selected is one look:** the `selected` class (a faint volt wash and
  edge) with the icon in `volt-text`, for rows, filters and settings
  sections. A header's switch (`Button size="bar"` with `aria-pressed`)
  gets it by itself. Never grey on grey.
- **Tabs are a flush underline, never pills or boxes:** the tab bar has
  a `border-b border-line`; each tab is plain text (`font-medium`, `muted`,
  `fg` when chosen) with `-mb-px`, and the chosen one gets `TabMark`: a 2px
  `volt-text` line sitting on that border, as wide as the label, sliding
  between tabs (`layoutId`). Use `settingsTabs`/`settingsTab` with
  `TabMark` from `settings-ui.tsx`. Not the chat tabs in the title bar:
  those are plain rounded tabs, the open one filled with `surface-2`, and
  never a line. Labels keep one weight whichever is
  chosen, so nothing shifts.

## Type

- Fonts: Inter everywhere (`font-sans`, and `font-display` for page
  titles, dialog titles and big names, which is Inter too); JetBrains
  Mono (`font-mono`) for codes. The brand kit's Bricolage Grotesque is
  for marketing only (the logo is already drawn as outlines).
- Sizes in use, keep to them: page title `text-[22px]`, dialog title
  `text-xl`, body `text-[13.5px]`/`text-sm`, secondary `text-[12.5px]`,
  small `text-[11.5px]`. In settings, use a 24px page title and a 15px
  group heading, both in sentence case with `font-display font-semibold`.
- Weights: regular and `font-medium`; `font-semibold` only with
  `font-display`.
- Sentence case everywhere. Copy follows AGENTS.md › Titles and
  descriptions.

## Shape and spacing

- Radii: panes `rounded-[14px]` (pane token), cards and menus
  `rounded-xl`/`rounded-2xl`, inputs and buttons `rounded-[10px]`, small
  chips `rounded-lg`, avatars are squircles (`Avatar` handles it), status
  dots and pills `rounded-full`.
- Layout: the window is panes side by side with an 8px gap (`gap-2`) on
  `ground`. Each pane has a `PaneHeader` (52px) and scrolls inside.
- Spacing steps: 4, 6, 8, 12, 16, 20, 24px (`1`, `1.5`, `2`, `3`, `4`, `5`,
  `6`). Rows are `py-2.5`–`py-3.5`; cards `px-4`.
- Shadows: menus take `menuPanel`, which has `shadow-pop` (its own thin
  ring, so no border); `shadow-pane` is for other floating things (cards,
  dialogs). Nothing else has a shadow.

## Patterns

- **A phone** (`useNarrow`, under 768px) is laid out like the computer:
  the communities column with Direct messages on top, the chats or channels
  next to it, and the chat tabs across the top. What you open slides over
  them (`src/app/components/phone-screens.tsx`). Swipe right for the list,
  left on the list for the last chat, left on a message to reply. Something
  that takes a sideways finger itself gets `data-own-swipe`; a panel over a
  chat gets `data-back-closes` and closes on Escape, so Back closes it.
- **Settings windows** use `SettingsWindow` and `SettingsNavGroup` from
  `src/app/components/settings-window.tsx`. Keep the selected section
  visible, use `useEscapeToClose`, and put a wide window's preview in
  `aside`. A phone needs a way back to the list.
- **Settings pages and options** use `src/app/components/settings-ui.tsx`,
  including in dialogs and call controls. Start a page with `SettingsHeader`
  and one sentence about what you can do. Personal pages use `Section`,
  which adds the guide link and breadcrumb. Use `settingsStack` for 24px
  between groups and 12px after a `GroupHeading`. A heading's optional
  `note` sits just below it. Use sentence case, without an eyebrow.
- **Rows** go in a flat `settingsList`. Pick `SwitchRow`, `SelectRow`,
  `ActionRow` (also `variant="danger"`), `LinkRow` for navigation or
  `ChoiceRow` inside a labelled radio group. Use `Row` with children for
  several controls or a slider. Titles are 13.5px medium. Add a 12.5px
  muted `detail` only if it helps, one sentence with a full stop. Rows
  start at 56px with 12px above and below the content. Let them grow
  and controls wrap together on the right.

  ```tsx
  <div className={settingsStack}>
    <GroupHeading title="Calls" />
    <div className={settingsList}>
      <SwitchRow title="Ring on Do not disturb" checked={ring} onCheckedChange={setRing} />
    </div>
  </div>
  ```

- **Editing** uses `SettingsField` around `Input` or `Textarea`. Keep Save
  with the draft it saves. Instant changes need no Save. Put destructive
  actions last and keep a way out. Use `SettingsNote` for help,
  `SettingsEmpty` for an empty list and `SettingsPreview` for an actual
  preview. Keep menus compact with `settingsMenuItem` and preserve their
  roles and keyboard handling.
- **Dialog:** `Dialog` with a title and one-sentence description; content;
  one primary action at the bottom. Steps inside a dialog slide (`slide`).
- **Right-click menus and More menus** come from
  `src/app/components/menu.tsx`: `useContextMenu` (`open(e, items, { about })`)
  and `ButtonMenu`. Never build the rows by hand.
  - A right-click menu starts with what you clicked: `about` has its name,
    its picture (or icon) and its colour, which falls from the top as a glow.
    Leave it out for messages and for menus opened from a button.
  - Group choices with `inGroups`, in this order: what's under the pointer
    (a file, a link), what you do most, settings, then what takes something
    away, in red. Avoid groups of one, except the last.
  - What a choice is set to now goes in `detail`, at the end of its row. In a
    list of one-of-several (`radio`) the tick takes the icon's place. Don't
    repeat the same icon on every row of a list: pass `null`.
- **Menu:** opens next to its button with `popDown`/`popUp` and
  `transformOrigin` on the side it opens from; rows from `menu.tsx`,
  or `settingsMenuItem` for a row that needs more, with a 16px icon; danger in
  `text-danger`.
- **Statuses:** always drawn by `StatusMark` (the avatar uses it too): a
  full disc is Online, a crescent Away, a barred disc Do not disturb, a
  ring Offline, a broken ring Invisible (only ever your own), and a
  little phone in the status's colour when someone's only on a phone.
  Pass `phone` wherever you pass `status`; say it with `statusLabel`.
- **Lists of people:** `Avatar` (with `status` only for friends who share
  it), name in `fg`, secondary line in `muted`/`faint`, actions as round
  icon buttons on the right. Clicking a picture or name opens the profile
  card (`useProfileTrigger`).
- **Counts:** `CountBadge`, always mounted, so a change pops.
- **Someone talking:** `SpeakingRing` around their `Avatar`, in lists and
  calls alike; with their camera on, the whole tile is ringed.
- **Games:** `GameTile` (the game's own icon if it's on this computer, or
  its letters in its own colour), on a card lit with `gameColor`.
  Who's playing comes from `playedGames`, one card for each game.
- **Pictures:** open full screen with `openPhotos` (PhotoSwipe, styled in
  `photo-viewer.css`); never a lightbox of your own. Two or more pictures
  in a message share an album (`lib/album.ts`).
- **Empty states:** an `IconTile` (with the community's colour, if it's
  about one) or the logo, one heading, one sentence,
  at most one button.
- **Icons:** selfchat's own, from `@selfchat/ui/icons` (see Icons below),
  `size-4` (16px) in buttons and rows, `size-3.5` in dense text.
  Icon-only buttons always get `aria-label` and `data-tooltip`.
- **Tooltips:** `data-tooltip="…"` (the app's tooltip layer), never
  `title`.

- **Mac menu bar:** every app-wide action and shortcut also has an item
  in the Mac's menu bar (`src/app/components/mac-menu.ts`). Adding,
  renaming or removing one, or changing a shortcut, means changing its
  menu item in the same change. Rules in AGENTS.md › Mac menu bar.

## Icons

selfchat draws its own icons, one set for the whole app:
`packages/ui/src/icons.tsx`, imported from `@selfchat/ui/icons` (inside
the ui package, from `./icons`). Never `lucide-react` or another set,
never a one-off inline `<svg>`, never emoji as an icon (emoji are only
what people write).

**Using one**
- Pick by what it means, not how it looks: the same idea gets the same
  icon everywhere (End call is always `PhoneOff`, Settings is always
  `Settings`).
- Size with a class: `size-4` in buttons and rows, `size-3.5` in dense
  text, `size-[18px]` in a toolbar over video, `size-8` in empty states.
  Colour comes from the text colour (`text-muted`, `text-faint`, and
  `volt-text` only for the one active thing); never a raw colour.
- Icons are hidden from screen readers unless given `aria-label`; an
  icon-only button needs `aria-label` and `data-tooltip` on the button.

**Drawing a new one** (the brand's rules, `brand/design-system/brand-book.md`
› Iconography)
1. **Grid:** `viewBox="0 0 24 24"`; keep the drawing between 3 and 21
   (about 3 px clear on every side), centred.
2. **Line:** one stroke of 1.75 in `currentColor`, round caps and round
   joins, no fills. Don't vary the width, except dots (below).
3. **Shapes:** frames are rounded rectangles (`rx` 2 to 2.5; 1 to 1.5 for
   small parts inside); round things are circles (`r="9"` for a full-size
   one); curves are arcs, not wobbly paths. Prefer few, simple strokes.
4. **Dots** (the dots of "more", status lights, the dot of "!"): a
   zero-length line, `M12 16.5h.01`, with `stroke-width` 2.25 to 3.
5. **Families share parts:** reuse the shapes already in `icons.tsx`
   (the phone, file, screen, shield, server, head) and add a small mark:
   a plus or minus at the top right, a tick or "!" inside.
6. **Off and not allowed:** the slash `m3 3 18 18` over the icon, drawn
   last. Where a slash reads badly, draw the "off" state instead (End call
   is the handset lying flat).
7. **Arrows and chevrons:** arrows are a 14 long shaft with a head 6 each
   way (`M5 12h14M13 6l6 6-6 6`); chevrons have 6-unit legs.
8. **Our own glyphs:** messages are the logo's bubble with one sharp
   corner (`MessageCircle`), voice is a waveform, a forum is three
   stacked layers. Keep those; don't swap in generic ones.
9. **Name it** for what it shows, in PascalCase; where a common icon
   library has the same idea, use its name, so it reads as expected
   (`Trash2`, `ChevronDown`).

**Adding it**
- Add a line to `icons.tsx`, in its group:
  ```tsx
  export const Name = icon("Name", `<path d="…"/>`);
  ```
- Run `pnpm icons`: it redraws `brand/icons/sheet.html` (both themes, at
  24 and 16 px) and writes `brand/icons/<name>.svg` for the brand kit.
  Open the sheet and check the new icon sits with its neighbours at
  16 px in both themes: same weight, same size, nothing touching the
  edge. Commit the sheet and the SVG with it.
- A shadcn component copied in imports `lucide-react`; change those
  imports to `./icons` (draw any icon it needs that we don't have).

## Motion and sound

- Motion presets only (AGENTS.md › Animation): `fade`, `pop`,
  `popUp`/`popDown`, `slide`, `arrive`, `collapse`, `spring.*`. Conditional
  UI sits in `AnimatePresence`. Animate `opacity` and transforms, never
  width or position.
- Sounds are made in code (AGENTS.md › Sounds); add a setting for any
  sound people might want off.

## Accessibility

- Everything works from the keyboard with a visible focus ring (the
  global `:focus-visible` style); dialogs and cards trap focus
  (`useFocusTrap`) and give it back.
- Every icon, dot and tick has words for screen readers (`aria-label`,
  `role="img"`); live changes that matter are announced.
- Text scales with Appearance › Text size; don't fix heights that would
  clip larger text.
- Respect reduced motion (handled once at the root; don't bypass it).

## Check it

- `pnpm dev:browser`, then open `http://localhost:1420/?demo` for sample
  data (friends, a group, a request, an invite). Check both themes and a
  narrow window (about 860px wide).
- New or changed actions and shortcuts: check the Mac menu bar has them,
  in a dev build on a Mac (`pnpm dev`), never an installed build on
  a machine someone uses for real.
- `pnpm typecheck`, and the UI tests in `e2e/` (see its README) when you
  change flows they cover; update the tests in the same pull request.
