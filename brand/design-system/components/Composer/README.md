# Composer

The message box at the foot of every room: a `raised` shell with `radius-lg`, attach on the left, GIF, emoji and a volt Send on the right, and a hint line of shortcuts underneath.

- Placeholder names the room: "Write to wipe-talk…".
- Send stays disabled (`hover` fill, `ink-3`) until there is content, then turns `volt`.
- The typing line sits directly above: three `volt-text` dots fading out, the name in `ink` bold.
- The hint line (`mono-sm`, `ink-3`) is the keyboard-first signature and can be hidden in settings.
- Replying adds a strip above the input with the quoted author and an ✕.

**shadcn/ui:** compose from `Textarea` (auto-grow, no border, transparent) inside a `div` with `bg-[--raised] border-[--line] rounded-[14px]`; buttons are icon Buttons.
