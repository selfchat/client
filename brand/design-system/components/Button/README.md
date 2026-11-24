# Button

Text buttons in five variants; volt **primary** appears at most once per view, for the action the view exists for.

- **primary** — `volt` fill, `on-volt` text, 1px `volt-edge` border (in Paper the edge keeps volt's shape on white). Never white text on volt.
- **outline** — `line-control` border, `ink` text: the safe secondary.
- **soft** — `hover` fill: secondary actions inside panes ("New room").
- **ghost** — `ink-2` text, fills `hover` on hover: dialog cancels, toolbars.
- **danger** — `danger-fill` with `on-danger`. Destructive confirmations only; in menus use the danger *item* instead.

Sizes: sm 30px (`radius-sm`), md 36px (`control-h`, `radius-md`), lg 44px for onboarding and full-width forms.
Press nudges the button down 1px. Focus is the `focus` ring, 2px with a 2px offset.
A trailing `Kbd` is our signature: show the shortcut on the button when one exists (`Join space ⏎`).

Copy: verb first, sentence case, no trailing punctuation. "Leave space", not "Yes".

**shadcn/ui:** `Button` with `variant` default → primary, `outline`, `secondary` → soft, `ghost`, `destructive` → danger. Change the base classes to `rounded-[10px] h-9 font-semibold`, and add `active:translate-y-px`.
