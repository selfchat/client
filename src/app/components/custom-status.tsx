/**
 * Custom status: a line like "On holiday until Monday", with an emoji, that
 * friends see under your name until it ends. Set from the status menu and
 * from Settings › Profile.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Smile } from "lucide-react";
import { Button, Dialog, Input, cn } from "@selfchat/ui";
import { api, errorMessage, type CustomStatus } from "../core/api";
import { qk } from "../core/queries";
import { EmojiButton } from "./emoji-button";

const MINUTE = 60 * 1000;

const ENDS: { label: string; until: () => number | null }[] = [
  { label: "Don't clear", until: () => null },
  { label: "30 minutes", until: () => Date.now() + 30 * MINUTE },
  { label: "1 hour", until: () => Date.now() + 60 * MINUTE },
  { label: "4 hours", until: () => Date.now() + 240 * MINUTE },
  {
    label: "Today",
    until: () => {
      const d = new Date();
      d.setHours(23, 59, 59, 0);
      return d.getTime();
    },
  },
  {
    label: "This week",
    until: () => {
      const d = new Date();
      d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
      d.setHours(23, 59, 59, 0);
      return d.getTime();
    },
  },
];

export const MAX_STATUS_CHARS = 80;

/** "🏖️ On holiday until Monday", or nothing. */
export function statusText(s: CustomStatus | null | undefined) {
  if (!s || (s.until != null && s.until <= Date.now())) return null;
  return [s.emoji, s.text].filter(Boolean).join(" ") || null;
}

export function useSetCustomStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (status: CustomStatus | null) => api.setCustomStatus(status),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.state }),
  });
}

/** The editor: emoji, text, and when it clears. */
export function CustomStatusEditor({ current, onDone }: { current: CustomStatus | null; onDone?: () => void }) {
  const [emoji, setEmoji] = useState(current?.emoji ?? "");
  const [text, setText] = useState(current?.text ?? "");
  const [end, setEnd] = useState(0);
  const set = useSetCustomStatus();
  const save = async (status: CustomStatus | null) => {
    try {
      await set.mutateAsync(status);
      onDone?.();
    } catch {
      // Shown below.
    }
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save(text.trim() || emoji ? { text: text.trim(), emoji: emoji || null, until: ENDS[end]!.until() } : null);
      }}
    >
      <div className="flex items-center gap-2">
        <EmojiButton
          label="Pick an emoji"
          below
          onPick={setEmoji}
          icon={emoji ? <span className="text-lg leading-none">{emoji}</span> : <Smile />}
          className={cn("size-10 shrink-0 rounded-[10px] border border-line", emoji && "bg-surface-2")}
        />
        <Input
          autoFocus
          aria-label="Custom status"
          maxLength={MAX_STATUS_CHARS}
          placeholder="What's happening? e.g. On holiday until Monday"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <label className="flex items-center justify-between gap-3 text-[13px] text-muted">
        Clear after
        <select
          className="h-9 rounded-[10px] border border-line bg-surface px-2.5 text-fg outline-none"
          value={end}
          onChange={(e) => setEnd(Number(e.target.value))}
        >
          {ENDS.map((o, i) => (
            <option key={o.label} value={i}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {set.error && <p className="text-[13px] text-danger">{errorMessage(set.error)}</p>}
      <div className="flex justify-end gap-2">
        {current && (
          <Button type="button" variant="ghost" disabled={set.isPending} onClick={() => void save(null)}>
            Clear status
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={set.isPending || (!text.trim() && !emoji)}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** The editor in a dialog, for the status menu. */
export function CustomStatusDialog({ open, current, onClose }: { open: boolean; current: CustomStatus | null; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Set a custom status" description="Friends see it under your name until it clears.">
      <CustomStatusEditor current={current} onDone={onClose} />
    </Dialog>
  );
}
