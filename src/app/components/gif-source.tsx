/**
 * Where GIFs are searched when no mailbox server can: one choice, for
 * Settings › Files and the GIF picker's "Turn on GIFs" step. A mailbox
 * server of yours (or a friend's that shares GIF search) always searches
 * first; this says what happens without one.
 */
import { settingsDetail, settingsLine } from "./settings-ui";
import { ServerVersion } from "./server-version";
import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Button, Input, cn, collapse } from "@selfchat/ui";
import { api, errorMessage, type Settings } from "../core/api";
import type { GifKeyService } from "../core/bindings";
import { useAppState, useUpdateSettings } from "../core/queries";
import { ExternalLink } from "./docs-link";
import { GIF_HEADS_UP, GIF_RELAY_DETAIL, useGifStatus } from "./gif-button";

/** What searches GIFs when no mailbox server can. */
export type GifSource = "relay" | "ownRelay" | "key" | "off";

/** The choice the settings make now. */
export function gifSource(s: Settings): GifSource {
  if (s.gifsSearch !== "mailbox") return "key";
  if (s.gifRelay === "own") return "ownRelay";
  return s.gifRelay === "selfchat" ? "relay" : "off";
}

/** The settings for a choice. Your mailbox server stays first in every one. */
function settingsFor(s: Settings, source: GifSource): Settings {
  switch (source) {
    case "relay":
      return { ...s, gifRelay: "selfchat", gifsSearch: "mailbox" };
    case "ownRelay":
      return { ...s, gifRelay: "own", gifsSearch: "mailbox" };
    case "key":
      return { ...s, gifRelay: "none", gifsSearch: "mailboxFirst" };
    case "off":
      return { ...s, gifRelay: "none", gifsSearch: "mailbox" };
  }
}

const GIF_SERVICES = [
  { value: "klipy", label: "KLIPY", where: "https://partner.klipy.com" },
  { value: "giphy", label: "GIPHY", where: "https://developers.giphy.com" },
] as const;

/** Whether your mailbox server (or a friend's) searches GIFs now, in a sentence. */
export function useServerSearches(): { searches: boolean; text: string } {
  const status = useGifStatus().data;
  if (status?.route === "own") return { searches: true, text: "Your mailbox server searches GIFs for you first." };
  if (status?.route === "friend")
    return { searches: true, text: `${status.friend ?? "A friend"}'s mailbox server searches GIFs for you first.` };
  return {
    searches: false,
    text: "None of your mailbox servers searches GIFs. One can, with its own key: give it one on its page in Settings › Mailbox.",
  };
}

/** The four choices, each a row you pick; the one picked opens what it needs. */
export function GifSourceChoice({ className }: { className?: string }) {
  const qc = useQueryClient();
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  const status = useGifStatus().data;
  const [error, setError] = useState<string | null>(null);
  // Your own relay, picked before its address is in.
  const [pending, setPending] = useState<GifSource | null>(null);
  if (!settings) return null;
  const current = gifSource(settings);
  const choose = async (source: GifSource) => {
    setError(null);
    // Your own relay needs its address first; one given before is used again.
    if (source === "ownRelay" && !settings.gifRelayAddress) {
      setPending("ownRelay");
      return;
    }
    setPending(null);
    try {
      await update.mutateAsync(settingsFor(settings, source));
      await qc.invalidateQueries({ queryKey: ["gifStatus"] });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const shown = pending ?? current;
  const options: { value: GifSource; title: string; detail: string }[] = [
    {
      value: "relay",
      title: "selfchat's GIF relay",
      detail: status && !status.selfchatRelay ? "Isn't running yet. Until it is, pick another way." : GIF_RELAY_DETAIL,
    },
    { value: "ownRelay", title: "Your own GIF relay", detail: "One you run yourself, by its address. The same privacy as selfchat's." },
    {
      value: "key",
      title: "Your own GIF key",
      detail: "A free KLIPY or GIPHY key on this device, searching straight from here.",
    },
    { value: "off", title: "Off", detail: "GIFs are searched only when a mailbox server can." },
  ];
  return (
    <div role="radiogroup" aria-label="When no mailbox server can search GIFs" className={cn("flex flex-col", className)}>
      {options.map((o) => {
        const on = shown === o.value;
        return (
          <Fragment key={o.value}>
            <button
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => void choose(o.value)}
              className={cn(settingsLine, "flex items-center gap-3 text-left")}
            >
              <span
                aria-hidden
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                  on ? "border-volt bg-volt" : "border-line-strong",
                )}
              >
                {on && <span className="size-1.5 rounded-full bg-on-volt" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{o.title}</span>
                <span className={cn(settingsDetail, "block")}>{o.detail}</span>
              </span>
            </button>
            <AnimatePresence initial={false}>
              {on && o.value === "ownRelay" && (
                <motion.div key="own-relay" {...collapse} className="overflow-hidden">
                  <OwnRelay
                    saved={settings.gifRelayAddress}
                    onSaved={() => {
                      setPending(null);
                      void choose("ownRelay");
                    }}
                    onCancel={() => setPending(null)}
                  />
                </motion.div>
              )}
              {on && o.value === "key" && (
                <motion.div key="own-key" {...collapse} className="overflow-hidden">
                  <OwnKeys />
                </motion.div>
              )}
            </AnimatePresence>
          </Fragment>
        );
      })}
      {error && <p className="py-2 text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}

/** Your own GIF relay's address, checked before it's saved. */
export function OwnRelay({ saved, onSaved, onCancel }: { saved: string | null; onSaved: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(!saved);
  const [address, setAddress] = useState(saved ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.setOwnGifRelay(address);
      await qc.invalidateQueries({ queryKey: ["state"] });
      await qc.invalidateQueries({ queryKey: ["gifStatus"] });
      setEditing(false);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!editing && saved) {
    return (
      <div className="border-b border-line pb-3 pl-7">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-muted">{saved}</span>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Change
          </Button>
        </div>
        <RelayVersion address={saved} />
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-2 border-b border-line pb-3 pl-7"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          autoComplete="off"
          spellCheck={false}
          placeholder="Your GIF relay's address"
          aria-label="Your GIF relay's address"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          className="h-8 flex-1 font-mono"
        />
        <Button
          size="sm"
          variant="ghost"
          type="button"
          onClick={() => {
            setError(null);
            if (saved) setEditing(false);
            else onCancel();
          }}
        >
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={busy || !address.trim()}>
          {busy ? "Checking…" : "Save"}
        </Button>
      </div>
      <p className="text-[12.5px] text-faint">
        On the server, <code className="rounded bg-surface-2 px-1 font-mono text-[12px] text-fg">selfchat-gif-relay address</code> prints it.
        selfchat checks it answers before saving.
      </p>
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
    </form>
  );
}

/** Which version your own GIF relay runs, and whether a newer one is out. */
function RelayVersion({ address }: { address: string }) {
  const version = useQuery({ queryKey: ["gifRelayVersion", address], queryFn: () => api.gifRelayVersion(), staleTime: 10 * 60_000, retry: false });
  // Until it's chosen there's no version to show.
  if (version.isSuccess && !version.data) return null;
  return (
    <div className="text-[12.5px] text-faint">
      {version.isPending ? "Checking its version…" : version.data ? <ServerVersion status={version.data} name="selfchat-gif-relay" update="Update it where it runs." guide="run-a-gif-relay#update-it" /> : errorMessage(version.error)}
    </div>
  );
}

/** Your own KLIPY and GIPHY keys, kept on this device only. With both, searches ask both. */
function OwnKeys() {
  const qc = useQueryClient();
  const have = useQuery({ queryKey: ["gifKeyServices"], queryFn: () => api.gifKeyServices() }).data ?? [];
  const [adding, setAdding] = useState<GifKeyService | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["gifKeyServices"] });
    void qc.invalidateQueries({ queryKey: ["gifStatus"] });
  };
  const save = async (service: GifKeyService) => {
    setBusy(true);
    setError(null);
    try {
      await api.setGifKey(service, key);
      setKey("");
      setAdding(null);
      done();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-b border-line pb-3 pl-7">
      {/* What a key on one device means, before anyone adds one. */}
      <p className="rounded-lg bg-surface-2 px-3 py-2 text-[12.5px] leading-relaxed text-muted">
        Only on this device: your other phones and computers search another way until you add a key there too. GIFs you send still
        reach everyone, on every device. {GIF_HEADS_UP}
      </p>
      {GIF_SERVICES.map((x) => {
        const on = have.includes(x.value);
        return (
          <Fragment key={x.value}>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-[13.5px]">
                {x.label} key
                <span className="text-muted">{on ? " (added)" : ""}</span>
              </span>
              {on ? (
                <Button size="sm" variant="ghost" onClick={() => void api.removeGifKey(x.value).then(done, (e) => setError(errorMessage(e)))}>
                  Remove
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setKey("");
                    setError(null);
                    setAdding((a: GifKeyService | null) => (a === x.value ? null : x.value));
                  }}
                >
                  {adding === x.value ? "Cancel" : "Add key"}
                </Button>
              )}
            </div>
            <AnimatePresence initial={false}>
              {!on && adding === x.value && (
                <motion.div key={`gif-key-${x.value}`} {...collapse} className="overflow-hidden">
                  <form
                    className="flex flex-col gap-2 pb-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void save(x.value);
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={`Your ${x.label} API key`}
                        aria-label={`Your ${x.label} API key`}
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        className="h-8 flex-1"
                      />
                      <Button size="sm" variant="primary" type="submit" disabled={busy || !key.trim()}>
                        {busy ? "Checking…" : "Save"}
                      </Button>
                    </div>
                    <p className="text-[12.5px] text-faint">
                      Get a free key at <ExternalLink url={x.where} />. It stays in this device's key store and is never synced or
                      backed up.
                    </p>
                  </form>
                </motion.div>
              )}
            </AnimatePresence>
          </Fragment>
        );
      })}
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}
