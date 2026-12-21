/**
 * Signing out: removing selfchat from this device, for a forgotten app
 * lock PIN, a computer you're giving away, or just to sign out. There's
 * no server to sign in to, so signing out deletes this device's copy
 * only; your other devices and your recovery words keep the account.
 * Offered in your profile menu, Settings › Your devices and on the lock
 * screen, where it's safe: it gives nothing away, it only removes.
 */
import { Row } from "./settings-ui";
import { useState } from "react";
import { AlertTriangle } from "@selfchat/ui/icons";
import { Button, Checkbox, Dialog } from "@selfchat/ui";
import { useWaysBack } from "./recovery";
import { api, errorMessage } from "../core/api";
import { useAppState, useDevices } from "../core/queries";

export function RemoveDeviceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Sign out of this device"
      description="Removes your account, chats, files and settings from this device only."
    >
      <RemoveDeviceForm onCancel={onClose} onBusy={setBusy} />
    </Dialog>
  );
}

/** What removing means, the confirmation and the button. */
export function RemoveDeviceForm({ onCancel, onBusy }: { onCancel: () => void; onBusy?: (busy: boolean) => void }) {
  const profile = useAppState().data?.profile;
  const others = (useDevices().data ?? []).filter((d) => !d.thisDevice).length;
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // With no way back in, this ends the account for good.
  const ways = useWaysBack();
  const risky = ways.loaded && !ways.any;

  const remove = async () => {
    setBusy(true);
    onBusy?.(true);
    setError(null);
    try {
      await api.removeFromThisDevice();
      try {
        if (profile) localStorage.removeItem("selfchat.tabs." + profile.identityId);
      } catch {
        // Storage may be disabled on this device.
      }
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      onBusy?.(false);
    }
  };

  return (
    <div className="text-left">
      <ul className="mt-1 flex list-disc flex-col gap-1.5 pl-5 text-[13.5px] text-muted">
        <li>
          {others > 0
            ? `Your ${others === 1 ? "other device keeps" : `${others} other devices keep`} everything and takes this one off your account.`
            : "This is your only device. Your recovery words bring your account back."}
        </li>
        <li>To use selfchat here again, sign in with your phone or another computer, or with your recovery words.</li>
        <li>Your app lock PIN goes too.</li>
      </ul>
      {risky && (
        <div className="mt-4 flex gap-2.5 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-3 text-[13px] text-fg">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
          <span>
            This is your only device, and you haven't set up a way back in. If you don't have your recovery words, your account and
            chats are gone for good.
          </span>
        </div>
      )}
      <Row as="label" className="mt-4" title="I have my recovery words or another device with selfchat.">
        <Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} />
      </Row>
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => void remove()} disabled={!sure || busy}>
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </div>
  );
}
