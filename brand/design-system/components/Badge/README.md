# Badge

Two small markers: a **Count** pill (`mono`, 18px) and a **Tag** (`mono`, uppercase, `radius-xs`).

- Count in `mention` + `on-volt` means *someone needs you* (mentions, replies). Count in neutral (`selected` + `ink`) is just a number (unread threads, people in a room).
- Plain unread is not a count: the room name goes bold `ink`.
- Tag in `volt-soft`/`volt-text` marks something live or special ("LIVE", "SELF-HOSTED"); neutral tags mark bots and versions.

**shadcn/ui:** `Badge` — default → Count with `font-mono rounded-full`, `outline`/`secondary` → neutral Tag with `rounded uppercase tracking-wide`.
