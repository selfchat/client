import { useParams } from "@tanstack/react-router";
import { ChevronRight, Hash, MessageCircle, Users } from "@selfchat/ui/icons";
import { useLinkedPlace, useOpenMessageLink } from "../core/message-links";
import { parseMessageLink } from "../lib/message-links";

/**
 * A message link in a message: the chat or channel it goes to, by the name
 * you know it by. Click it to go to the message.
 */
export function MessageLinkChip({ link: text }: { link: string }) {
  const link = parseMessageLink(text);
  const place = useLinkedPlace(link);
  const open = useOpenMessageLink();
  const here = useParams({ strict: false }).communityId;
  if (!link || !place) {
    return (
      <span className="rounded-md bg-hover px-1.5 py-px text-muted" data-tooltip="You aren't in the chat this message is in">
        A message you can't open
      </span>
    );
  }
  const group = place.kind === "chat" && place.chat.kind === "group";
  const name = place.kind === "channel" ? place.channel.name : group ? place.chat.title : (place.chat.members[0]?.name ?? place.chat.title);
  // Which community, when it isn't the one you're looking at.
  const community = place.kind === "channel" && place.community.id !== here ? place.community.name : null;
  return (
    <a
      href={text}
      onClick={(e) => {
        e.preventDefault();
        open(text);
      }}
      aria-label={`Go to ${link.fileId ? "a file" : "a message"} in ${community ? `${community}, ` : ""}${name}`}
      data-tooltip={link.fileId ? "Go to the file" : "Go to the message"}
      className="inline-flex max-w-full items-center gap-1 rounded-md bg-volt-soft px-1.5 py-px align-bottom font-medium text-volt-text hover:underline [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {community && (
        <>
          <span className="truncate">{community}</span>
          <ChevronRight className="opacity-60" />
        </>
      )}
      {place.kind === "channel" ? <Hash /> : group ? <Users /> : null}
      <span className="truncate">{name}</span>
      <ChevronRight className="opacity-60" />
      <MessageCircle />
    </a>
  );
}
