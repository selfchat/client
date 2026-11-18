import { forwardRef, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, CheckCheck, Clock, AlertCircle, SendHorizontal, Paperclip, Server } from "lucide-react";
import { Avatar } from "./avatar";
import { cn } from "./cn";

/** A space in the titlebar. */
export function SpaceTab({
  label,
  icon,
  active,
  unread,
  onClick,
}: {
  label: string;
  icon?: ReactNode;
  active?: boolean;
  unread?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative inline-flex h-8 items-center gap-2 rounded-[10px] px-3 text-[13px] transition-colors",
        active ? "bg-surface-2 text-fg" : "text-muted hover:bg-hover hover:text-fg",
      )}
    >
      {icon}
      <span className="max-w-36 truncate">{label}</span>
      {unread && !active && <span className="size-1.5 rounded-full bg-volt" aria-label="Unread" />}
    </button>
  );
}

/** A room or DM in the left pane. Rooms get a type icon instead of #. */
export function RoomRow({
  title,
  subtitle,
  avatar,
  leading,
  icon,
  active,
  unread = 0,
  trailing,
  onClick,
}: {
  title: string;
  subtitle?: ReactNode;
  avatar?: { name: string; color: string };
  /** Replaces the avatar, e.g. with a group avatar. */
  leading?: ReactNode;
  icon?: ReactNode;
  active?: boolean;
  unread?: number;
  trailing?: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors",
        active ? "bg-surface-2" : "hover:bg-hover",
      )}
    >
      {leading ? (
        leading
      ) : avatar ? (
        <Avatar name={avatar.name} color={avatar.color} size={subtitle ? "md" : "sm"} />
      ) : (
        <span className="flex size-5 items-center justify-center text-faint [&_svg]:size-4">{icon}</span>
      )}
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[14px]",
            active || unread > 0 ? "font-medium text-fg" : "text-muted group-hover:text-fg",
          )}
        >
          {title}
        </span>
        {subtitle && <span className="block truncate text-[12.5px] text-faint">{subtitle}</span>}
      </span>
      {trailing}
      {unread > 0 && (
        <span className="min-w-5 rounded-full bg-volt px-1.5 text-center text-[11px] font-semibold text-on-volt">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}

export type DeliveryStatus = "waiting" | "stored" | "delivered" | "read" | "failed";

const statusText: Record<DeliveryStatus, string> = {
  waiting: "Waiting",
  stored: "Sent to their personal node",
  delivered: "Delivered",
  read: "Read",
  failed: "Not sent",
};

function StatusIcon({ status }: { status: DeliveryStatus }) {
  const cls = "size-3.5";
  if (status === "waiting") return <Clock className={cls} />;
  if (status === "stored") return <Server className={cls} />;
  if (status === "delivered") return <Check className={cls} />;
  if (status === "read") return <CheckCheck className={cn(cls, "text-volt-text")} />;
  return <AlertCircle className={cn(cls, "text-danger")} />;
}

export function MessageItem({
  author,
  color,
  time,
  body,
  status,
  continued,
}: {
  author: string;
  color: string;
  time: string;
  body: string;
  /** Only for your own messages: "Waiting", then "Delivered". */
  status?: DeliveryStatus;
  /** Same author as the message above: no avatar or name. */
  continued?: boolean;
}) {
  return (
    <div className={cn("group flex gap-3 rounded-lg px-4 hover:bg-hover/60", continued ? "py-0.5" : "mt-2 pt-1.5 pb-0.5")}>
      <div className="w-9 shrink-0">
        {!continued && <Avatar name={author} color={color} />}
      </div>
      <div className="min-w-0 flex-1">
        {!continued && (
          <div className="flex items-baseline gap-2">
            <span className="font-medium text-fg">{author}</span>
            <span className="text-[11.5px] text-faint">{time}</span>
          </div>
        )}
        <p data-selectable className="whitespace-pre-wrap break-words leading-relaxed text-fg/90">
          {body}
        </p>
        {status && (
          <span
            className={cn(
              "mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-faint",
              status === "failed" && "text-danger",
            )}
          >
            <StatusIcon status={status} />
            {statusText[status]}
          </span>
        )}
      </div>
    </div>
  );
}

/** Enter sends, Shift+Enter adds a line. */
export const Composer = forwardRef<
  HTMLTextAreaElement,
  {
    placeholder: string;
    onSend: (text: string) => void;
    disabled?: boolean;
    footer?: ReactNode;
  }
>(({ placeholder, onSend, disabled, footer }, ref) => {
  const [text, setText] = useState("");
  const inner = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const send = () => {
    const t = text.trim();
    if (!t || disabled) return;
    onSend(t);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="px-4 pb-4">
      <div className="flex items-end gap-2 rounded-[14px] border border-line bg-surface px-2 py-1.5 focus-within:border-line-strong">
        <button
          type="button"
          aria-label="Attach a photo, video or file"
          title="Photos and files arrive in a later update"
          disabled
          className="flex size-8 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg disabled:opacity-40"
        >
          <Paperclip className="size-4" />
        </button>
        <textarea
          ref={(el) => {
            inner.current = el;
            if (typeof ref === "function") ref(el);
            else if (ref) ref.current = el;
          }}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          className="max-h-[200px] min-h-8 flex-1 resize-none bg-transparent py-1.5 leading-normal text-fg outline-none placeholder:text-faint"
        />
        <button
          type="button"
          aria-label="Send"
          onClick={send}
          disabled={!text.trim() || disabled}
          className="flex size-8 items-center justify-center rounded-lg bg-volt text-on-volt transition-opacity hover:bg-volt-hover disabled:opacity-30"
        >
          <SendHorizontal className="size-4" />
        </button>
      </div>
      {footer && <div className="mt-1.5 px-1 text-[12px] text-faint">{footer}</div>}
    </div>
  );
});
Composer.displayName = "Composer";
