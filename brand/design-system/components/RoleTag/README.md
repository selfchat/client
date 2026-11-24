# RoleTag

Role colour is a **dot**, never a coloured name. A pill on `hover` with a 7px dot in the role hue and the role name in `ink-2`.

Discord-style coloured usernames fail contrast half the time and turn busy rooms into confetti. In selfchat names are always `ink`, and the top role shows as a small dot beside the name in messages (`sc-role-dot`). The full tag appears on profile cards and in the member list's group headers.

Role hues: `volt`, `role-aqua`, `role-sky`, `role-lilac`, `role-rose`, `role-amber` (all 3:1 graphics on canvas and panel).

**shadcn/ui:** `Badge variant="secondary"` with `rounded-full h-5 text-[11px]` and a leading dot span.
