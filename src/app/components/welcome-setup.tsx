/**
 * The last two steps of signing up: who holds your messages while your
 * devices are off, and who searches GIFs for you. selfchat's own servers
 * are suggested, never switched on by themselves: nothing contacts them
 * until you press Continue, and Settings › Mailbox and Settings › Files
 * change it later. They're only offered once this version knows them.
 */
import { Row, settingsList } from "./settings-ui";
import { useId, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight } from "@selfchat/ui/icons";
import { Button, Spinner, collapse, fade } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useAppState, useJoinSelfchatMailbox, useMailboxes, useUpdateSettings } from "../core/queries";
import { isMobileDevice } from "../lib/platform";
import { DocsLink } from "./docs-link";
import { OwnRelay } from "./gif-source";
import { AddServer } from "./mailbox-setup";

const title = "font-display text-3xl font-semibold tracking-tight text-balance";

/** One answer in a step. `children` opens under it while it's picked. */
type Option<T extends string> = { value: T; title: string; detail: string; recommended?: boolean; children?: ReactNode };

/** Cards to pick one of, with the arrow keys too: they're radio buttons. */
function Options<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className={settingsList}>
      <legend className="sr-only">{label}</legend>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <div key={o.value} className="border-b border-line last:border-b-0">
            <Row as="label" detail={o.detail} className="cursor-pointer border-0" title={
              <span className="flex flex-wrap items-center gap-2">
                {o.title}
                {o.recommended && <span className="text-[12.5px] font-normal text-muted">Recommended</span>}
              </span>
            }>
              <input type="radio" name={name} value={o.value} checked={on} onChange={() => onChange(o.value)} className="accent-volt" />
            </Row>
            <AnimatePresence initial={false}>
              {on && o.children && (
                <motion.div key="more" {...collapse} className="overflow-hidden">
                  <div className="pb-3">{o.children}</div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </fieldset>
  );
}

function Foot({ busy, disabled, onContinue, children = "Continue" }: { busy?: string | null; disabled?: boolean; onContinue: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-end border-t border-line pt-5">
      <Button variant="primary" size="lg" disabled={disabled || !!busy} onClick={onContinue}>
        {busy ? (
          <>
            <Spinner /> {busy}
          </>
        ) : (
          <>
            {children} <ArrowRight />
          </>
        )}
      </Button>
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  return (
    <AnimatePresence initial={false}>
      {text && (
        <motion.p key="problem" {...fade} role="alert" className="text-[13px] leading-relaxed text-danger">
          {text}
        </motion.p>
      )}
    </AnimatePresence>
  );
}

type MailboxChoice = "selfchat" | "own" | "none";

/** Who holds your messages while your devices are off. */
export function MailboxStep({ offered, onNext }: { offered: boolean; onNext: () => void }) {
  const [choice, setChoice] = useState<MailboxChoice>(offered ? "selfchat" : "none");
  const [adding, setAdding] = useState(false);
  const join = useJoinSelfchatMailbox();
  const servers = (useMailboxes().data ?? []).filter((n) => !n.builtin && !n.builtinOn);

  if (adding) {
    return (
      <div className="flex flex-col gap-6">
        <button type="button" onClick={() => setAdding(false)} className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-fg">
          <ArrowLeft className="size-4" /> Back
        </button>
        {/* Closes when the server is added and named, or it's cancelled. */}
        <AddServer onClose={() => (servers.length > 0 ? onNext() : setAdding(false))} />
      </div>
    );
  }

  const next = async () => {
    if (choice === "own") {
      setAdding(true);
      return;
    }
    if (choice === "selfchat") {
      try {
        await join.mutateAsync();
      } catch {
        return; // Shown below; another choice still works.
      }
    }
    onNext();
  };

  const options: Option<MailboxChoice>[] = [
    ...(offered
      ? [
          {
            value: "selfchat" as const,
            title: "selfchat's mailbox server",
            detail: "Always on and free, with 500 MB of room. It keeps messages for up to 30 days, and can't read them.",
            recommended: true,
          },
        ]
      : []),
    {
      value: "own",
      title: "Your own mailbox server",
      detail: "On a home server, a NAS, a Raspberry Pi or a rented server. You set it up with one command.",
    },
    isMobileDevice
      ? { value: "none", title: "No mailbox server", detail: "Messages reach you when you and the person writing are both online." }
      : {
          value: "none",
          title: "Just this computer",
          detail: "It holds messages for your other devices while it's on. While it's off, messages reach you when you and the person writing are both online.",
        },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className={title}>Get messages while you're offline</h2>
        <p className="mt-2 text-muted">
          A mailbox server holds your messages while your devices are off. Pick one, or go without; you can change it any time in
          Settings › Mailbox.
        </p>
        <DocsLink path="mailboxes" className="mt-2" />
      </div>
      <Options label="Who holds your messages" options={options} value={choice} onChange={(v) => (join.reset(), setChoice(v))} disabled={join.isPending} />
      {offered && (
        <p className="text-[12.5px] leading-relaxed text-faint">
          Messages are locked on your device before they leave it. selfchat's mailbox server does see your internet address while you're
          connected, and how much it's holding for you.
        </p>
      )}
      <Problem text={join.error ? `${errorMessage(join.error)} You can try again, or pick another way for now.` : null} />
      <Foot busy={join.isPending ? "Joining…" : null} onContinue={() => void next()} />
    </div>
  );
}

type GifChoice = "relay" | "own" | "none";

/** Who searches GIFs. Only shown when selfchat's GIF relay is offered. */
export function GifStep({ onNext }: { onNext: () => void }) {
  const qc = useQueryClient();
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  const [choice, setChoice] = useState<GifChoice>("relay");
  const ownReady = settings?.gifRelay === "own" && !!settings.gifRelayAddress;

  const next = async () => {
    if (!settings) return;
    // Your own was saved with its address.
    if (choice !== "own") {
      try {
        await update.mutateAsync({ ...settings, gifsSearch: "mailbox", gifRelay: choice === "relay" ? "selfchat" : "none" });
        await qc.invalidateQueries({ queryKey: ["gifStatus"] });
      } catch {
        return; // Shown below.
      }
    }
    onNext();
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className={title}>Search GIFs privately</h2>
        <p className="mt-2 text-muted">
          GIFs come from a GIF service. A GIF relay searches it for you, so the service never sees who you are. You can change this any
          time in Settings › Files.
        </p>
      </div>
      <Options
        label="Who searches GIFs"
        value={choice}
        onChange={setChoice}
        disabled={update.isPending}
        options={[
          {
            value: "relay",
            title: "selfchat's GIF relay",
            detail: "It sees what you search, never your name, friends or chats.",
            recommended: true,
          },
          {
            value: "own",
            title: "Your own GIF relay",
            detail: "One you run yourself, by its address.",
            children: <OwnRelay saved={settings?.gifRelayAddress ?? null} onSaved={() => {}} onCancel={() => setChoice("relay")} />,
          },
          { value: "none", title: "No GIF search", detail: "You still see the GIFs friends send you." },
        ]}
      />
      <Problem text={update.error ? errorMessage(update.error) : null} />
      <Foot disabled={!settings || (choice === "own" && !ownReady)} onContinue={() => void next()}>
        Finish
      </Foot>
    </div>
  );
}

/**
 * GIF search waits for an answer on a new account, rather than using
 * selfchat's relay because nobody said otherwise.
 */
export async function askBeforeGifs() {
  const s = (await api.getState()).settings;
  await api.updateSettings({ ...s, gifRelay: "none" });
}
