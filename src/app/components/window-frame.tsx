import type { ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X } from "@selfchat/ui/icons";
import { cn } from "@selfchat/ui";
import { isMacDesktop, isMobileDevice } from "../lib/platform";

const inTauri = isTauri();

/** Room for the Mac's own close, minimise and zoom buttons, which sit over the titlebar's left end. */
export const macButtonsSpace = inTauri && isMacDesktop;

/** Minimise, maximise and close for the custom titlebar (Windows and Linux). */
export function WindowControls() {
  // The iPad has no windows to minimise or close; a Mac draws its own buttons.
  if (!inTauri || isMobileDevice || isMacDesktop) return null;
  const win = getCurrentWindow();
  const btn = "flex h-full w-11 items-center justify-center text-muted hover:bg-hover hover:text-fg";
  return (
    <div className="-mr-2 flex h-11 items-stretch">
      <button type="button" aria-label="Minimise window" data-tooltip="Minimise" data-tooltip-side="bottom" className={btn} onClick={() => win.minimize()}>
        <Minus className="size-4" />
      </button>
      <button type="button" aria-label="Maximise window" data-tooltip="Maximise" data-tooltip-side="bottom" className={btn} onClick={() => win.toggleMaximize()}>
        <Square className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label="Close window"
        data-tooltip="Close"
        data-tooltip-side="bottom"
        className={cn(btn, "hover:bg-danger hover:text-white")}
        onClick={() => win.close()}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

/** A full window with just a drag strip on top, for onboarding screens. */
export function WindowFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col bg-ground">
      <div data-tauri-drag-region className={cn("flex h-11 shrink-0 items-center justify-end px-2", macButtonsSpace && "pl-20")}>
        <WindowControls />
      </div>
      {children}
    </div>
  );
}
