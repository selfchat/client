/**
 * What you can do with a person, wherever they show up: add them as a
 * friend, remove them, block or unblock them.
 */
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, EyeOff, Eye, MessageCircle, ShieldCheck, UserMinus, UserPlus } from "@selfchat/ui/icons";
import { Avatar, toast } from "@selfchat/ui";
import { api, errorMessage, type Contact } from "../core/api";
import { findMember } from "../core/communities";
import { qk } from "../core/queries";
import { inGroups, type MenuAbout, type MenuItem } from "./menu";

/** Friend, unfriend, block and unblock, with the lists kept fresh. */
export function usePeopleActions() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.contacts });
    void qc.invalidateQueries({ queryKey: qk.chats });
    void qc.invalidateQueries({ queryKey: ["blocked"] });
    void qc.invalidateQueries({ queryKey: ["ignored"] });
  };
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      alert(errorMessage(e));
    } finally {
      refresh();
    }
  };
  return {
    message: (chatId: string) => void navigate({ to: "/direct/$chatId", params: { chatId } }),
    /** Opens a direct chat with someone from a community you share. They hear nothing until you write. */
    messageMember: (c: Contact) =>
      run(async () => {
        const chat = await api.meetMember(c.identityId, c.name, false);
        void navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
      }),
    /** Sends someone from a community you share a friend request, and stays where you are. */
    requestMember: (c: Contact) =>
      run(async () => {
        await api.meetMember(c.identityId, c.name, true);
        toast({ id: "friend-request", text: `Friend request sent to ${c.name}` });
      }),
    befriend: (c: Contact) =>
      run(async () => {
        const chat = findMember(c.identityId) ? await api.meetMember(c.identityId, c.name, true) : await api.befriend(c.identityId);
        void navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
      }),
    removeFriend: (c: Contact) =>
      confirm(`Remove ${c.name} from your friends? Your chats with them stay.`) && run(() => api.removeFriend(c.identityId)),
    block: (c: Contact) =>
      confirm(`Block ${c.name}? They won't be able to message you or see your status, and they won't be told.`) &&
      run(() => api.block(c.identityId)),
    unblock: (c: Contact) => run(() => api.unblock(c.identityId)),
    ignore: (c: Contact, on: boolean) => run(() => api.ignorePerson(c.identityId, on)),
    approve: (c: Contact) => run(() => api.approveRequest(c.identityId)),
    decline: (c: Contact) =>
      run(async () => {
        await api.declineRequest(c.identityId);
        void navigate({ to: "/direct" });
      }),
    acceptInvite: (chatId: string) =>
      run(async () => {
        await api.acceptInvite(chatId);
        void navigate({ to: "/direct/$chatId", params: { chatId } });
      }),
    declineInvite: (chatId: string) =>
      run(async () => {
        await api.declineInvite(chatId, false);
        void navigate({ to: "/direct" });
      }),
    blockInviter: (chatId: string, inviter: Contact) =>
      confirm(`Block ${inviter.name} and leave the group? They won't be able to message you or add you to groups, and they won't be told.`) &&
      run(async () => {
        await api.declineInvite(chatId, true);
        void navigate({ to: "/direct" });
      }),
    declineAll: (count: number) =>
      confirm(`Decline all ${count} requests? Nobody is told.`) && run(() => api.declineAllRequests()),
  };
}

/** The menu items for a person. `friendOnly` leaves out Ignore and Block,
 * for a menu that already has them (a direct chat's, as "Block Alice"). */
export function personItems(
  c: Contact,
  actions: ReturnType<typeof usePeopleActions>,
  { chatId, friendOnly = false }: { chatId?: string; friendOnly?: boolean } = {},
): MenuItem[] {
  const remove = c.friend && { label: "Remove friend", icon: <UserMinus />, run: () => void actions.removeFriend(c), danger: true };
  const add = !c.friend && !c.blocked && { label: "Add friend", icon: <UserPlus />, run: () => void actions.befriend(c) };
  // Unblock stays: a blocked person's chat has no Ignore or Block of its own.
  if (friendOnly && !c.blocked) return inGroups([add, remove]);
  return inGroups(
    [chatId && !c.blocked && { label: "Message", icon: <MessageCircle />, run: () => actions.message(chatId) }, add],
    [
      !c.blocked &&
        (c.ignored
          ? { label: "Stop ignoring", icon: <Eye />, run: () => void actions.ignore(c, false) }
          : { label: "Ignore", icon: <EyeOff />, run: () => void actions.ignore(c, true) }),
      remove,
      c.blocked
        ? { label: "Unblock", icon: <ShieldCheck />, run: () => void actions.unblock(c) }
        : { label: "Block", icon: <Ban />, run: () => void actions.block(c), danger: true },
    ],
  );
}

/** A person across the top of their right-click menu. */
export function aboutPerson(p: { name: string; color: string; avatar?: string | null }): MenuAbout {
  return { name: p.name, color: p.color, picture: <Avatar name={p.name} color={p.color} src={p.avatar} size="xs" /> };
}
