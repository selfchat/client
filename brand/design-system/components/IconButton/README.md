# IconButton

A 32px square, `radius-sm`, for toolbar and header actions; every one carries an `aria-label` and shows a Tooltip on hover.

- Rest: `ink-2` icon, no fill. Hover: `hover` fill, `ink` icon. Toggled on (`.on`): `selected` fill.
- `sm` is 26px for in-row actions (the "+" on a section label).
- An unread dot (`volt`, ringed in `chrome`) sits top-right when the target has news.
- `danger` is for disconnect/leave in voice controls only.

**shadcn/ui:** `Button size="icon"` with `variant="ghost"`, sized `size-8 rounded-lg`.
