# SpaceTab

Spaces (communities) live as **tabs in the titlebar**, like a browser, instead of a column of icons down the left edge. This is selfchat's defining layout move.

- A tab: squircle space icon, name (13/550), then a mention Count or an unread dot.
- Active: `raised` body, `ink` text, and a 2px `volt` underline that sits on the gutter.
- Pin the spaces you live in; the rest are one shortcut away in the **Spaces launcher** (grid button, ⌘K/Ctrl K). Drag to reorder; middle-click hides.
- The titlebar is the Tauri window's own (`decorations: false`), so tabs, search, the Live pill and window controls share one 44px strip.

Consumer provides: icon tint or picture, name, counts.
