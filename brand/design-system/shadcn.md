# shadcn/ui mapping

selfchat's component library is shadcn/ui with our tokens and a handful of base-class changes. Point shadcn's CSS variables at selfchat tokens, then apply the per-component changes listed on each component's page.

## Variables

| shadcn variable | selfchat token | Graphite | Paper |
| --- | --- | --- | --- |
| `--background` | `canvas` | #171c1a | #ffffff |
| `--foreground` | `ink` | #eef2f0 | #0f1211 |
| `--card` | `raised` | #1f2523 | #ffffff |
| `--card-foreground` | `ink` | #eef2f0 | #0f1211 |
| `--popover` | `raised` | #1f2523 | #ffffff |
| `--popover-foreground` | `ink` | #eef2f0 | #0f1211 |
| `--primary` | `volt` | #c8f542 | #c8f542 |
| `--primary-foreground` | `on-volt` | #0f1211 | #0f1211 |
| `--secondary` | `hover` | #212826 | #e9eeeb |
| `--secondary-foreground` | `ink` | #eef2f0 | #0f1211 |
| `--muted` | `field` | #0e1211 | #eef2f0 |
| `--muted-foreground` | `ink-2` | #a9b2ae | #4a534f |
| `--accent` | `hover` | #212826 | #e9eeeb |
| `--accent-foreground` | `ink` | #eef2f0 | #0f1211 |
| `--destructive` | `danger-fill` | #d3283e | #c42036 |
| `--border` | `line` | #262e2b | #dce3df |
| `--input` | `field` | #0e1211 | #eef2f0 |
| `--ring` | `focus` | #c8f542 | #466000 |
| `--radius` | `radius-md` | 10px | 10px |
| `--sidebar` | `panel` | #121615 | #f6f8f7 |
| `--sidebar-foreground` | `ink-2` | #a9b2ae | #4a534f |
| `--sidebar-accent` | `selected` | #2a3330 | #dde5e1 |
| `--sidebar-primary` | `volt` | #c8f542 | #c8f542 |
| `--sidebar-border` | `line` | #262e2b | #dce3df |
| `--chart-1` … `--chart-5` | `volt`, `role-aqua`, `role-sky`, `role-lilac`, `role-amber` | | |

Add the selfchat-only tokens alongside (`--chrome`, `--panel`, `--selected`, `--line-control`, `--ink-3`, `--volt-text`, `--volt-soft`, `--speaking`, the presence and role colours) so Tailwind classes like `bg-[--chrome]` work, or register them in Tailwind's theme.

`.dark` holds Graphite and `:root` holds Paper in shadcn's convention, but ship with `class="dark"` on `<html>` by default: Graphite is the product's default.

## What changes per component

| shadcn component | selfchat change |
| --- | --- |
| Button | `rounded-[10px]`, `font-semibold`, pressed `translate-y-px`; primary gets a 1px `volt-edge` border; variants renamed in docs only (secondary = soft). |
| Input, Textarea | `bg-[--field]`, transparent border at rest, `--line` on hover, focus ring 2px with 2px offset. |
| Avatar | `rounded-[32%]` everywhere. Add a presence slot. |
| Badge | Count: mono, `rounded-full`, volt. Tag: mono uppercase, `rounded` (4px). |
| Tabs | Segmented: list on `--field`, active trigger on `--raised`. |
| Tooltip | Inverted: `bg-[--ink] text-[--ink-inverse]`. |
| DropdownMenu, ContextMenu | `rounded-[14px] p-1.5`, items `h-8 rounded-lg`, shortcut = Kbd. |
| Dialog | `rounded-[20px]`, title in Bricolage Grotesque 24/600, footer buttons right-aligned, primary last. |
| Switch | Checked track `--volt`, thumb `--on-volt`. |
| Sidebar | Not used as-is: selfchat's sidebar is a floating pane (`rounded-[14px]` on `--panel`, 6px from the window edge). |
| Sonner (toasts) | `--raised` + `shadow-pop`, bottom-right, 12px from the panes. |

New components shadcn doesn't have: SpaceTab, RoomRow, Message, Reaction, Composer, LivePill, VoiceTile, MemberRow, Presence. Build them on Radix primitives where they need behaviour (Tabs for space tabs, Toggle for reactions).
