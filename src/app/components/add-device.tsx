import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { AnimatePresence, motion } from "motion/react";
import { Camera } from "@selfchat/ui/icons";
import { Button, CodeBlocks, CodeInput, Field, Shimmer, codeChars, collapse, formatCode } from "@selfchat/ui";
import { api, errorMessage, type DeviceOfferStatus } from "../core/api";
import { qk, useAddDevice } from "../core/queries";
import { isMobileDevice } from "../lib/platform";
import { QrScanner, isCodeText } from "./qr-scanner";

/**
 * Settings › Your devices › Add a device. Two ways, whichever is easier:
 * - this device shows a code and QR code; the new device scans it (a phone)
 *   or types it, and the account goes across;
 * - the new device shows its code; type it here, or scan it with this
 *   device's camera on a phone or tablet.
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

  return (
    <div className="mt-3 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4">
      <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:items-start sm:text-left">
        <span className="shrink-0 rounded-xl bg-white p-2">
          {offer?.code ? (
            <QRCodeSVG value={offer.code} size={136} level="M" bgColor="#ffffff" fgColor="#0f1211" title="QR code to add a device" />
          ) : (
            <span className="block size-[136px]" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h3 className="text-[14px] font-medium text-fg">Scan this on the new device</h3>
          <p className="text-[13px] text-muted">
            On the new device, install selfchat and choose <span className="text-fg">Sign in with your phone or computer</span>.
            Scan this QR code, or type the code.
          </p>
          <CodeBlocks code={offer?.code ?? null} size="md" className="self-center sm:self-start" />
          <p className="text-[12.5px] text-faint">
            {offerError ? (
              <span className="text-danger">{offerError}</span>
            ) : offer?.state === "failed" ? (
              <span className="text-danger">{offer.message}</span>
            ) : offer ? (
              <Shimmer>Waiting for the new device. The code works for 10 minutes.</Shimmer>
            ) : (
              <Shimmer>Making a code…</Shimmer>
            )}
          </p>
          {(offerError || offer?.state === "failed") && (
            <Button size="sm" className="self-center sm:self-start" onClick={showCode}>
              Show a new code
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <AnimatePresence initial={false} mode="wait">
          {scanning ? (
            <motion.div key="scan" {...collapse} className="overflow-hidden">
              <p className="mb-3 text-[13px] text-muted">Point your camera at the QR code on the new device.</p>
              <QrScanner
                accept={isCodeText}
                onCode={(text) => void send(text)}
                wrong="That isn't a device code. Scan the one on the new device."
                onCancel={() => setScanning(false)}
              />
            </motion.div>
          ) : (
            <motion.form
              key="type"
              {...collapse}
              className="overflow-hidden"
              onSubmit={(e) => {
                e.preventDefault();
                if (codeChars(code).length === 8) void send(code);
              }}
            >
              <Field
                label="Or the code the new device shows"
                hint="If the new device shows a code instead, type it here."
                error={link.error ? errorMessage(link.error) : undefined}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <CodeInput
                    label="Code from the new device"
                    value={code}
                    onChange={(c) => {
                      setCode(c);
                      link.reset();
                    }}
                    disabled={busy}
                  />
                  <Button variant="primary" type="submit" disabled={codeChars(code).length !== 8 || busy}>
                    {busy ? "Adding…" : "Add"}
                  </Button>
                  {isMobileDevice && (
                    <Button type="button" onClick={() => setScanning(true)} disabled={busy}>
                      <Camera /> Scan its code
                    </Button>
                  )}
                </div>
              </Field>
            </motion.form>
          )}
        </AnimatePresence>
        {busy && <p className="text-[13px] text-faint">Finding the new device and sending your chats. This can take up to a minute.</p>}
      </div>

      <Button variant="ghost" className="self-end" onClick={onClose}>
        Cancel
      </Button>
    </div>
  );
}
