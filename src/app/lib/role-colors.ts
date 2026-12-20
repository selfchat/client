/**
 * The colours a role can have: the ready-made ones, which follow the theme
 * (the brand's role tokens), or any colour of its own, made readable where
 * it's shown.
 */
import { isHex } from "./readable-colors.ts";

export type ReadyRoleColor = "volt" | "aqua" | "sky" | "lilac" | "rose" | "amber";

/** One of the ready-made colours, or one of its own as `#rrggbb`. */
export type RoleColor = ReadyRoleColor | `#${string}`;

export const ROLE_COLORS: ReadyRoleColor[] = ["volt", "aqua", "sky", "lilac", "rose", "amber"];

/** The ready-made colours in words, for tooltips and screen readers. */
export const ROLE_COLOR_NAME: Record<ReadyRoleColor, string> = { volt: "Volt", aqua: "Aqua", sky: "Sky", lilac: "Lilac", rose: "Rose", amber: "Amber" };

/**
 * The ready-made colours as name colours: the Graphite values of the role
 * tokens, which `nameStyle` makes readable on either theme.
 */
const ROLE_HEX: Record<ReadyRoleColor, string> = {
  volt: "#c8f542",
  aqua: "#5ee6d0",
  sky: "#7cb8ff",
  lilac: "#c9a2ff",
  rose: "#ff8fa3",
  amber: "#f2b544",
};

export function isReadyColor(c: string | null | undefined): c is ReadyRoleColor {
  return ROLE_COLORS.includes(c as ReadyRoleColor);
}

/** A role's colour as a server sent it, or null if it has none (or one this version doesn't know). */
export function roleColorFrom(c: string | null | undefined): RoleColor | null {
  if (isReadyColor(c)) return c;
  return isHex(c) ? (c.toLowerCase() as RoleColor) : null;
}

/** The colour as `#rrggbb`. */
export function roleHex(c: RoleColor): string {
  return isReadyColor(c) ? ROLE_HEX[c] : c;
}
