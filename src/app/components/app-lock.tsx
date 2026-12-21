/**
 * The app lock: asks for your PIN (or the computer's own unlock: Windows
 * Hello, Touch ID or the system password) when selfchat opens,
 * after the time away you chose, and when this device's network changes.
 * It keeps people who use your computer out of your chats.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import { Fingerprint, Lock, Wifi } from "@selfchat/ui/icons";
import { Avatar, Button, Wordmark, cn, collapse, fade, pop, spring, useFocusTrap } from "@selfchat/ui";
import { create } from "zustand";
import { api, errorMessage } from "../core/api";
import { deviceWord } from "../lib/platform";
import { RemoveDeviceForm } from "./remove-device";
import { useAppState, useNetworkStatus } from "../core/queries";

type Reason = "start" | "away" | "network" | "manual";

/** The Settings row's detail for the computer's own unlock, by its name. */
export function systemUnlockDetail(name: string): string {
  if (name === "Windows Hello") return "Unlock with your face, fingerprint or Windows PIN instead of typing.";
  if (name === "Touch ID") return "Unlock with your fingerprint instead of typing.";
  return `Unlock with ${name} instead of selfchat's PIN.`;
}

const useLock = create<{ locked: Reason | null; ready: boolean }>(() => ({ locked: null, ready: false }));

/** Locks the app now (from Settings). */
export function lockNow() {
  useLock.setState({ locked: "manual" });
}

/** Decides when to lock and shows the lock screen. Mount once. */
export function AppLockGate() {
  const locked = useLock((s) => s.locked);
  const lastActive = useRef(Date.now());
  const networkId = useNetworkStatus().data?.networkId ?? "";
  const lastNetwork = useRef("");

  // Locked from the start when a PIN is set.
  useEffect(() => {
    void api
      .appLock()
      .then((l) => useLock.setState({ locked: l.on ? "start" : null, ready: true }))
      .catch(() => useLock.setState({ ready: true }));
  }, []);

  // Locks again after the chosen time away.
  useEffect(() => {
    const active = () => (lastActive.current = Date.now());
    const events = ["pointerdown", "keydown", "wheel", "mousemove"] as const;
    events.forEach((e) => window.addEventListener(e, active, { passive: true }));
    const timer = setInterval(() => {
      void api
        .appLock()
        .then((l) => {
          if (!l.on || l.afterMin === 0 || useLock.getState().locked) return;
          if (Date.now() - lastActive.current > l.afterMin * 60_000) useLock.setState({ locked: "away" });
        })
        .catch(() => {});
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, active));
      clearInterval(timer);
    };
  }, []);

  // Locks when the network changes (another Wi-Fi, a VPN, another place).
  useEffect(() => {
    if (!networkId) return;
    const before = lastNetwork.current;
    lastNetwork.current = networkId;
    if (!before || before === networkId) return;
    void api
      .appLock()
      .then((l) => {
        if (l.on && l.onNetworkChange && !useLock.getState().locked) useLock.setState({ locked: "network" });
      })
      .catch(() => {});
  }, [networkId]);

  return (
    <AnimatePresence>
      {locked && <LockScreen key="lock" reason={locked} onUnlock={() => useLock.setState({ locked: null })} />}
    </AnimatePresence>
  );
}

const REASON_TEXT: Record<Reason, string | null> = {
  start: null,
  away: "Locked after you were away.",
  network: `Locked because this ${deviceWord}'s network changed.`,
  manual: null,
};

function LockScreen({ reason, onUnlock }: { reason: Reason; onUnlock: () => void }) {
  const profile = useAppState().data?.profile;
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The computer's own unlock, when it's on and this computer has one.
  const [system, setSystem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState<"info" | "remove" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shake = useAnimationControls();
  useFocusTrap(box, true);

  const askSystem = async () => {
    setBusy(true);
    try {
      if (await api.systemUnlockVerify()) onUnlock();
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  // Offer the computer's own unlock at once when it's on and available.
  useEffect(() => {
    void Promise.all([api.appLock(), api.systemUnlock()]).then(([l, name]) => {
      const use = l.hello && name ? name : null;
      setSystem(use);
      if (use) void askSystem();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await api.checkAppLockPin(pin)) return onUnlock();
      setError("That PIN isn't right.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
    setPin("");
    void shake.start({ x: [0, -10, 10, -7, 7, -3, 0], transition: { duration: 0.35 } });
    input.current?.focus();
  };

  const color = profile?.color ?? "#c8f542";
  const dots = Math.max(4, pin.length);
  const why = REASON_TEXT[reason];
  return (
    <motion.div {...fade} className="fixed inset-0 z-[90] flex flex-col overflow-hidden bg-ground">
      {/* A soft glow in your colour behind everything. */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 size-[720px] -translate-x-1/2 -translate-y-[58%] rounded-full opacity-[0.18] blur-3xl"
        style={{ background: `radial-gradient(circle, ${color}, transparent 65%)` }}
      />
      <div className="relative flex items-center justify-between px-8 pt-6">
        <Wordmark className="h-6 opacity-80" />
        <span className="flex items-center gap-1.5 text-[12.5px] text-faint">
          <Lock className="size-3.5" /> Locked
        </span>
      </div>

      <div className="relative flex flex-1 items-center justify-center p-6">
        <motion.div ref={box} {...pop} role="dialog" aria-modal="true" aria-label="selfchat is locked" className="flex w-full max-w-[340px] flex-col items-center text-center">
          <div className="rounded-[34px] p-1.5" style={{ boxShadow: `0 0 0 2px color-mix(in oklab, ${color} 55%, transparent)` }}>
            {profile && <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="xl" />}
          </div>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight">
            {profile ? `Welcome back, ${profile.name}` : "Welcome back"}
          </h1>
          <p className="mt-1 text-[13.5px] text-muted">Enter your PIN to open selfchat.</p>
          <AnimatePresence initial={false}>
            {why && (
              <motion.p key="why" {...collapse} className="overflow-hidden">
                <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 text-[12px] text-muted">
                  {reason === "network" && <Wifi className="size-3.5" />} {why}
                </span>
              </motion.p>
            )}
          </AnimatePresence>

          <form onSubmit={submit} className="mt-7 flex w-full flex-col items-center gap-4">
            {/* The real field is invisible; the dots show how much you've typed. */}
            <motion.label animate={shake} className="relative flex cursor-text items-center justify-center gap-3 py-2" aria-label="PIN">
              <input
                ref={input}
                autoFocus
                inputMode="numeric"
                autoComplete="off"
                type="password"
                aria-label="PIN"
                aria-invalid={!!error}
                value={pin}
                onChange={(e) => {
                  setError(null);
                  setPin(e.target.value.replace(/\D/g, "").slice(0, 12));
                }}
                className="absolute inset-0 opacity-0"
              />
              {Array.from({ length: dots }, (_, i) => (
                <motion.span
                  key={i}
                  initial={false}
                  animate={{ scale: i < pin.length ? 1 : 0.75 }}
                  transition={spring.snappy}
                  className={cn(
                    "size-3.5 rounded-full border-2",
                    error ? "border-danger" : i < pin.length ? "border-transparent" : "border-line-strong",
                  )}
                  style={i < pin.length && !error ? { background: color } : undefined}
                />
              ))}
            </motion.label>
            <div className="h-5">
              <AnimatePresence>
                {error && (
                  <motion.p key="error" {...fade} role="alert" className="text-[13px] text-danger">
                    {error}
                  </motion.p>
                )}
              </AnimatePresence>
            </div>
            <Button variant="primary" size="lg" type="submit" className="w-full" disabled={pin.length < 4 || busy}>
              Unlock
            </Button>
            {system && (
              <Button variant="secondary" size="lg" type="button" className="w-full" onClick={() => void askSystem()} disabled={busy}>
                <Fingerprint /> Use {system}
              </Button>
            )}
          </form>

          <button type="button" onClick={() => setHelp((h) => (h ? null : "info"))} className="mt-6 text-[12.5px] text-muted hover:text-fg">
            Forgot your PIN?
          </button>
          <AnimatePresence initial={false} mode="wait">
            {help === "info" && (
              <motion.div key="help" {...collapse} className="overflow-hidden text-[12.5px] leading-relaxed text-faint">
                <p className="mt-2">
                  Remove selfchat from this {deviceWord}, then sign in again with your phone or another computer, or with your
                  recovery words. Your chats come back.
                </p>
                <Button variant="danger" size="sm" className="mt-3" onClick={() => setHelp("remove")}>
                  Remove selfchat from this {deviceWord}
                </Button>
              </motion.div>
            )}
            {help === "remove" && (
              <motion.div key="remove" {...collapse} className="w-full overflow-hidden">
                <div className="mt-3 rounded-2xl border border-line bg-surface px-4 py-4 shadow-pane">
                  <RemoveDeviceForm onCancel={() => setHelp(null)} />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </div>
    </motion.div>
  );
}
