import { useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, CircleAlert, X } from "./icons";
import { popUp } from "./motion";
import { Spinner } from "./bits";

/**
 * Short notes about something going on in the background ("Deleting
 * Trip…", then "Trip deleted"), at the bottom of the window. A toast with
 * an id is replaced by the next one with the same id, so one job keeps one
 * toast as it moves on.
 */
export type Toast = {
  id: string;
  text: string;
  /** `busy` shows a spinner and stays; `done` goes after a few seconds; `error` stays until closed. */
  kind?: "busy" | "done" | "error";
  /** How long `done` shows, when there's something to decide. */
  ms?: number;
  /** One button, such as "Try again". */
  action?: { label: string; run: () => void };
};

let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const changed = () => listeners.forEach((l) => l());

/** Shows a toast, or updates the one with the same id. */
export function toast(t: Toast) {
  clearTimeout(timers.get(t.id));
  timers.delete(t.id);
  toasts = toasts.some((x) => x.id === t.id) ? toasts.map((x) => (x.id === t.id ? t : x)) : [...toasts, t].slice(-3);
  if ((t.kind ?? "done") === "done") timers.set(t.id, setTimeout(() => dismissToast(t.id), t.ms ?? 4000));
  changed();
}

export function dismissToast(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  toasts = toasts.filter((x) => x.id !== id);
  changed();
}

function useToasts() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts,
  );
}

/** Where toasts show: mount once, at the app's root. On a phone, above the message box. */
export function Toaster() {
  const list = useToasts();
  return (
    <div aria-live="polite" role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 max-md:bottom-20 flex flex-col items-center gap-2 px-4">
      <AnimatePresence initial={false}>
        {list.map((t) => (
          <motion.div
            key={t.id}
            layout
            {...popUp}
            style={{ transformOrigin: "bottom center" }}
            className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-xl border border-line bg-surface py-2 pr-2 pl-3.5 text-[13px] shadow-pane"
          >
            {t.kind === "busy" ? (
              <Spinner />
            ) : t.kind === "error" ? (
              <CircleAlert className="size-4 shrink-0 text-danger" />
            ) : (
              <Check className="size-4 shrink-0 text-volt-text" />
            )}
            <span className="min-w-0 flex-1 text-fg">{t.text}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  dismissToast(t.id);
                  t.action!.run();
                }}
                className="shrink-0 rounded-md px-2 py-1 text-[12.5px] font-medium text-volt-text hover:bg-hover"
              >
                {t.action.label}
              </button>
            )}
            {t.kind !== "busy" && (
              <button
                type="button"
                aria-label="Close"
                onClick={() => dismissToast(t.id)}
                className="shrink-0 rounded-md p-1 text-faint hover:bg-hover hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
