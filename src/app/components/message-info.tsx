import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Avatar, Dialog, Spinner } from "@selfchat/ui";
import { api, type ChatSummary, type Message, type MessageReceipt } from "../core/api";
import { dateTime } from "../lib/format";
import type { Person } from "./message";

const STATUS_TEXT = { waiting: "Waiting", stored: "On their mailbox server", delivered: "Delivered", read: "Read", failed: "Not sent" } as const;

/** Who one of your messages has reached and who has read it, person by person. */
export function MessageInfoDialog({
  message,
  chat,
  people,
  onClose,
}: {
  message: Message | null;
  chat: ChatSummary;
  people: Map<string, Person>;
  onClose: () => void;
}) {
  // Refreshed by the "messages" event as people receive and read it.
  const info = useQuery({
    queryKey: ["message-info", message?.id],
    queryFn: () => api.messageInfo(message!.id),
    enabled: !!message,
  });
  const receipts = info.data?.messageId === message?.id ? info.data?.people : undefined;
  // In the order the member list uses; anyone who has left since goes last.
  const order = new Map(chat.members.map((m, i) => [m.identityId, i]));
  const sorted = [...(receipts ?? [])].sort((a, b) => (order.get(a.identity) ?? 1e9) - (order.get(b.identity) ?? 1e9));
  const person = (id: string): Person => people.get(id) ?? { name: "Someone who left", color: "#8a8f98", avatar: null };

  return (
    <Dialog open={!!message} onClose={onClose} title="Message info" description="Who your message has reached, and who has read it.">
      {message && (
        <div className="rounded-xl border border-line bg-surface px-4 py-3">
          <p className="line-clamp-3 text-[13.5px] break-words whitespace-pre-wrap text-fg">
            {message.body || (message.attachments.length === 1 ? "A file" : `${message.attachments.length} files`)}
          </p>
          <p className="mt-1 text-[11.5px] text-faint">Sent {dateTime(message.sentAt)}</p>
        </div>
      )}
      <div className="mt-4 max-h-[50vh] overflow-y-auto">
        {!info.data && <Spinner />}
        {receipts && receipts.length === 0 && (
          <p className="text-[13px] text-muted">
            This message was sent before the app kept times for each person. As a whole, it's{" "}
            {STATUS_TEXT[info.data!.status].toLowerCase()}.
          </p>
        )}
        {receipts && receipts.length > 0 && (chat.kind === "direct" && receipts.length === 1 ? (
          <Direct r={receipts[0]} sentHere={info.data!.sentHere} />
        ) : (
          <Group receipts={sorted} person={person} sentHere={info.data!.sentHere} />
        ))}
        {info.data && !info.data.sentHere && receipts?.some((r) => !r.deliveredAt && !r.readAt) && (
          <p className="mt-3 text-[12px] text-faint">Sent from another of your devices. New delivery times show here once that device is online.</p>
        )}
      </div>
    </Dialog>
  );
}

/** A direct chat: the two times for the other person. */
function Direct({ r, sentHere }: { r: MessageReceipt; sentHere: boolean }) {
  const delivered = r.deliveredAt ?? r.readAt;
  return (
    <div className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
      <TimeRow label="Delivered" value={delivered ? dateTime(delivered) : r.storedAt ? "On their mailbox server" : sentHere ? "Not yet" : "Not known here"} />
      <TimeRow label="Read" value={r.readAt ? dateTime(r.readAt) : "Not yet"} />
    </div>
  );
}

function TimeRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 text-[13.5px]">
      <span className="text-fg">{label}</span>
      <span className="text-muted">{value}</span>
    </div>
  );
}

/** A group: read by, delivered to, and still waiting. Sent from another of
 * your devices, someone without a time may have it already, if that device
 * hasn't said so yet: those are "Not read yet". */
function Group({ receipts, person, sentHere }: { receipts: MessageReceipt[]; person: (id: string) => Person; sentHere: boolean }) {
  const read = receipts.filter((r) => r.readAt).sort((a, b) => b.readAt! - a.readAt!);
  const delivered = receipts.filter((r) => !r.readAt && r.deliveredAt);
  const waiting = receipts.filter((r) => !r.readAt && !r.deliveredAt);
  return (
    <div className="flex flex-col gap-4">
      {read.length > 0 && (
        <Section title="Read by">
          {read.map((r) => (
            <PersonRow key={r.identity} who={person(r.identity)} detail={dateTime(r.readAt!)} />
          ))}
        </Section>
      )}
      {delivered.length > 0 && (
        <Section title="Delivered to">
          {delivered.map((r) => (
            <PersonRow key={r.identity} who={person(r.identity)} detail={dateTime(r.deliveredAt!)} />
          ))}
        </Section>
      )}
      {waiting.length > 0 && (
        <Section title={sentHere ? "Waiting" : "Not read yet"}>
          {waiting.map((r) => (
            <PersonRow key={r.identity} who={person(r.identity)} detail={r.storedAt ? "On their mailbox server" : sentHere ? "Not yet" : ""} />
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] tracking-wide text-muted uppercase">{title}</h3>
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface px-4">{children}</ul>
    </section>
  );
}

function PersonRow({ who, detail }: { who: Person; detail: string }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <Avatar name={who.name} color={who.color} src={who.avatar} size="sm" />
      <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg">{who.name}</span>
      <span className="shrink-0 text-[12.5px] text-faint">{detail}</span>
    </li>
  );
}
