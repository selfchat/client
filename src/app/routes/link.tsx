import { useEffect, useRef, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, KeyRound, Loader2, Lock, MonitorSmartphone } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Button, slide } from "@selfchat/ui";
import { api, errorMessage, type DeviceCodeStatus } from "../core/api";
import { qk, stateQuery } from "../core/queries";
import { QRCodeSVG } from "qrcode.react";
import { WindowFrame } from "../components/window-frame";
import { DocsLink } from "../components/docs-link";

export const Route = createFileRoute("/link")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (state.profile) throw redirect({ to: "/direct" });
  },
  component: LinkScreen,
});

/**
 * "Sign in with your phone or computer": this device shows a code; you type it on a
 * device that has your account, and everything comes across.
 */
function LinkScreen() {
  const [status, setStatus] = useState<DeviceCodeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const started = useRef(false);

  const start = async () => {
    setError(null);
    try {
      setStatus(await api.startDeviceCode());
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, []);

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

  const state = status?.state ?? "waiting";

  return (
    <WindowFrame>
      <div className="flex flex-1 justify-center overflow-y-auto p-8">
        <div className="my-auto flex w-full max-w-xl flex-col gap-6">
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
          ) : (
            <motion.div key="waiting" {...slide} className="flex flex-col gap-6">
              <div>
                <h1 className="font-display text-3xl font-semibold tracking-tight">Add this device to your account</h1>
                <p className="mt-2 text-muted">
                  On a device where you already use selfchat, open{" "}
                  <span className="text-fg">Settings → Your devices → Add a device</span> and type this code, or scan it.
                </p>
                <DocsLink path="devices" className="mt-2" />
              </div>

              <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-surface px-6 py-8">
                {status?.code ? (
                  <div className="flex items-center gap-3">
                    <div className="font-mono text-[44px] leading-none font-semibold tracking-[0.12em] select-all">
                      {status.code}
                    </div>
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
                <p className="flex items-center gap-2 text-[13px] text-muted">
                  {state === "receiving" ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" /> Receiving your chats…
                    </>
                  ) : state === "failed" ? (
                    <span className="text-danger">{status?.message ?? "That didn't work."}</span>
                  ) : (
                    <>
                      <MonitorSmartphone className="size-3.5" /> Waiting for your other device. The code works for 10
                      minutes.
                    </>
                  )}
                </p>
              </div>

              {(state === "failed" || error) && (
                <div className="flex items-center gap-3">
                  {error && <p className="text-[13px] text-danger">{error}</p>}
                  <Button onClick={() => void start()}>Get a new code</Button>
                </div>
              )}

              <div className="border-t border-line pt-5">
                <p className="text-[13px] text-muted">No other device to hand?</p>
                <Button className="mt-2" variant="ghost" onClick={() => void leave("/restore")}>
                  <KeyRound /> Use your recovery words instead
                </Button>
              </div>

              <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
                <Lock className="size-3.5" /> Everything is sent straight between your devices, encrypted with this
                code.
              </p>
            </motion.div>
          )}
          </AnimatePresence>
        </div>
      </div>
    </WindowFrame>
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
