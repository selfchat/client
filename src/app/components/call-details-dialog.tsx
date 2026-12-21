/**
 * Call details: how the connection is doing, the last minute as graphs, the
 * numbers behind it (for each person in a group call), copying them as text,
 * and how the call is kept private.
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight, Copy, Server, ShieldCheck } from "@selfchat/ui/icons";
import { Button, Dialog, Shimmer, cn, collapse, fade } from "@selfchat/ui";
import type { CallInfo, CallStats, ConnectionStats, Contact } from "../core/api";
import { useCallHistory, useLatestCallStats } from "../lib/call-history";
import { useNavigate } from "@tanstack/react-router";
import { QUALITY_TEXT, connectionLine, connectionRows, detailGroups, reasonIsYours, relayReasonText, routeText, statsText, videoBoxes, videoText } from "../lib/call-details";
import { findChannel } from "../core/communities";
import { useMyVideo, videoHub } from "../core/video";
import { statsShown } from "../lib/addresses";
import { useAppState } from "../core/queries";
import { SignalBars } from "./audio-controls";
import { LineChart, SERIES, type Series } from "./line-chart";
import { TabMark } from "./settings-ui";
import type { CallSample } from "../lib/call-history";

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
  const video = videoBoxes(sending, [...videoHub.rates.entries()], name, server && !call.cameras);
  const hadVideo = samples.some((x) => x.video.sendKbps + x.video.receiveKbps > 0);
  return (
    <Dialog open={open} onClose={onClose} title="Call details" description={description} className="max-w-5xl">
      {!s ? (
        <p className="text-[13px] text-muted">
          <Shimmer>Gathering call details…</Shimmer>
        </p>
      ) : (
        <div className="flex flex-col gap-6 text-left">
          <Verdict call={call} s={s} server={server} voiceKbps={channel?.voiceKbps ?? null} />
          {s.direct === false && s.relayReason && !call.group && !server && (
            <RelayReasonNote text={relayReasonText(s.relayReason, call.friendName)} yours={reasonIsYours(s.relayReason)} onClose={onClose} />
          )}
          <Timeline samples={samples} video={hadVideo} />
          {call.group && s.connections.length > 0 && <ConnectionList rows={s.connections} name={name} server={server} />}
          <div className="grid items-start gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
            {[...detailGroups(s, { server }), ...video].map((g) => (
              <section key={g.title} className="mb-6 min-w-0">
                <h3 className="truncate text-[13.5px] font-medium text-fg">{g.title}</h3>
                <Numbers rows={g.rows} className="mt-1.5" />
              </section>
            ))}
          </div>
          {server ? <ThroughServer /> : <Encryption others={others} find={find} />}
          <CopyText text={() => [statsText(s, { group: call.group, server }), ...videoText(video)].join("\n")} />
        </div>
      )}
    </Dialog>
  );
}

/** The answer first: how the call is, and why, in a sentence. */
function Verdict({ call, s, server, voiceKbps }: { call: CallInfo; s: CallStats; server: boolean; voiceKbps: number | null }) {
  const checking = call.reconnecting || !s.quality;
  const word = call.reconnecting ? "Reconnecting…" : s.quality ? QUALITY_TEXT[s.quality] : "Checking";
  const route = routeText(s.direct, { server });
  const sentence = [
    s.rttMs != null ? `${route}, ${s.rttMs} ms there and back.` : `${route}.`,
    s.lossPercent > 0 ? `${s.lossPercent.toFixed(1)}% of voice lost.` : "No voice lost.",
  ].join(" ");
  const setting = voiceKbps
    ? s.direct !== true || s.quality !== "excellent"
      ? `The channel asks for ${voiceKbps} kbps; this connection uses automatic quality.`
      : s.bitrateKbps < voiceKbps
        ? `The channel asks for ${voiceKbps} kbps; the packet size limits it.`
        : `The channel asks for ${voiceKbps} kbps.`
    : "Sound quality is automatic.";
  return (
    <div className="grid items-center gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="flex min-w-0 items-center gap-3.5">
        <SignalBars quality={call.reconnecting ? null : s.quality} className="h-7 gap-[3px] [&>span]:w-[5px]" />
        <div className="min-w-0">
          <Shimmer active={checking} className="block font-display text-[22px] leading-tight font-semibold text-fg">
            {word}
          </Shimmer>
          <p className="mt-0.5 text-[13px] text-muted tabular-nums">{sentence}</p>
        </div>
      </div>
      <p className="max-w-64 text-[12px] leading-relaxed text-faint sm:w-64 sm:text-right">
        Voice at <span className="text-muted tabular-nums">{s.bitrateKbps} kbps</span>. {setting}
      </p>
    </div>
  );
}

type Metric = { id: string; label: string; unit: string; digits: number; series: Series[] };

/** One chart, and above it a tab for each measure showing its value now. */
function Timeline({ samples, video }: { samples: CallSample[]; video: boolean }) {
  const metrics: Metric[] = [
    { id: "latency", label: "Latency", unit: "ms", digits: 0, series: [{ label: "Round trip", values: samples.map((x) => x.stats.rttMs) }] },
    {
      id: "data",
      label: "Data",
      unit: "kbps",
      digits: 1,
      series: [
        { label: "Sending", values: samples.map((x) => x.stats.sendKbps) },
        { label: "Receiving", values: samples.map((x) => x.stats.receiveKbps) },
      ],
    },
    ...(video
      ? [
          {
            id: "video",
            label: "Video",
            unit: "kbps",
            digits: 0,
            series: [
              { label: "Sending", values: samples.map((x) => x.video.sendKbps) },
              { label: "Receiving", values: samples.map((x) => x.video.receiveKbps) },
            ],
          },
          {
            id: "fps",
            label: "Frame rate",
            unit: "fps",
            digits: 0,
            series: [
              { label: "Sending", values: samples.map((x) => x.video.sendFps) },
              { label: "Receiving", values: samples.map((x) => x.video.receiveFps) },
            ],
          },
        ]
      : []),
  ];
  const [picked, setPicked] = useState("latency");
  const current = metrics.find((m) => m.id === picked) ?? metrics[0]!;
  const now = (v: number | null | undefined) => (v == null ? "–" : v >= 10 ? Math.round(v).toString() : v.toFixed(v ? 1 : 0));
  // Each value keeps the width of the widest it's been this minute, so the
  // tabs don't jump about as the numbers tick.
  const width = (m: Metric) => Math.max(2, ...m.series.flatMap((sr) => sr.values.map((v) => now(v).length)));
  return (
    <section aria-label="The last minute">
      <div role="tablist" aria-label="Show" className="flex flex-wrap gap-x-7 border-b border-line">
        {metrics.map((m) => {
          const on = m.id === current.id;
          return (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setPicked(m.id)}
              className={cn("group relative -mb-px flex flex-col items-start pt-0.5 pb-2.5 text-left transition-colors", on ? "text-fg" : "text-muted hover:text-fg")}
            >
              <span className="text-[12px] font-medium">{m.label}</span>
              <span className="mt-0.5 flex items-baseline gap-2 text-[17px] leading-tight font-semibold tabular-nums">
                {m.series.map((sr, i) => (
                  <span key={sr.label} className="flex items-center gap-1.5" aria-label={`${sr.label} ${now(sr.values.at(-1))} ${m.unit}`}>
                    {m.series.length > 1 && <span aria-hidden className={cn("size-1.5 rounded-full", SERIES[i]!.fill, !on && "opacity-60")} />}
                    <span aria-hidden className="inline-block" style={{ minWidth: `${width(m)}ch` }}>
                      {now(sr.values.at(-1))}
                    </span>
                  </span>
                ))}
                <span aria-hidden className="text-[12px] font-normal text-faint">{m.unit}</span>
              </span>
              {on && <TabMark id="call-details-metric" />}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" aria-label={current.label} className="pt-4">
        <LineChart title={current.label} unit={current.unit} digits={current.digits} times={samples.map((x) => x.at)} series={current.series} />
      </div>
    </section>
  );
}

function Numbers({ rows, className }: { rows: [string, string][]; className?: string }) {
  return (
    <dl className={cn("text-[12.5px]", className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line py-1.5 last:border-b-0">
          <dt className="shrink-0 text-muted">{label}</dt>
          <dd className="truncate text-right text-fg tabular-nums" data-tooltip={value.length > 24 ? value : undefined}>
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
    <section>
      <h3 className="text-[13.5px] font-medium text-fg">People</h3>
      <ul className="-mx-2 mt-1.5 flex flex-col gap-0.5">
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
                <span className="text-faint tabular-nums">{line.numbers}</span>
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
