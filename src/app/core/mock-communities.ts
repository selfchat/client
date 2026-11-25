/**
 * Sample communities for the browser preview (`pnpm dev:browser`, open
 * `/?demo`, then the Communities tab). Nothing here is real: it lets the
 * community layout be tried before communities run on a community server.
 */
import type { Category, Community, Member, MemberStatus, Role, Room } from "./communities";
import type { Message } from "./bindings";

/** Your own entry in each community's members (same as `ME` in communities.ts). */
const ME_ID = "me";

/** The same person has the same id in every community; Bob, Carol and Dave are also friends in the demo. */
export const personId = (name: string) => `person-${name.toLowerCase()}`;

const COLORS = ["#c8f542", "#42d6f5", "#f5a742", "#b07cf5", "#f54291", "#42f5b0", "#7cb8ff", "#ff8fa3", "#5ee6d0", "#f2b544"];
const NAMES = [
  "Alice", "Bob", "Carol", "Dave", "Erin", "Frank", "Grace", "Heidi", "Ivan", "Judy", "Mallory", "Niaj", "Olivia",
  "Peggy", "Rupert", "Sybil", "Trent", "Victor", "Walter", "Xena", "Yara", "Zane", "Amir", "Bea", "Cyrus", "Dina",
];
const colorOf = (name: string) => COLORS[NAMES.indexOf(name) % COLORS.length]!;
const ABOUT: Record<string, string> = {
  Bob: "Climbing, coffee and bad puns. Usually up a hill.",
  Carol: "Reads on trains. Always one chapter behind.",
};

/** Online status spread: some away, some busy, the rest of the tail offline. */
function statusFor(i: number): MemberStatus {
  const cycle: MemberStatus[] = ["online", "online", "away", "online", "busy", "offline", "online", "offline", "offline", "online", "away", "offline"];
  return cycle[i % cycle.length]!;
}

interface Spec {
  id: string;
  name: string;
  color: string;
  address: string;
  muted?: boolean;
  /** Who has which role: role id → names. Everyone else has no role. */
  roles: Role[];
  holders: Record<string, string[]>;
  /** How many people (from NAMES, starting with Alice) are in it. */
  people: string[];
  offline?: string[];
  rooms: {
    /** Rooms outside categories. */
    loose: RoomSpec[];
    categories: { name: string; folded?: boolean; rooms: RoomSpec[] }[];
  };
}

type RoomSpec = {
  id: string;
  name: string;
  kind?: "text" | "voice";
  topic?: string;
  unread?: number;
  mentions?: number;
  muted?: boolean;
  voice?: string[];
};

function build(spec: Spec): Community {
  const members: Member[] = spec.people.map((name, i) => {
    const role = Object.entries(spec.holders).find(([, who]) => who.includes(name))?.[0] ?? null;
    return {
      id: name === "Alice" ? ME_ID : personId(name),
      name,
      color: colorOf(name),
      role,
      // Alice is always around; the others follow the pattern.
      status: name === "Alice" ? "online" : spec.offline?.includes(name) ? "offline" : statusFor(i),
      about: ABOUT[name],
    };
  });
  const rooms: Record<string, Room> = {};
  const room = (r: RoomSpec): string => {
    const id = `${spec.id}-${r.id}`;
    rooms[id] = {
      id,
      name: r.name,
      kind: r.kind ?? "text",
      topic: r.topic,
      unread: r.unread ?? 0,
      mentions: r.mentions ?? 0,
      muted: r.muted ?? false,
      voice: (r.voice ?? []).map(personId),
    };
    return id;
  };
  const loose = spec.rooms.loose.map(room);
  const categories: Category[] = spec.rooms.categories.map((c) => ({
    id: `${spec.id}-cat-${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: c.name,
    folded: c.folded ?? false,
    rooms: c.rooms.map(room),
  }));
  return { id: spec.id, name: spec.name, color: spec.color, address: spec.address, muted: spec.muted ?? false, roles: spec.roles, members, me: ME_ID, rooms, loose, categories };
}

const owner: Role = { id: "owner", name: "Owner", color: "amber", owner: true, manageRooms: true, listed: true };
const moderator: Role = { id: "moderator", name: "Moderators", color: "aqua", manageRooms: true, listed: true };

/** Four communities, with Alice as the owner of one, a moderator in another, and a member of two. */
export function sampleCommunities(): Community[] {
  return [
    build({
      id: "book-club",
      name: "Book club",
      color: "#f2b544",
      address: "books.example.net",
      roles: [owner, moderator, { id: "leads", name: "Reading leads", color: "lilac", manageRooms: false, listed: true }],
      holders: { owner: ["Alice"], moderator: ["Bob"], leads: ["Carol", "Grace", "Olivia"] },
      people: NAMES.slice(0, 24),
      offline: ["Rupert", "Sybil", "Trent", "Victor", "Walter", "Xena", "Yara", "Zane", "Heidi"],
      rooms: {
        loose: [{ id: "announcements", name: "announcements", topic: "News about meetings and picks" }],
        categories: [
          {
            name: "General",
            rooms: [
              { id: "general", name: "general", topic: "Anything about books, and everything else" },
              { id: "recommendations", name: "recommendations", topic: "What should we read next?", unread: 2 },
              { id: "spoilers", name: "spoilers", topic: "Only for people who finished it" },
            ],
          },
          {
            name: "This month",
            rooms: [
              { id: "current-book", name: "current-book", topic: "The Lighthouse Keepers: chapters 1 to 12", unread: 4, mentions: 1 },
              { id: "quotes", name: "quotes", topic: "Lines worth keeping" },
            ],
          },
          {
            name: "Voice",
            rooms: [
              { id: "reading-hour", name: "Reading hour", kind: "voice", voice: ["Bob", "Dave", "Carol"] },
              { id: "lounge", name: "Lounge", kind: "voice" },
            ],
          },
          { name: "Archive", folded: true, rooms: [{ id: "past-picks", name: "past-picks", topic: "Every book we've read" }] },
        ],
      },
    }),
    build({
      id: "photography",
      name: "Photography",
      color: "#42d6f5",
      address: "photos.example.net",
      roles: [owner, moderator, { id: "pros", name: "Regulars", color: "sky", manageRooms: false, listed: true }],
      holders: { owner: ["Carol"], moderator: ["Bob", "Erin"], pros: ["Frank", "Mallory"] },
      people: ["Alice", "Bob", "Carol", "Erin", "Frank", "Grace", "Heidi", "Ivan", "Judy", "Mallory", "Niaj", "Olivia", "Peggy", "Amir", "Bea", "Cyrus", "Dina", "Zane"],
      offline: ["Ivan", "Judy", "Niaj", "Peggy", "Zane"],
      rooms: {
        loose: [{ id: "welcome", name: "welcome", topic: "Say hello and read the pinned rules", unread: 1 }],
        categories: [
          {
            name: "Share",
            rooms: [
              { id: "your-shots", name: "your-shots", topic: "Post your best frames of the week", unread: 7 },
              { id: "feedback", name: "feedback", topic: "Kind, specific critique, please" },
              { id: "gear-talk", name: "gear-talk", topic: "Lenses, tripods and bags" },
            ],
          },
          {
            name: "Challenges",
            rooms: [
              { id: "weekly-theme", name: "weekly-theme", topic: "This week: reflections" },
              { id: "results", name: "results", muted: true },
            ],
          },
          {
            name: "Voice",
            rooms: [
              { id: "critique-night", name: "Critique night", kind: "voice", voice: ["Frank", "Grace"] },
              { id: "editing", name: "Quiet editing", kind: "voice" },
            ],
          },
        ],
      },
    }),
    build({
      id: "weekend-games",
      name: "Weekend games",
      color: "#b07cf5",
      address: "games.example.net",
      roles: [owner, moderator, { id: "hosts", name: "Table hosts", color: "rose", manageRooms: false, listed: true }],
      holders: { owner: ["Dave"], moderator: ["Alice", "Judy"], hosts: ["Erin", "Heidi", "Ivan"] },
      people: NAMES,
      offline: ["Mallory", "Niaj", "Peggy", "Rupert", "Sybil", "Trent", "Victor", "Zane", "Amir"],
      rooms: {
        loose: [{ id: "rules", name: "rules", topic: "House rules, short and friendly" }],
        categories: [
          {
            name: "Chat",
            rooms: [
              { id: "general", name: "general", topic: "Who's playing what this weekend?", unread: 12, mentions: 2 },
              { id: "looking-for-group", name: "looking-for-group", topic: "Need a fourth? Ask here" },
              { id: "memes", name: "memes", muted: true, unread: 9 },
            ],
          },
          {
            name: "Game nights",
            rooms: [
              { id: "board-games", name: "board-games", topic: "Saturday at 19:00" },
              { id: "table-1", name: "Table 1", kind: "voice", voice: ["Bob", "Erin", "Heidi"] },
              { id: "table-2", name: "Table 2", kind: "voice", voice: ["Carol"] },
              { id: "table-3", name: "Table 3", kind: "voice" },
            ],
          },
          { name: "Planning", rooms: [{ id: "schedule", name: "schedule", topic: "Pick a date, add your name" }] },
        ],
      },
    }),
    build({
      id: "garden-swap",
      name: "Garden swap",
      color: "#42f5b0",
      address: "garden.example.net",
      muted: true,
      roles: [owner, moderator],
      holders: { owner: ["Judy"], moderator: ["Carol"] },
      people: ["Alice", "Carol", "Dave", "Judy", "Olivia", "Peggy", "Amir", "Bea", "Cyrus", "Dina", "Erin", "Frank", "Grace", "Heidi", "Ivan"],
      offline: ["Peggy", "Cyrus", "Ivan"],
      rooms: {
        loose: [{ id: "general", name: "general", topic: "Seeds, cuttings and advice", unread: 5 }],
        categories: [
          {
            name: "Swaps",
            rooms: [
              { id: "seeds", name: "seeds", topic: "Offer or ask for seeds" },
              { id: "cuttings", name: "cuttings" },
            ],
          },
          { name: "Voice", rooms: [{ id: "coffee-break", name: "Coffee break", kind: "voice", voice: ["Judy"] }] },
        ],
      },
    }),
  ];
}

/** A voice room's name for the call bar, for the preview's pretend call. */
export function voiceRoomLabel(roomId: string): string | null {
  for (const c of sampleCommunities()) {
    const r = c.rooms[roomId];
    if (r?.kind === "voice") return r.name;
  }
  return null;
}

type Make = (chatId: string, authorId: string, body: string, sentAt: number, extra?: Partial<Message>) => Message;

/** Some messages for the text rooms that have a history. `me` is your own identity. */
export function sampleRoomMessages(make: Make, me: string, now: number): Message[] {
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  const out: Message[] = [];
  const say = (room: string, who: string, body: string, ago: number, extra?: Partial<Message>) =>
    out.push(make(room, who === "Alice" ? me : personId(who), body, now - ago, extra));

  const announcements = "book-club-announcements";
  say(announcements, "Alice", "Welcome to the book club! Our next meeting is on the 14th, at 19:00.", 6 * day);
  say(announcements, "Bob", "Reminder: bring a line you loved from the first twelve chapters.", 2 * day + 3 * hour);

  const general = "book-club-general";
  say(general, "Carol", "Does anyone else read the last page first?", 3 * day);
  say(general, "Dave", "Never. That's a crime.", 3 * day - 4 * min);
  say(general, "Erin", "I do it with every mystery 😅", 3 * day - 9 * min, { reactions: [{ emoji: "😂", count: 2, mine: false, people: [personId("Bob"), personId("Carol")] }] });
  say(general, "Bob", "Found a second-hand shop with a whole shelf of old atlases. Worth a visit.", 5 * hour);
  say(general, "Grace", "Which one? I need a good atlas.", 5 * hour - 3 * min);
  say(general, "Bob", "The one by the station, they open at ten.", 5 * hour - 6 * min, { reactions: [{ emoji: "👍", count: 1, mine: true, people: [me] }] });
  say(general, "Alice", "Let's meet there before the next meeting!", 4 * hour);

  const current = "book-club-current-book";
  say(current, "Carol", "Chapter 9 changed how I see the keeper. I did not expect that.", 26 * hour);
  say(current, "Olivia", "No spoilers past chapter 12 please!", 25 * hour);
  say(current, "Dave", "The storm scene in chapter 7 is my favourite so far.", 3 * hour);
  say(current, "Grace", "@Alice what do you think about the ending of chapter 12?", 2 * hour, { mentions: [me] });
  say(current, "Carol", "I'll bring my copy to the meeting, it has notes in the margins.", 50 * min);
  say(current, "Bob", "Same, mine has coffee stains on every page.", 45 * min);

  const shots = "photography-your-shots";
  say(shots, "Frank", "Morning fog at the lake. Shot on a cheap prime, f/2.", 20 * hour);
  say(shots, "Grace", "That light is unreal. How long did you wait?", 19 * hour);
  say(shots, "Frank", "About forty minutes. Worth it.", 19 * hour - 2 * min);
  say(shots, "Erin", "Bridge at blue hour, handheld at 1/15.", 2 * hour);
  say(shots, "Bob", "Sharp! What's your trick for the shutter?", 90 * min);
  say(shots, "Heidi", "New to this: any tips for shooting through a window?", 40 * min);

  const games = "weekend-games-general";
  say(games, "Dave", "Saturday plan: two tables of the new strategy game, one table of card games.", 8 * hour);
  say(games, "Erin", "I can host table 1.", 7 * hour);
  say(games, "Heidi", "Count me in for table 1!", 7 * hour - 2 * min);
  say(games, "Bob", "I'll bring snacks and a spare deck.", 6 * hour);
  say(games, "Carol", "Is anyone up for a short co-op game before the main round?", 90 * min);
  say(games, "Dave", "@Alice can you check the schedule room? I think the time is wrong.", 20 * min, { mentions: [me] });

  const rules = "weekend-games-rules";
  say(rules, "Dave", "Be kind. No spoiling twists. Say if you need to leave a game early.", 30 * day);

  const garden = "garden-swap-general";
  say(garden, "Judy", "Spare tomato seedlings this Saturday, free to a good home!", 4 * hour);
  say(garden, "Olivia", "Yes please, I'll bring jars for mint cuttings.", 3 * hour);
  return out;
}
