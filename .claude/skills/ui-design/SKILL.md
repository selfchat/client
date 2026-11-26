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
  that need them: `canvas` (the chat pane), `field` (sunken inputs),
  `composer` with `composer-edge` (the message box: a touch of volt, so it
  reads as the place to type),
  `fg-inverse` (tooltips), `focus`, `danger-fill` with `on-danger`,
  presence (`online`, `idle`, `dnd`, `offline`), `speaking`, `mention`,
  and role dots (`role-volt`, `role-aqua`, `role-sky`, `role-lilac`,
  `role-rose`, `role-amber`; dots only, never text). `shadow-pop` is for
  things that float.
- Only use the tokens (Tailwind names in brackets), never raw colours:
  - surfaces, back to front: `ground` (window) → `pane` (panels) →
    `surface` (cards, inputs, menus) → `surface-2` (chips, icon wells) →
    `hover`
  - lines: `line`, and `line-strong` for hover and focus
  - text: `fg` (titles, messages), `muted` (secondary), `faint` (times,
    hints). All three meet 4.5:1 contrast on panes; don't go lighter.
  - accent: `volt` (primary buttons, highlights) with `on-volt` text;
    `volt-text` for accent-coloured text and icons (readable on both
    themes); `volt-soft` for tinted backgrounds
  - state: `danger`, `warning`, `success`
- Accent sparingly: one primary button per view, plus selection and
  unread counts. Danger is for destroying or blocking, never decoration.

## Type

- Fonts: Inter everywhere (`font-sans`, and `font-display` for page
  titles, dialog titles and big names, which is Inter too); JetBrains
  Mono (`font-mono`) for codes. The brand kit's Bricolage Grotesque is
  for marketing only (the logo is already drawn as outlines).
- Sizes in use, keep to them: page title `text-[22px]`, dialog title
  `text-xl`, body `text-[13.5px]`/`text-sm`, secondary `text-[12.5px]`,
  small `text-[11.5px]`, section labels `text-[12px] uppercase
  tracking-wide text-muted`.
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
- Shadows: `shadow-pane` for anything floating (menus, cards, dialogs),
  nothing else.

## Patterns

- **Settings page:** `Section` (icon, title, one-sentence description),
  then cards (`rounded-2xl border border-line bg-surface px-4`) of `Row`s:
  title, one-line detail, control on the right (`Switch`, `Select`,
  `Button size="sm"`).
- **Dialog:** `Dialog` with a title and one-sentence description; content;
  one primary action at the bottom. Steps inside a dialog slide (`slide`).
- **Menu:** opens next to its button with `popDown`/`popUp` and
  `transformOrigin` on the side it opens from; items `px-2.5 py-1.5
  rounded-lg hover:bg-hover` with a 16px icon; danger items in `text-danger`.
- **Lists of people:** `Avatar` (with `status` only for friends who share
  it), name in `fg`, secondary line in `muted`/`faint`, actions as round
  icon buttons on the right. Clicking a picture or name opens the profile
  card (`useProfileTrigger`).
- **Pictures:** open full screen with `openPhotos` (PhotoSwipe, styled in
  `photo-viewer.css`); never a lightbox of your own. Two or more pictures
  in a message share an album (`lib/album.ts`).
- **Empty states:** a quiet icon or the logo, one heading, one sentence,
  at most one button.
- **Icons:** lucide-react, `size-4` (16px) in buttons and rows, `size-3.5`
  in dense text. Icon-only buttons always get `aria-label` and
  `data-tooltip`.
- **Tooltips:** `data-tooltip="…"` (the app's tooltip layer), never
  `title`.

- **Mac menu bar:** every app-wide action and shortcut also has an item
  in the Mac's menu bar (`src/app/components/mac-menu.ts`). Adding,
  renaming or removing one, or changing a shortcut, means changing its
  menu item in the same change. Rules in AGENTS.md › Mac menu bar.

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
