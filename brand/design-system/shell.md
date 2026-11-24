# App shell

The selfchat desktop window, top to bottom and left to right. Sizes are the `layout` tokens.

## Titlebar (`titlebar-h`, 44px, on `chrome`)

The Tauri window runs with `decorations: false`, so the app draws its own titlebar and uses it:

1. **Mark** (16px, small mark) — opens the app menu.
2. **Space tabs** — pinned spaces as tabs (SpaceTab). Active tab: `raised` body with a `volt` underline on the gutter.
3. **Spaces launcher** (grid icon, ⌘K / Ctrl K) and **Add a space** (+).
4. **Search** — a 280px field: "Search or jump to…" with ⌘K. Jumps to any space, room, person or message.
5. **Live pill** — only while in a voice room.
6. **Inbox** (bell, with unread dot) and **you** (24px avatar with presence; opens status and settings).
7. **Window controls** — minimise, maximise, close on Windows and Linux; macOS keeps its traffic lights on the left and the mark moves after them.

The whole strip is a drag region except the controls.

## Panes (floating on `chrome`, `gutter` 6px apart, `radius-lg`)

| Pane | Width | Surface | Holds |
| --- | --- | --- | --- |
| Sidebar | `sidebar-w` 264px | `panel` | Space header (name, server address in mono, menu), quick links (Inbox, Threads, Events), then sections of RoomRows. Voice rooms list who is in them. |
| Room | fluid | `canvas` | Room header (type icon, name, topic, actions), messages, typing line, Composer. |
| Inspector | `inspector-w` 300px | `panel` | Tabs: People · Thread · Pins · Files. Toggle with the panel icon or Ctrl . — collapses to nothing. |

Below 1100px the inspector becomes an overlay; below 760px the sidebar does too, opened from the space name.

## Voice room

Opening a voice room swaps the Room pane for a **stage**: a grid of VoiceTiles (a screen share takes 2×2), a floating Dock (mic, camera, share screen, leave) at the bottom centre, and the room's text chat in the inspector. Leaving the stage keeps you connected; the Live pill shows where you are.

## Spaces launcher

⌘K / Ctrl K on an empty search opens a full-window overlay: a filter field, then every space as a card (squircle icon, name, the server it lives on in mono, unread and online counts). Pin or unpin from here. Two actions at the foot: **Join with an invite** and **Add a server**.

## Sign-in

Server first. Step one asks for a **server address** and checks it live (version and member count appear under the field once it answers); step two is the account on that server. Recently used servers are listed underneath for one-click return.
