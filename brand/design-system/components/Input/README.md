# Input

A sunken `field` well with no border at rest, `radius-md`, 36px tall: inputs read as holes in the surface, not boxes on it.

- Hover adds a `line` border; focus draws the `focus` ring; `invalid` swaps the border to `danger` and the hint becomes the error, in `danger`.
- Leading icon in `ink-3`; trailing Kbd for search; a trailing `volt-text` check when a value is verified (a server address that answered).
- Server addresses, invite codes and tokens use `mono`.
- Label (`label` style, `ink-2`) sits above; hint/error (`caption`, `ink-3`) below. Never a placeholder as the only label.

**shadcn/ui:** `Input` with `bg-[--field] border-transparent hover:border-[--line] rounded-[10px] h-9`; `Label` uses `text-[13px] font-medium text-[--ink-2]`.
