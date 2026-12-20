/** How a role's colour shows: as text, and as a dot. Ready-made colours use the theme's tokens; a role's own is made readable on each theme. */
import type { CSSProperties } from "react";
import { nameStyle, pickVars } from "../lib/readable-colors";
import { isReadyColor, type ReadyRoleColor, type RoleColor } from "../lib/role-colors";

// Spelled out so the styles are generated.
const TEXT: Record<ReadyRoleColor, string> = {
  volt: "text-role-volt",
  aqua: "text-role-aqua",
  sky: "text-role-sky",
  lilac: "text-role-lilac",
  rose: "text-role-rose",
  amber: "text-role-amber",
};

export const ROLE_DOT: Record<ReadyRoleColor, string> = {
  volt: "bg-role-volt",
  aqua: "bg-role-aqua",
  sky: "bg-role-sky",
  lilac: "bg-role-lilac",
  rose: "bg-role-rose",
  amber: "bg-role-amber",
};

type Look = { className: string; style?: CSSProperties };

/** Text in a role's colour; `none` is its class without one. */
export function roleText(color: RoleColor | null, none = "text-fg"): Look {
  if (!color) return { className: none };
  return isReadyColor(color) ? { className: TEXT[color] } : nameStyle(color);
}

/** A dot in a role's colour; `none` is its class without one. */
export function roleDot(color: RoleColor | null, none: string): Look {
  if (!color) return { className: none };
  if (isReadyColor(color)) return { className: ROLE_DOT[color] };
  return { className: "bg-(--role) [[data-theme=paper]_&]:bg-(--role-paper)", style: pickVars(color, "--role") };
}
