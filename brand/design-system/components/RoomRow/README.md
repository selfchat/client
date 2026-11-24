# RoomRow

One row per room in the sidebar: a 16px type icon, the name, and at most one trailing marker. 32px tall, `radius-sm`.

- **Type icon**: text room is a speech bubble with one sharp corner (the logo's bubble), voice is a waveform, announcements a megaphone, forums a stack. No `#`.
- **States**: rest `ink-2` · hover `hover` fill · **unread** bold `ink` · **active** `selected` fill with a `volt-text` icon · **muted** `ink-3`.
- Trailing: a mention Count, a lock for private rooms, or the people in a live voice room.
- Section labels are lowercase `mono-sm` in `ink-3` ("rooms", "voice", "staff"), with a chevron to collapse and a "+" on hover.
