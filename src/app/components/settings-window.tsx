/**
 * The window settings open in, the same for your own Settings and a
 * community's: the sections on a darker side, the chosen one beside them in
 * the middle of the window, and a way out at the right (or Escape). Lists
 * inside are flat, with a line between rows, so long pages stay calm.
 */
import { useEffect, useRef, type ComponentType, type ReactNode, type RefObject } from "react";
import { motion } from "motion/react";
import { X } from "@selfchat/ui/icons";
import { cn, spring } from "@selfchat/ui";

/** Rows that belong together: a line above, and between each (the rows draw those). */
export const settingsList = "border-t border-line";
/** The heading over rows that belong together. */
export const settingsHeading = "text-[14.5px] font-medium text-fg";

export function SettingsWindow({
  nav,
  aside,
  children,
  onClose,
  scrollRef,
  hideNav,
  hidePage,
}: {
  nav: ReactNode;
  /** Something to see next to the section, such as a preview, where there's room. */
  aside?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /** A phone shows the sections or a section, not both. */
  hideNav?: boolean;
  hidePage?: boolean;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[14px] border border-line bg-canvas max-md:flex-col">
      {!hideNav && (
        <div
          className={cn(
            "flex min-h-0 shrink-0 justify-end bg-pane md:flex-[1_0_264px] md:border-r md:border-line",
            hidePage && "max-md:flex-1",
          )}
        >
          <div className="flex min-h-0 w-full flex-col md:w-[264px]">{nav}</div>
        </div>
      )}
      {!hidePage && (
        <div className="@container relative flex min-h-0 min-w-0 flex-1 md:flex-[1_1_960px]">
          <div ref={scrollRef} className="min-w-0 flex-1 overflow-y-auto">
            <div className="flex max-w-[1140px] items-start gap-10 py-10 pr-8 pl-10 md:@max-[560px]:gap-5 md:@max-[560px]:pr-5 md:@max-[560px]:pl-7 max-md:px-4 max-md:py-4">
              <div className="max-w-[680px] min-w-0 flex-1">{children}</div>
              {aside && <aside className="sticky top-10 hidden w-[272px] shrink-0 @[860px]:block">{aside}</aside>}
              {/* With the sections out of sight, the page has its own way back to them. */}
              {!hideNav && <CloseSettings onClose={onClose} />}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CloseSettings({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" onClick={onClose} aria-label="Close settings" className="group sticky top-10 z-10 flex shrink-0 flex-col items-center gap-1.5 max-md:absolute max-md:top-3 max-md:right-3">
      <span className="flex size-9 items-center justify-center rounded-full border-[1.5px] border-line-strong bg-canvas text-muted group-hover:bg-hover group-hover:text-fg">
        <X className="size-4" />
      </span>
      <span aria-hidden className="text-[11.5px] font-medium text-faint max-md:hidden">
        Esc
      </span>
    </button>
  );
}

/** Sections that belong together, under a small heading, with a line above all but the first. */
export function SettingsNavGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="mt-3 border-t border-line pt-3 first:mt-0 first:border-t-0 first:pt-0 max-md:mt-0 max-md:border-0 max-md:pt-0">
      <div className="truncate px-3 pb-1.5 text-[12.5px] text-faint max-md:hidden">{label}</div>
      {children}
    </div>
  );
}

/** What a section in the list looks like; `SettingsNavMark` goes inside the chosen one. */
export const settingsNavItem = (current: boolean) =>
  cn(
    "relative isolate flex w-full scroll-my-12 items-center gap-3 rounded-[10px] px-3 py-2 text-left text-[14px] whitespace-nowrap",
    current ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
  );

export function SettingsNavMark({ id }: { id: string }) {
  return <motion.span layoutId={id} transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[10px] selected" />;
}

export function SettingsNavIcon({ icon: Icon, current }: { icon: ComponentType<{ className?: string }>; current: boolean }) {
  return <Icon className={cn("size-4 shrink-0", current ? "text-volt-text" : "text-faint")} />;
}

/** Escape leaves settings, once nothing open in them (a menu, a dialog, a box you're typing in) wants it. */
export function useEscapeToClose(close: () => void, blocked?: () => boolean) {
  const run = useRef({ close, blocked });
  run.current = { close, blocked };
  useEffect(() => {
    // What was open when the key went down: some close before this hears it.
    let busy = false;
    const before = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const at = document.activeElement;
      busy =
        !!run.current.blocked?.() ||
        !!document.querySelector('[aria-modal="true"], [role="dialog"], [role="menu"], [role="listbox"], [data-recording]') ||
        (at instanceof HTMLElement && at.matches("input:not([type=checkbox], [type=radio], [type=range]), textarea, [contenteditable=true]"));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && !e.defaultPrevented) run.current.close();
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", key);
    };
  }, []);
}
