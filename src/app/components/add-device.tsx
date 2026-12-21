import { SettingsField as Field } from "./settings-ui";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DeviceCode, DeviceFailure } from "./device-code";
import { AnimatePresence, motion } from "motion/react";
import { Camera } from "@selfchat/ui/icons";
import { Button, CodeInput, Shimmer, codeChars, slide, formatCode } from "@selfchat/ui";
import { api, errorMessage, type DeviceOfferStatus } from "../core/api";
import { qk, useAddDevice } from "../core/queries";
import { QrScanner, isCodeText } from "./qr-scanner";

/**
 * Settings › Your devices › Add a device. Two ways, whichever is easier:
 * - this device shows a code and QR code; the new device scans it (a phone)
 *   or types it, and the account goes across;
 * - the new device shows its code; type it here, or scan it with this
 *   device's camera (a phone's, or a computer's webcam).
 */
export function AddDevicePanel({ onAdded, onClose }: { onAdded: (name: string) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const link = useAddDevice();
  const [offer, setOffer] = useState<DeviceOfferStatus | null>(null);
  const [offerError, setOfferError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);

  const showCode = () => {
    setOfferError(null);
    setOffer(null);
    api.offerDeviceCode().then(setOffer, (e) => setOfferError(errorMessage(e)));
  };

  // Show a code straight away, and stop showing it when the panel closes.
  useEffect(() => {
    showCode();
    return () => void api.cancelDeviceOffer().catch(() => {});
  }, []);

  // Until a new device scans it.
  useEffect(() => {
    if (offer?.state !== "waiting") return;
    const t = setInterval(async () => {
      try {
        const s = await api.deviceOfferStatus();
        if (s.state === "done") {
          void qc.invalidateQueries({ queryKey: ["devices"] });
          void qc.invalidateQueries({ queryKey: qk.chats });
          onAdded(s.name ?? "your new device");
        } else if (s.state !== "idle") setOffer(s);
      } catch {
        // Keep checking.
      }
    }, 1000);
    return () => clearInterval(t);
  }, [offer?.state, onAdded, qc]);

  const send = async (typed: string) => {
    setScanning(false);
    try {
      onAdded(await link.mutateAsync(formatCode(typed)));
    } catch {
      // Shown below.
    }
  };

  const busy = link.isPending;

  const failed = offerError !== null || offer?.state === "failed" || link.isError;

  return (
    <AnimatePresence mode="wait" initial={false}>
      {busy ? (
        <motion.div key="sending" {...slide} role="status" className="py-6 text-center text-[13px] text-muted">
          <Shimmer>Finding the new device and sending your chats. This can take up to a minute.</Shimmer>
        </motion.div>
      ) : failed ? (
        <motion.div key="failed" {...slide} className="flex flex-col items-center gap-4">
          <DeviceFailure message={link.error ? errorMessage(link.error) : offerError ?? offer?.message ?? null} />
          <Button variant="primary" onClick={() => {
            link.reset();
            setCode("");
            setScanning(false);
            showCode();
          }}>Try again</Button>
        </motion.div>
      ) : scanning ? (
        <motion.div key="scan" {...slide}>
          <p className="mb-3 text-[13px] text-muted">Point your camera at the QR code on the new device.</p>
          <QrScanner accept={isCodeText} onCode={(text) => void send(text)}
            wrong="That isn't a device code. Scan the one on the new device." onCancel={() => setScanning(false)} />
        </motion.div>
      ) : (
        <motion.form key="code" {...slide} className="flex flex-col gap-4" onSubmit={(event) => {
          event.preventDefault();
          if (codeChars(code).length === 8) void send(code);
        }}>
          <p className="text-[14px] text-muted">
            On the new device, choose <span className="text-fg">“Sign in with your phone or computer”</span> in selfchat, then scan or type this code.
          </p>
          <DeviceCode code={offer?.code ?? null} waiting="Waiting for the new device…" />
          <Field label="Type the code the new device shows instead">
            <div className="flex flex-wrap items-center justify-center gap-2">
              <CodeInput label="Code from the new device" value={code} onChange={setCode} />
              <Button type="submit" disabled={codeChars(code).length !== 8}>Add</Button>
            </div>
          </Field>
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setScanning(true)}><Camera /> Scan its code</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </motion.form>
      )}
    </AnimatePresence>
  );
}
