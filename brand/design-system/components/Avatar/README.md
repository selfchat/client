# Avatar

Every person and every space is a **squircle** (`radius-avatar`, 32%), never a circle: it echoes the logo's bubbles and sets selfchat apart at a glance.

- Sizes: 16 (inline replies), `avatar-sm` 24 (rows), `avatar-md` 36 (messages), `avatar-lg` 64 (profiles, voice tiles), 96 (profile header).
- No picture → initials in Bricolage Grotesque on one of six tints (t1–t6), picked from the user id so a person keeps their colour.
- Presence sits bottom-right, ringed in the surface colour (set `--ring-bg` to the surface the avatar sits on).
- **Speaking** is a 2px `volt` ring outside a 2px gap: the only place volt moves in the product.

**shadcn/ui:** `Avatar` with `rounded-[32%]` instead of `rounded-full`; `AvatarFallback` uses the tint classes.
