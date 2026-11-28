/**
 * Asking before something that can't easily be undone: a title, one
 * sentence, Cancel and the action. Instead of the browser's confirm box,
 * which looks like nothing else in the app (and does nothing on some
 * platforms).
 */
import { useState, type ReactNode } from "react";
import { Button, Dialog } from "@selfchat/ui";
import { errorMessage } from "../core/api";

export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  action,
  danger,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  /** The button's words: a verb, like "Remove". */
  action: string;
  danger?: boolean;
  /** Closes the dialog when it finishes; an error stays in the dialog. */
  onConfirm: () => Promise<unknown> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={title} description={description}>
      {error && <p className="mb-3 text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button
          variant={danger ? "danger" : "primary"}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onConfirm();
              setBusy(false);
              onClose();
            } catch (e) {
              setBusy(false);
              setError(errorMessage(e));
            }
          }}
        >
          {action}
        </Button>
      </div>
    </Dialog>
  );
}
