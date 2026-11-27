import { useEffect, useRef, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Camera, Check, Copy, KeyRound, Keyboard, Loader2, Lock, MonitorSmartphone, QrCode } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Button, CodeBlocks, CodeInput, Field, Shimmer, codeChars, formatCode, slide } from "@selfchat/ui";
import { api, errorMessage, type DeviceCodeStatus } from "../core/api";
import { qk, stateQuery } from "../core/queries";
import { QRCodeSVG } from "qrcode.react";
import { WindowFrame } from "../components/window-frame";
import { DocsLink } from "../components/docs-link";
import { QrScanner, isCodeText } from "../components/qr-scanner";
import { isMobileDevice } from "../lib/platform";

export const Route = createFileRoute("/link")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (state.profile) throw redirect({ to: "/direct" });
  },
  component: LinkScreen,
});

/**
 * How this device gets the code (every way works on every device; a
 * computer scans with its webcam):
 * - "scan": scan the QR code your other device shows (Settings › Your
 *   devices › Add a device). The first choice on phones and tablets.
 * - "type": type the code your other device shows.
 * - "show": this device shows a code for your other device to type or scan.
 *   The first choice on computers.
 */
type Way = "scan" | "type" | "show";

/**
 * "Sign in with your phone or computer": this device and one that has your
 * account share a code, and everything comes across.
 */
function LinkScreen() {
  const [way, setWay] = useState<Way>(isMobileDevice ? "scan" : "show");
  const [status, setStatus] = useState<DeviceCodeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A code from the other device (scanned or typed) that this one listens under.
  const [theirs, setTheirs] = useState<string | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const shown = useRef(false);

  const start = async (code?: string) => {
    setError(null);
    try {
      setStatus(await api.startDeviceCode(code));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  // Showing a code: make one the first time.
  useEffect(() => {
    if (way !== "show" || shown.current) return;
    shown.current = true;
    void start();
  }, [way]);

  useEffect(() => {
    const t = setInterval(async () => {
      try {
        const s = await api.deviceCodeStatus();
        setStatus(s);
        if (s.state === "done") {
          clearInterval(t);
          await qc.invalidateQueries({ queryKey: qk.state });
          setTimeout(() => void navigate({ to: "/direct" }), 900);
        }
      } catch {
        // Keep polling.
      }
    }, 800);
    return () => clearInterval(t);
  }, [navigate, qc]);

  const leave = async (to: "/welcome" | "/restore") => {
    await api.cancelDeviceCode();
    await navigate({ to });
  };

  /** The other device's code, scanned or typed: wait under it. */
  const takeTheirs = async (code: string) => {
    const c = formatCode(code);
    setTheirs(c);
    shown.current = false;
    await start(c);
  };

  /** Back to choosing how, from waiting under their code. */
  const switchTo = async (to: Way) => {
    if (theirs) {
      setTheirs(null);
      setStatus(null);
      await api.cancelDeviceCode().catch(() => {});
    }
    if (to === "show") shown.current = false;
    setError(null);
    setWay(to);
  };

  const state = status?.state ?? "waiting";
  // Waiting under a code from the other device, rather than choosing how.
  const joining = theirs !== null && way !== "show";

  return (
    <WindowFrame>
      <div className="flex flex-1 justify-center overflow-y-auto p-6 sm:p-8">
        <div className="flex w-full max-w-xl flex-col gap-6 sm:my-auto">
          <button
            type="button"
            onClick={() => void leave("/welcome")}
            className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-fg"
          >
            <ArrowLeft className="size-4" /> Back
          </button>

          <AnimatePresence mode="wait" initial={false}>
            {state === "done" ? (
              <motion.div key="done" {...slide} className="flex flex-col items-start gap-3">
                <span className="grid size-12 place-items-center rounded-2xl bg-accent/15 text-accent">
                  <Check className="size-6" />
                </span>
                <h1 className="font-display text-3xl font-semibold tracking-tight">You're all set</h1>
                <p className="text-muted">Your friends, chats and history are on this device now.</p>
              </motion.div>
            ) : joining ? (
              <motion.div key="joining" {...slide} className="flex flex-col gap-6">
                <div>
                  <h1 className="font-display text-3xl font-semibold tracking-tight">Connecting to your other device</h1>
                  <p className="mt-2 text-muted">Keep the code showing on your other device until your chats arrive.</p>
                </div>
                <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-surface px-6 py-8">
                  <CodeBlocks code={theirs} />
                  <p className="flex items-center gap-2 text-center text-[13px] text-muted">
                    {state === "receiving" ? (
                      <>
                        <Loader2 className="size-3.5 animate-spin" /> Receiving your chats…
                      </>
                    ) : state === "failed" || error ? (
                      <span className="text-danger">{error ?? status?.message ?? "That didn't work."}</span>
                    ) : (
                      <Shimmer>Waiting for your other device to find this one…</Shimmer>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void switchTo(isMobileDevice ? "scan" : "type")}>
                    {isMobileDevice ? <Camera /> : <Keyboard />} {state === "failed" || error ? "Try again" : "Use another code"}
                  </Button>
                </div>
              </motion.div>
            ) : (
              <motion.div key={way} {...slide} className="flex flex-col gap-6">
                <div>
                  <h1 className="font-display text-3xl font-semibold tracking-tight">Add this device to your account</h1>
                  <p className="mt-2 text-muted">
                    On a device where you already use selfchat, open{" "}
                    <span className="text-fg">Settings → Your devices → Add a device</span>.{" "}
                    {way === "scan"
                      ? "Then scan the QR code it shows."
                      : way === "type"
                        ? "Then type the code it shows."
                        : "Then type this code there, or scan it."}
                  </p>
                  <DocsLink path="devices" className="mt-2" />
                </div>

                {way === "scan" && (
                  <div className="rounded-2xl border border-line bg-surface px-4 py-5">
                    <QrScanner
                      accept={isCodeText}
                      onCode={(text) => void takeTheirs(text)}
                      wrong="That isn't a device code. Scan the one in Settings › Your devices."
                    />
                  </div>
                )}

                {way === "type" && <TypeTheirCode onCode={(c) => void takeTheirs(c)} />}

                {way === "show" && (
                  <div className="flex flex-col items-center gap-4 rounded-2xl border border-line bg-surface px-6 py-8">
                    {status?.code ? (
                      <div className="flex flex-col items-center gap-3">
                        <CodeBlocks code={status.code} />
                        <CopyCode code={status.code} />
                      </div>
                    ) : (
                      <Loader2 className="size-8 animate-spin text-muted" />
                    )}
                    {status?.code && (
                      <figure className="flex flex-col items-center gap-1.5">
                        {/* The same code, for a phone to scan instead of typing it. */}
                        <span className="rounded-xl bg-white p-2">
                          <QRCodeSVG value={status.code} size={112} level="M" bgColor="#ffffff" fgColor="#0f1211" title={`Device code ${status.code}`} />
                        </span>
                        <figcaption className="text-[12px] text-faint">Or scan it with your phone</figcaption>
                      </figure>
                    )}
                    <p className="flex items-center gap-2 text-center text-[13px] text-muted">
                      {state === "receiving" ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" /> Receiving your chats…
                        </>
                      ) : state === "failed" ? (
                        <span className="text-danger">{status?.message ?? "That didn't work."}</span>
                      ) : (
                        <>
                          <MonitorSmartphone className="size-3.5 shrink-0" />
                          <Shimmer>Waiting for your other device. The code works for 10 minutes.</Shimmer>
                        </>
                      )}
                    </p>
                    {(state === "failed" || error) && (
                      <div className="flex items-center gap-3">
                        {error && <p className="text-[13px] text-danger">{error}</p>}
                        <Button onClick={() => void start()}>Get a new code</Button>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {way !== "scan" && (
                    <Button variant="ghost" onClick={() => void switchTo("scan")}>
                      <Camera /> Scan a QR code instead
                    </Button>
                  )}
                  {way !== "type" && (
                    <Button variant="ghost" onClick={() => void switchTo("type")}>
                      <Keyboard /> Type a code instead
                    </Button>
                  )}
                  {way !== "show" && (
                    <Button variant="ghost" onClick={() => void switchTo("show")}>
                      <QrCode /> Show a code on this device instead
                    </Button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {state !== "done" && (
            <>
              <div className="border-t border-line pt-5">
                <p className="text-[13px] text-muted">No other device to hand?</p>
                <Button className="mt-2" variant="ghost" onClick={() => void leave("/restore")}>
                  <KeyRound /> Use your recovery words instead
                </Button>
              </div>

              <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
                <Lock className="size-3.5 shrink-0" /> Everything is sent straight between your devices, encrypted with the code.
              </p>
            </>
          )}
        </div>
      </div>
    </WindowFrame>
  );
}

/** Typing the code your other device shows. */
function TypeTheirCode({ onCode }: { onCode: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form
      className="rounded-2xl border border-line bg-surface px-4 py-5 sm:px-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (codeChars(code).length === 8) onCode(code);
      }}
    >
      <Field label="Code from your other device">
        <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
          <CodeInput autoFocus label="Code from your other device" value={code} onChange={setCode} />
          <Button variant="primary" type="submit" disabled={codeChars(code).length !== 8}>
            Continue
          </Button>
        </div>
      </Field>
    </form>
  );
}

/** Copies the code, and says so for a moment. */
function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label="Copy the code"
      data-tooltip={copied ? undefined : "Copy the code"}
      onClick={async () => {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
    </Button>
  );
}
