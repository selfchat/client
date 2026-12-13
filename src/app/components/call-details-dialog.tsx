/**
 * Call details: how the connection is doing, the last minute as graphs, the
 * numbers behind it (for each person in a group call), copying them as text,
 * and how the call is kept private.
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight, Copy, Server, ShieldCheck } from "@selfchat/ui/icons";
import { Button, Dialog, Shimmer, cn, collapse, fade } from "@selfchat/ui";
import type { CallInfo, ConnectionStats, Contact } from "../core/api";
import { useCallHistory, useLatestCallStats } from "../lib/call-history";
import { useNavigate } from "@tanstack/react-router";
import { QUALITY_TEXT, connectionLine, connectionRows, detailGroups, reasonIsYours, relayReasonText, routeText, statsText, videoBoxes, videoText } from "../lib/call-details";
import { findChannel } from "../core/communities";
import { useMyVideo, videoHub } from "../core/video";
import { statsShown } from "../lib/addresses";
import { useAppState } from "../core/queries";
import { SignalBars } from "./audio-controls";
import { LineChart } from "./line-chart";

/** Someone else in the call, as much as is known about them. */
export type CallContact = Pick<Contact, "name" | "safetyCode"> | undefined;

export function CallDetailsDialog({
  open,
  onClose,
  call,
  find,
}: {
  open: boolean;
  onClose: () => void;
  call: CallInfo;
  find: (identity: string) => CallContact;
}) {
  const samples = useCallHistory((s) => s.samples);
  const latest = useLatestCallStats();
  const hideIps = useAppState().data?.settings.privacy.hideAddresses ?? true;
  const s = latest && statsShown(latest, hideIps);
  const times = samples.map((x) => x.at);
  // A voice channel: everything goes through its community server.
  const channel = findChannel(call.chatId)?.channel;
  const server = !!channel;
  const description = server
    ? `Your voice channel in ${call.friendName}, updated every second.`
    : call.group
      ? `Your call in ${call.friendName}, updated every second.` : `Your call with ${call.friendName}, updated every second.`;
  const name = (identity: string) => find(identity)?.name ?? "Someone";
  const others = call.group ? call.people.map((p) => p.identity) : [call.friendId];
  // Video, yours and everyone's; the samples tick every second, so this stays fresh.
  const sending = useMyVideo((v) => v.sending);
  const video = videoBoxes(sending, [...videoHub.rates.entries()], name);
  const hadVideo = samples.some((x) => x.video.sendKbps + x.video.receiveKbps > 0);
  return (
    <Dialog open={open} onClose={onClose} title="Call details" description={description} className="max-w-3xl">
      {!s ? (
        <p className="text-[13px] text-muted">
          <Shimmer>Gathering call details…</Shimmer>
        </p>
      ) : (
        <div className="flex flex-col gap-5 text-left">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3">
            <span className="flex items-center gap-2">
              <SignalBars quality={call.reconnecting ? null : s.quality} />
              <Shimmer active={call.reconnecting || !s.quality} className="font-medium">
                {call.reconnecting ? "Reconnecting…" : s.quality ? QUALITY_TEXT[s.quality] : "Checking"}
              </Shimmer>
            </span>
            <span className="text-[13px] text-muted">
              {routeText(s.direct, { server })}
              {s.rttMs != null && ` · ${s.rttMs} ms`}
              {` · ${s.bitrateKbps} kbps voice`}
            </span>
            <span className="ml-auto text-[12px] text-faint">{channel?.voiceKbps ? (
                <>Channel setting · {channel.voiceKbps} kbps
                  {s.direct !== true || s.quality !== "excellent" ? " · Using automatic quality" : s.bitrateKbps < channel.voiceKbps ? " · Limited by packet size" : ""}
                </>
              ) : "Automatic sound quality"}</span>
          </div>
          {s.direct === false && s.relayReason && !call.group && !server && (
            <RelayReasonNote text={relayReasonText(s.relayReason, call.friendName)} yours={reasonIsYours(s.relayReason)} onClose={onClose} />
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <LineChart title="Latency" unit="ms" times={times} series={[{ label: "Round trip", values: samples.map((x) => x.stats.rttMs) }]} />
            <LineChart
              title="Data"
              unit="kbps"
              times={times}
              digits={1}
              series={[
                { label: "Sending", values: samples.map((x) => x.stats.sendKbps) },
                { label: "Receiving", values: samples.map((x) => x.stats.receiveKbps) },
              ]}
            />
          </div>
          {hadVideo && (
            <div className="grid gap-5 sm:grid-cols-2">
              <LineChart
                title="Video"
                unit="kbps"
                times={times}
                series={[
                  { label: "Sending", values: samples.map((x) => x.video.sendKbps) },
                  { label: "Receiving", values: samples.map((x) => x.video.receiveKbps) },
                ]}
              />
              <LineChart
                title="Frame rate"
                unit="fps"
                times={times}
                series={[
                  { label: "Sending", values: samples.map((x) => x.video.sendFps) },
                  { label: "Receiving", values: samples.map((x) => x.video.receiveFps) },
                ]}
              />
            </div>
          )}
          {call.group && s.connections.length > 0 && <ConnectionList rows={s.connections} name={name} server={server} />}
          <div className="grid gap-3 sm:grid-cols-3">
            {detailGroups(s, { server }).map((g) => (
              <section key={g.title} className="rounded-xl border border-line bg-surface px-3.5 py-3">
                <h4 className="mb-2 text-[12px] font-medium tracking-wide text-muted uppercase">{g.title}</h4>
                <Numbers rows={g.rows} />
              </section>
            ))}
          </div>
          {video.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-3">
              {video.map((g) => (
                <section key={g.title} className="rounded-xl border border-line bg-surface px-3.5 py-3">
                  <h4 className="mb-2 truncate text-[12px] font-medium tracking-wide text-muted uppercase">{g.title}</h4>
                  <Numbers rows={g.rows} />
                </section>
              ))}
            </div>
          )}
          {server ? <ThroughServer /> : <Encryption others={others} find={find} />}
          <CopyText text={() => [statsText(s, { group: call.group, server }), ...videoText(video)].join("\n")} />
        </div>
      )}
    </Dialog>
  );
}

function Numbers({ rows, className }: { rows: [string, string][]; className?: string }) {
  return (
    <dl className={cn("flex flex-col gap-1.5 text-[12.5px]", className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 items-baseline justify-between gap-3">
          <dt className="shrink-0 text-muted">{label}</dt>
          <dd className="truncate font-mono text-fg tabular-nums" data-tooltip={value.length > 18 ? value : undefined}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Call details of a group call: one row for each person, opening to all their numbers. */
/** Why the call goes through a relay, and where to read more when it's your side. */
function RelayReasonNote({ text, yours, onClose }: { text: string; yours: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <p className="-mt-2 px-1 text-[13px] leading-relaxed text-muted">
      {text}{" "}
      {yours && (
        <button
          type="button"
          className="font-medium text-fg underline underline-offset-2 hover:text-volt-text"
          onClick={() => {
            onClose();
            void navigate({ to: "/settings", hash: "connection" });
          }}
        >
          Open Connection check
        </button>
      )}
    </p>
  );
}

function ConnectionList({ rows, name, server }: { rows: ConnectionStats[]; name: (identity: string) => string; server: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="rounded-xl border border-line bg-surface px-1.5 py-3">
      <h4 className="mb-1.5 px-2 text-[12px] font-medium tracking-wide text-muted uppercase">People</h4>
      <ul className="flex flex-col gap-0.5">
        {rows.map((c) => {
          const line = connectionLine(c, { server });
          const shown = open === c.identity;
          return (
            <li key={c.identity}>
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(shown ? null : c.identity)}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg px-2 py-1.5 text-left text-[12.5px] hover:bg-hover"
              >
                <SignalBars quality={c.quality} />
                <span className="min-w-0 flex-1 basis-32 truncate font-medium">{name(c.identity)}</span>
                <span className="text-muted tabular-nums">{line.route}</span>
                <span className="font-mono text-faint tabular-nums">{line.numbers}</span>
                <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted transition-transform", shown && "rotate-90")} />
                <span className="sr-only">{c.quality ? QUALITY_TEXT[c.quality] : server ? "No voice yet" : "Checking the connection"}</span>
              </button>
              <AnimatePresence initial={false}>
                {shown && (
                  <motion.div key="more" {...collapse} className="overflow-hidden">
                    <Numbers rows={connectionRows(c, { server })} className="grid gap-x-6 px-2 pt-1.5 pb-2.5 sm:grid-cols-2" />
                  </motion.div>
                )}
              </AnimatePresence>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A voice channel isn't end-to-end encrypted: the community server takes
 * everyone's voice and passes it on, so say so plainly.
 */
function ThroughServer() {
  return (
    <section className="rounded-xl border border-line bg-surface px-3.5 py-3">
      <h4 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium">
        <Server aria-hidden className="size-4 text-muted" />
        Encrypted to the community server
      </h4>
      <p className="text-[12.5px] text-muted">
        Your voice is encrypted on its way to the community server, which passes it on to everyone in the channel. Whoever runs the server could listen.
      </p>
    </section>
  );
}

/** The call is end-to-end encrypted, and each person's safety code to compare. */
function Encryption({ others, find }: { others: string[]; find: (identity: string) => CallContact }) {
  const people = others.map((id) => ({ id, ...find(id) })).filter((p) => p.safetyCode);
  return (
    <section className="rounded-xl border border-line bg-surface px-3.5 py-3">
      <h4 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium">
        <ShieldCheck aria-hidden className="size-4 text-success" />
        End-to-end encrypted
      </h4>
      <p className="text-[12.5px] text-muted">
        Only the devices in this call can hear it. A relay passes it on without being able to listen.
        {people.length > 0 && " To check it's really them, compare safety codes out loud: you both see the same one."}
      </p>
      {people.length > 0 && (
        <dl className="mt-2 flex flex-col gap-1.5 text-[12.5px]">
          {people.map((p) => (
            <div key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <dt className="text-muted">Safety code with {p.name}</dt>
              <dd className="font-mono text-fg select-text">{p.safetyCode}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function CopyText({ text }: { text: () => string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        size="sm"
        onClick={() =>
          void navigator.clipboard.writeText(text()).then(
            () => setState("copied"),
            () => setState("failed"),
          )
        }
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={state === "copied" ? "done" : "copy"} {...fade} className="inline-flex">
            {state === "copied" ? <Check /> : <Copy />}
          </motion.span>
        </AnimatePresence>
        Copy as text
      </Button>
      <span role="status" className="text-[12px] text-faint">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy." : "For a bug report. Names and addresses are left out."}
      </span>
    </div>
  );
}
