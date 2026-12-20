/**
 * Settings › Keyboard shortcuts: a key for anything you do often, kept on
 * this computer. Any key will do, alone or with Ctrl, Alt, Shift or the
 * like; a key that types is ignored while you're typing.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "@selfchat/ui/icons";
import { Button, Switch, cn, collapse } from "@selfchat/ui";
import { CAN_TALK_ANYWHERE, PLATFORM, useShortcuts } from "../core/shortcuts";
import { SHORTCUT_GROUPS, fromEvent, refusal, shortcutLabel, typesText, type Shortcut, type ShortcutName } from "../lib/shortcuts";
import { GroupHeading, Row, settingsList } from "./settings-ui";

/** Every shortcut in its group, push to talk in other apps, and a way back to the defaults. */
export function ShortcutSettings() {
  const reset = useShortcuts((s) => s.reset);
  return (
    <>
      {SHORTCUT_GROUPS.map((group) => (
        <div key={group.title}>
          <GroupHeading
            title={group.title}
            note={
              group.title === "Calls"
                ? CAN_TALK_ANYWHERE
                  ? "They work during a call, while selfchat is the window you're using. Push to talk can work in other apps too."
                  : "They work during a call, while selfchat is the window you're using."
                : undefined
            }
          />
          <div className={settingsList}>
            {group.items.map((item) => (
              <Row key={item.name} title={item.title} detail={item.detail}>
                <ShortcutRecorder name={item.name} label={item.title} hold={item.hold} />
              </Row>
            ))}
            {group.title === "Calls" && CAN_TALK_ANYWHERE && <TalkAnywhereRow />}
          </div>
        </div>
      ))}
      <div>
        <Button size="sm" onClick={reset}>
          Reset all shortcuts
        </Button>
      </div>
    </>
  );
}

/** Whether the push to talk key also works while selfchat isn't in front. */
function TalkAnywhereRow() {
  const anywhere = useShortcuts((s) => s.anywhere);
  const failed = useShortcuts((s) => s.anywhereError);
  const setAnywhere = useShortcuts((s) => s.setAnywhere);
  return (
    <Row
      title="Push to talk in other apps"
      detail={
        <>
          During a call, your push to talk key works while you're in another app, and does nothing else there until the call ends.
          {anywhere && failed && (
            <span role="alert" className="mt-1 block text-danger">
              {failed}
            </span>
          )}
        </>
      }
    >
      <Switch label="Push to talk in other apps" checked={anywhere} onCheckedChange={setAnywhere} />
    </Row>
  );
}

const MODIFIER_KEY = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

/**
 * A shortcut with a button to choose it: press the button, then the keys.
 * `hold` is a key you hold down (a modifier on its own will do).
 */
export function ShortcutRecorder({ name, label, hold = false }: { name: ShortcutName; label: string; hold?: boolean }) {
  const shortcut = useShortcuts((s) => s.keys[name]);
  const set = useShortcuts((s) => s.set);
  const setCapturing = useShortcuts((s) => s.setCapturing);
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** A modifier pressed on its own, chosen once it's let go. */
  const alone = useRef<Shortcut | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!recording) return;
    setCapturing(true);
    alone.current = null;
    const choose = (s: Shortcut) => {
      const why = refusal(s);
      setProblem(why);
      if (why) return;
      set(name, s);
      setRecording(false);
    };
    const down = (e: KeyboardEvent) => {
      // Tab moves on, as everywhere.
      if (e.code === "Tab") return setRecording(false);
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setProblem(null);
        return setRecording(false);
      }
      if (e.repeat) return;
      if (MODIFIER_KEY.test(e.code)) {
        alone.current = fromEvent(e);
      } else {
        alone.current = null;
        choose(fromEvent(e));
      }
    };
    const up = (e: KeyboardEvent) => {
      e.preventDefault();
      if (alone.current?.code === e.code) choose(alone.current);
      alone.current = null;
    };
    const elsewhere = (e: PointerEvent) => !button.current?.contains(e.target as Node) && setRecording(false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", elsewhere);
    return () => {
      setCapturing(false);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", elsewhere);
    };
  }, [recording, hold, name, set, setCapturing]);

  const text = shortcut ? shortcutLabel(shortcut, PLATFORM) : null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <Button
          ref={button}
          size="sm"
          aria-label={recording ? `Press the keys for ${label}` : `${label}: ${text ?? "no shortcut"}. Change`}
          className={cn("min-w-32 font-mono", recording && "border-volt/70 text-volt-text", !text && !recording && "font-sans text-muted")}
          onClick={() => {
            setProblem(null);
            setRecording((r) => !r);
          }}
        >
          {recording ? (hold ? "Press a key…" : "Press the keys…") : (text ?? "Choose a key")}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Remove the shortcut for ${label}`} data-tooltip="Remove" disabled={!shortcut} onClick={() => set(name, null)}>
          <X />
        </Button>
      </div>
      {shortcut && typesText(shortcut) && !recording && <p className="text-[11.5px] text-faint">Not while you're typing</p>}
      <AnimatePresence initial={false}>
        {problem && recording && (
          <motion.p key="why" {...collapse} role="alert" className="max-w-56 overflow-hidden text-right text-[12px] text-danger">
            {problem}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
