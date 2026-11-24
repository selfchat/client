# Message

Messages group by author: the first in a burst carries avatar, name, top-role dot and time; follow-ups are bare lines whose time appears in the gutter on hover.

- Body is `body` (15/22) in `ink`. Names are always `ink`: role colour is only the dot.
- Time is `mono-sm` in `ink-3`, 24-hour by default.
- **Mentions you**: the whole message gets `volt-soft` and an "@" in the gutter; the mention chip itself is `volt-soft` + `volt-text`. No coloured side bar.
- **Reply**: a quote line above (16px avatar, author, one truncated line) joined to the avatar by a curved hairline in `line-control`.
- **Hover**: `rgba` wash plus a floating `raised` toolbar (react, reply, thread, more) at the top-right.
- Code is `mono` in a `field` block; inline code on `field`.
- Separators: day rule (`mono-sm` date between `line` rules) and the "new" rule in `volt-text`.
