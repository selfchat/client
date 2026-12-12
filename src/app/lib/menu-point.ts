import type { MouseEvent } from "react";

/** Button menus toggle on a second click. Context clicks have no trigger. */
export type MenuPoint = Pick<MouseEvent, "clientX" | "clientY" | "preventDefault"> & { trigger?: Element };

export function menuAtButton(e: Pick<MouseEvent, "currentTarget" | "preventDefault">, clientX: number, clientY: number): MenuPoint {
  return { trigger: e.currentTarget, clientX, clientY, preventDefault: () => e.preventDefault() };
}
