/**
 * The app lock: asks for your PIN (or Windows Hello) when selfchat opens,
 * and again after you've been away for the time you chose. It keeps
 * people who use your computer out of your chats.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Fingerprint, Lock } from "lucide-react";
import { Avatar, Button, LogoMark, fade, pop, useFocusTrap } from "@selfchat/ui";
import { create } from "zustand";
import { api, errorMessage } from "../core/api";
import { useAppState } from "../core/queries";

const useLock = create<{ locked: boolean | null }>(() => ({ locked: null }));

/** Locks the app now (from Settings or the tray). */
export function lockNow() {
  useLock.setState({ locked: true });
}

/** Decides when to lock and shows the lock screen. Mount once. */
export function AppLockGate() {
  const locked = useLock((s) => s.locked);
  const lastActive = useRef(Date.now());

  // Locked from the start when a PIN is set.
  useEffect(() => {
    void api
      .appLock()
      .then((l) => useLock.setState({ locked: l.on }))
      .catch(() => useLock.setState({ locked: false }));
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
          if (Date.now() - lastActive.current > l.afterMin * 60_000) useLock.setState({ locked: true });
        })
        .catch(() => {});
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, active));
      clearInterval(timer);
    };
  }, []);

  return <AnimatePresence>{locked && <LockScreen key="lock" onUnlock={() => useLock.setState({ locked: false })} />}</AnimatePresence>;
}

function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const profile = useAppState().data?.profile;
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hello, setHello] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box, true);

  const askHello = async () => {
    setBusy(true);
    try {
      if (await api.helloVerify()) onUnlock();
    } finally {
      setBusy(false);
    }
  };

  // Offer Windows Hello at once when it's on and available.
  useEffect(() => {
    void Promise.all([api.appLock(), api.helloAvailable()]).then(([l, ok]) => {
      const use = l.hello && ok;
      setHello(use);
      if (use) void askHello();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    setBusy(true);
    setError(null);
    try {
      if (await api.checkAppLockPin(pin)) onUnlock();
      else {
        setError("That PIN isn't right.");
        setPin("");
      }
    } catch (err) {
      setError(errorMessage(err));
      setPin("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div {...fade} className="fixed inset-0 z-[90] flex items-center justify-center bg-ground">
      <motion.div ref={box} {...pop} role="dialog" aria-modal="true" aria-label="selfchat is locked" className="flex w-full max-w-xs flex-col items-center text-center">
        {profile ? (
          <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="xl" />
        ) : (
          <LogoMark className="size-14" />
        )}
        <h1 className="mt-4 flex items-center gap-2 font-display text-xl font-semibold tracking-tight">
          <Lock className="size-4 text-faint" /> selfchat is locked
        </h1>
        <form onSubmit={submit} className="mt-5 flex w-full flex-col gap-3">
          <input
            autoFocus
            inputMode="numeric"
            autoComplete="off"
            type="password"
            aria-label="PIN"
            placeholder="Enter your PIN"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 12))}
            className="h-11 rounded-xl border border-line bg-surface px-4 text-center font-mono text-lg tracking-[0.3em] text-fg outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-faint focus:border-line-strong"
          />
          <AnimatePresence initial={false}>
            {error && (
              <motion.p key="error" {...fade} role="alert" className="text-[13px] text-danger">
                {error}
              </motion.p>
            )}
          </AnimatePresence>
          <Button variant="primary" type="submit" disabled={!pin || busy}>
            Unlock
          </Button>
          {hello && (
            <Button variant="ghost" type="button" onClick={() => void askHello()} disabled={busy}>
              <Fingerprint /> Use Windows Hello
            </Button>
          )}
        </form>
        <p className="mt-6 text-[12px] text-faint">Forgot your PIN? Remove selfchat from this computer, then add it again from another of your devices, or restore with your recovery words.</p>
      </motion.div>
    </motion.div>
  );
}
