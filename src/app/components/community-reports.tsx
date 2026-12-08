/**
 * Reporting messages and people to a community's moderators, and the list
 * of open reports for people who may manage messages. Channel messages
 * aren't end-to-end encrypted, so the community server already has the
 * message; a report says which one, and why.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Flag } from "@selfchat/ui/icons";
import { Button, Checkbox, Dialog, Field, Spinner, Textarea, collapse, toast } from "@selfchat/ui";
import { LIVE, canRemove, type Community } from "../core/communities";
import { api, errorMessage } from "../core/api";
import type { Report } from "../core/bindings";
import { whenText } from "../lib/invite-limits";

/** What's being reported: `message:<id>:<author>` or `member:<identity>`. */
export function reportTarget(target: string | null): { message: string | null; identity: string } | null {
  if (!target) return null;
  const [kind, a, b] = target.split(":");
  if (kind === "message" && a && b) return { message: a, identity: b };
  if (kind === "member" && a) return { message: null, identity: a };
  return null;
}

export function ReportDialog({ open, onClose, community, target }: { open: boolean; onClose: () => void; community: Community; target: string | null }) {
  const qc = useQueryClient();
  const what = reportTarget(target);
  const [reason, setReason] = useState("");
  const [block, setBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason("");
      setBlock(false);
      setError(null);
    }
  }, [open, target]);
  if (!what) return null;
  const name = community.members.find((m) => m.id === what.identity)?.name ?? "them";
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      if (LIVE) await api.reportCommunity(community.id, what.message, what.message ? null : what.identity, reason.trim());
      if (block) {
        await api.block(what.identity);
        void qc.invalidateQueries({ queryKey: ["blocked"] });
        void qc.invalidateQueries({ queryKey: ["contacts"] });
      }
      toast({ id: `report-${target}`, text: `Reported to ${community.name}'s moderators.` });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={what.message ? "Report message" : `Report ${name}`}
      description={`${community.name}'s moderators see ${what.message ? "the message, who sent it" : "who you're reporting"} and that it was you.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <Field label="What's wrong" hint="Optional. A few words help the moderators.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1024} rows={3} placeholder="Spam, unkind words, …" data-autofocus />
        </Field>
        <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Block {name} too</span>
            <span className="block text-[12.5px] text-faint">Nothing from them reaches you, here or anywhere else.</span>
          </span>
          <Checkbox checked={block} onCheckedChange={(on) => setBlock(!!on)} aria-label={`Block ${name} too`} />
        </label>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? <Spinner /> : <Flag />}
            Report
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const SAMPLE_REPORTS = (c: Community): Report[] => {
  const someone = c.members.find((m) => m.id !== c.me && !m.owner);
  const reporter = c.members.find((m) => m.id !== c.me && m.id !== someone?.id);
  if (!someone || !reporter) return [];
  const channel = Object.values(c.channels).find((ch) => ch.kind === "text");
  return [
    {
      id: "sample-report",
      community: c.id,
      by: reporter.id,
      identity: someone.id,
      message: "sample-message",
      channel: channel?.id ?? null,
      text: "Buy cheap followers at example.com",
      reason: "Spam",
      at: Math.floor(Date.now() / 1000) - 3600,
    },
  ];
};

/** Open reports for a community's moderators: what was reported, by whom and why, with what can be done. */
export function ReportsDialog({ open, onClose, community, onRemove }: { open: boolean; onClose: () => void; community: Community; onRemove: (identity: string) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["community-reports", community.id];
  const reports = useQuery({
    queryKey: key,
    queryFn: () => (LIVE ? api.communityReports(community.id) : Promise.resolve(SAMPLE_REPORTS(community))),
    enabled: open,
    staleTime: 0,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = (identity: string) => community.members.find((m) => m.id === identity)?.name ?? "Someone who left";
  const close = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      if (LIVE) await api.closeCommunityReport(community.id, id);
      qc.setQueryData<Report[]>(key, (list) => list?.filter((r) => r.id !== id));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const list = reports.data ?? [];
  return (
    <Dialog open={open} onClose={onClose} title="Reports" description={`Messages and people reported in ${community.name}, until someone deals with them.`}>
      <div className="flex flex-col gap-3">
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        {reports.isPending ? (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        ) : reports.isError ? (
          <p role="alert" className="text-[13px] text-danger">
            {errorMessage(reports.error)}
          </p>
        ) : list.length === 0 ? (
          <div className="flex flex-col items-center gap-1 py-4 text-center">
            <Flag className="size-8 text-faint" />
            <p className="font-medium">No reports</p>
            <p className="text-[13px] text-faint">When someone reports a message or a person, it shows here.</p>
          </div>
        ) : (
          <ul className="rounded-2xl border border-line bg-surface px-4">
            <AnimatePresence initial={false}>
              {list.map((r) => {
                const member = community.members.find((m) => m.id === r.identity);
                const channel = r.channel ? community.channels[r.channel] : undefined;
                return (
                  <motion.li key={r.id} {...collapse} className="overflow-hidden border-b border-line last:border-b-0">
                    <div className="flex flex-col gap-2 py-3">
                      <p className="text-[13.5px]">
                        <span className="font-medium">{name(r.by)}</span> reported {r.message ? "a message from " : ""}
                        <span className="font-medium">{name(r.identity)}</span>
                        {channel && <span className="text-muted"> in #{channel.name}</span>}
                        <span className="text-faint"> · {whenText(r.at, Date.now())}</span>
                      </p>
                      {r.message && <blockquote className="rounded-xl bg-surface-2 px-3 py-2 text-[13px] break-words whitespace-pre-wrap">{r.text || "A message with only files"}</blockquote>}
                      {r.reason && <p className="text-[13px] text-muted">“{r.reason}”</p>}
                      <div className="flex flex-wrap justify-end gap-2">
                        {channel && (
                          <Button
                            size="sm"
                            onClick={() => {
                              onClose();
                              void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel.id } });
                            }}
                          >
                            Go to channel
                          </Button>
                        )}
                        {member && canRemove(community, member) && (
                          <Button size="sm" variant="danger" onClick={() => onRemove(member.id)}>
                            Remove {member.name}
                          </Button>
                        )}
                        <Button size="sm" variant="primary" disabled={busy === r.id} onClick={() => void close(r.id)}>
                          {busy === r.id && <Spinner />}
                          Done
                        </Button>
                      </div>
                    </div>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </div>
    </Dialog>
  );
}
