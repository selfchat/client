import type { Member, Role } from "../core/communities";

type Person = Pick<Member, "status" | "roles" | "owner">;
type ListedRole = Pick<Role, "id" | "name" | "listed" | "owner" | "everyone">;

interface Group<T> {
  key: string;
  label: string;
  members: T[];
}

/** Role groups first (people who are around), then everyone else online, then offline. */
export function memberGroups<T extends Person>(c: { members: T[]; roles: ListedRole[] }): Group<T>[] {
  const listed = c.roles.filter((r) => r.listed);
  const groups = new Map<string, Group<T>>();
  for (const role of listed) groups.set(role.id, { key: role.id, label: role.name, members: [] });
  const online: Group<T> = { key: "online", label: "Online", members: [] };
  const offline: Group<T> = { key: "offline", label: "Offline", members: [] };
  for (const member of c.members) {
    const id = member.owner ? "owner" : listed.find((r) => !r.owner && !r.everyone && member.roles.includes(r.id))?.id;
    const group = member.status === "offline" ? offline : (id && groups.get(id)) || online;
    group.members.push(member);
  }
  return [...groups.values(), online, offline].filter((group) => group.members.length);
}
