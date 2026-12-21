/**
 * A device that signed in to your account without you adding it here: asked
 * about on every device you have, as soon as it's known. "It was me" is the
 * end of it on all of them; "That wasn't me" removes the device and goes
 * straight on to new recovery words, so the ones it used stop working.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { isTauri } from "@tauri-apps/api/core";
import { deviceDetails } from "../lib/device";
import { Laptop, Smartphone, Monitor, MonitorSmartphone, ShieldAlert } from "@selfchat/ui/icons";
import { Button, Dialog } from "@selfchat/ui";
import { api, errorMessage, type DeviceInfo } from "../core/api";
import { useDevices } from "../core/queries";
import { canNotify } from "../core/presence";
import { playRaw } from "../core/sounds";
import { dateTime } from "../lib/format";
import { ReplaceWordsDialog } from "./recovery";

export function DeviceIdentity({ device, children }: { device: DeviceInfo; children?: React.ReactNode }) {
  const { title, detail } = deviceDetails(device);
  const Icon = device.platform === "android" || device.platform === "ios" ? Smartphone
    : device.platform === "macos" ? Laptop : device.platform ? Monitor : MonitorSmartphone;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-volt-soft text-volt-text">
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        {children ?? <p className="font-medium text-fg">{title}</p>}
        {detail && <p className="text-[13px] text-muted">{detail}</p>}
      </div>
    </div>
  );
}

/** How a device signed in, in a sentence: "Signed in with your recovery words, 3 May 14:05". */
export function signedIn(d: DeviceInfo): string {
  const at = dateTime(d.addedAt).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase());
  switch (d.signedIn) {
    case "created":
      return `Your account was made on it, ${at}`;
    case "words":
      return `Signed in with your recovery words, ${at}`;
    case "friends":
      return `Signed in with friends' help, ${at}`;
    case "linked":
      return `Added from another of your devices, ${at}`;
    default:
      return `Signed in ${at}`;
  }
}

const HOW: Record<NonNullable<DeviceInfo["signedIn"]>, string> = {
  created: "By making the account",
  words: "Your recovery words",
  friends: "Friends' help",
  linked: "Another of your devices",
};

/** Answering for a new device; `onRemoved` once it's off your account. */
export function useAnswerNewDevice(onRemoved: () => void) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (run: () => Promise<DeviceInfo[]>, then?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(["devices"], await run());
      then?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    error,
    mine: (id: string) => void answer(() => api.confirmDevice(id)),
    notMine: (id: string) => void answer(() => api.removeDevice(id), onRemoved),
  };
}

export function NewDeviceDialog() {
  const waiting = (useDevices().data ?? []).filter((d) => d.isNew);
  // Closed without an answer: it stays in Settings, and asks again next time selfchat starts.
  const [later, setLater] = useState<string[]>([]);
  const [replacing, setReplacing] = useState(false);
  const { busy, error, mine, notMine } = useAnswerNewDevice(() => setReplacing(true));
  const asking = replacing ? undefined : waiting.find((d) => !later.includes(d.id));
  // What's shown stays while the dialog closes.
  const shown = useRef<DeviceInfo | undefined>(undefined);
  if (asking) shown.current = asking;
  const d = asking ?? shown.current;
  useNewDeviceAlert();

  return (
    <>
      <Dialog
        open={!!asking}
        onClose={() => !busy && asking && setLater((l) => [...l, asking.id])}
        title="A new device signed in to your account"
        description="It can read your new messages and write as you."
      >
        {d && (
          <div className="text-left">
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-[13.5px]">
              <dt className="sr-only">Device</dt>
              <dd className="col-span-2 mb-2 border-b border-line pb-3"><DeviceIdentity device={d} /></dd>
              <Fact term="When">{dateTime(d.addedAt)}</Fact>
              <Fact term="Signed in with">{d.signedIn ? HOW[d.signedIn] : "Not known yet"}</Fact>
            </dl>
            <p className="mt-4 flex gap-2.5 text-[13.5px] leading-relaxed text-muted">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>
                If you didn't do this, someone has your recovery words or one of your devices. Remove it now, then make new words so the old ones
                stop working.
              </span>
            </p>
            {error && (
              <p role="alert" className="mt-3 text-[13px] text-danger">
                {error}
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button disabled={busy} onClick={() => mine(d.id)}>
                It was me
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => notMine(d.id)}>
                That wasn't me
              </Button>
            </div>
          </div>
        )}
      </Dialog>
      <ReplaceWordsDialog open={replacing} onClose={() => setReplacing(false)} />
    </>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere] text-fg">{children}</dd>
    </>
  );
}

/**
 * The sound and the notification, whatever your sound settings and even on
 * Do not disturb: someone may be in your account.
 */
function useNewDeviceAlert() {
  const qc = useQueryClient();
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.kind !== "newDevice") return;
        void qc.invalidateQueries({ queryKey: ["devices"] });
        playRaw("dropped", 100);
        if (!isTauri() || document.hasFocus()) return;
        void api.requestAttention().catch(() => {});
        void canNotify().then((ok) => {
          if (ok) sendNotification({ title: "A new device signed in to your account", body: "Open selfchat and say whether it was you." });
        });
      }),
    [qc],
  );
}
