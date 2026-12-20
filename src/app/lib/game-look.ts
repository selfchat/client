/** How a game looks when there's no picture of it: a colour and letters of its own, the same on everyone's screen. */

/** Bright enough to light a dark card, told apart at a glance. */
const COLORS = ["#42d6f5", "#f5a742", "#b07cf5", "#f54291", "#42f5b0", "#5b8cf5", "#f5654f", "#e6d24a"];

/** The same title always gets the same colour, however it's capitalised. */
export function gameColor(title: string): string {
  let hash = 7;
  for (const c of title.trim().toLowerCase()) hash = (hash * 31 + c.codePointAt(0)!) >>> 0;
  return COLORS[hash % COLORS.length]!;
}

/** "Space Trader" is ST, "Chess" is C; a number stays: "Kart Cup 4" is K4. */
export function gameLetters(title: string): string {
  const words = title.match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = words[0];
  if (!first) return "?";
  const last = words.length > 1 ? words[words.length - 1]! : "";
  const second = /^\p{N}+$/u.test(last) ? last : words[1] ?? "";
  return (([...first][0] ?? "") + ([...second][0] ?? "")).toUpperCase();
}
