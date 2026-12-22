/**
 * Sample communities for the browser preview (`pnpm dev:browser`, open
 * `/?demo`, then the Communities tab). Nothing here is real: it lets the
 * community layout be tried before communities run on a community server.
 */
import { OWNER_ROLE, recompute, type Category, type Community, type Member, type MemberStatus, type Role, type Channel } from "./communities";
import { EVERYONE, type Permission } from "../lib/permissions";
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
/** `?demo=crowd`: Reading hour is full, to see how voice channels look with many people in them. */
export const CROWD = typeof location !== "undefined" && new URLSearchParams(location.search).get("demo") === "crowd";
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
  /** Its roles besides the owner and everyone, highest first. */
  roles: Role[];
  /** Who has which role: role id → names ("owner" for the owner). Everyone else has no role. */
  holders: Record<string, string[]>;
  /** How many people (from NAMES, starting with Alice) are in it. */
  people: string[];
  offline?: string[];
  /** Its community server isn't answering. */
  serverOffline?: boolean;
  /** What people in it are playing: name → game and for how many minutes. */
  playing?: Record<string, [string, number]>;
  /** Its own emoji, instead of the book club's. */
  emoji?: string[];
  channels: {
    /** Channels outside categories. */
    loose: ChannelSpec[];
    categories: { name: string; folded?: boolean; channels: ChannelSpec[] }[];
  };
}

type ChannelSpec = {
  id: string;
  name: string;
  kind?: "text" | "voice";
  topic?: string;
  unread?: number;
  mentions?: number;
  muted?: boolean;
  voice?: string[];
  /** Only for people given a way in. */
  private?: boolean;
};

function build(spec: Spec): Community {
  const members: Member[] = spec.people.map((name, i) => {
    const held = Object.entries(spec.holders).filter(([, who]) => who.includes(name)).map(([id]) => id);
    return {
      id: name === "Alice" ? ME_ID : personId(name),
      name,
      color: colorOf(name),
      owner: held.includes("owner"),
      roles: held.filter((id) => id !== "owner"),
      // Worked out by `recompute`.
      role: null,
      rank: 0,
      roleColor: null,
      // Alice is always around; the others follow the pattern.
      status: name === "Alice" ? "online" : spec.offline?.includes(name) ? "offline" : statusFor(i),
      phone: i % 4 === 2,
      about: ABOUT[name],
    };
  });
  const channels: Record<string, Channel> = {};
  const channel = (r: ChannelSpec): string => {
    const id = `${spec.id}-${r.id}`;
    channels[id] = {
      id,
      name: r.name,
      kind: r.kind ?? "text",
      topic: r.topic,
      unread: r.unread ?? 0,
      mentions: r.mentions ?? 0,
      muted: r.muted ?? false,
      voice: (r.voice ?? []).map(personId),
      followsCategory: !r.private,
      // A private channel: everyone is kept out, except those given a way in.
      overrides: r.private ? [{ who: { kind: "role", id: EVERYONE }, deny: ["viewChannel"] }] : [],
      can: [],
    };
    return id;
  };
  const loose = spec.channels.loose.map(channel);
  const categories: Category[] = spec.channels.categories.map((c) => ({
    id: `${spec.id}-cat-${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: c.name,
    folded: c.folded ?? false,
    channels: c.channels.map(channel),
    overrides: [],
    can: [],
  }));
  const roles = [OWNER_ROLE, ...spec.roles.map((r, i) => ({ ...r, position: spec.roles.length - i })), everyone];
  return recompute({
    id: spec.id,
    name: spec.name,
    color: spec.color,
    address: spec.address,
    muted: spec.muted ?? false,
    roles,
    members,
    me: ME_ID,
    channels,
    loose,
    categories,
    offline: spec.serverOffline,
    can: [],
    picture: new URL(`./mock-pictures/${spec.id}.webp`, import.meta.url).href,
    playing: Object.fromEntries(
      Object.entries(spec.playing ?? (spec.people.includes("Erin") ? { Erin: ["Chess", 25] as [string, number] } : {})).map(([name, [title, minutes]]) => [
        personId(name),
        { title, details: "", join: "", started: Math.floor(Date.now() / 1000) - minutes * 60 },
      ]),
    ),
    // Every sample community has a few emoji of its own (pictures drawn by mock.ts).
    emoji: spec.serverOffline ? [] : (spec.emoji ?? SAMPLE_EMOJI).map((name) => ({ id: `${spec.id}-emoji-${name}`, name, file: `demo-emoji-${name}` })),
    canSearch: !spec.serverOffline,
    canHaveEmoji: !spec.serverOffline,
    serverCan: {
      roleColors: !spec.serverOffline,
      serverVersion: !spec.serverOffline,
      pictures: !spec.serverOffline,
      bans: !spec.serverOffline,
      moderatorLog: !spec.serverOffline,
      deleteCommunity: !spec.serverOffline,
    },
  });
}

/** The sample communities' own emoji. */
export const SAMPLE_EMOJI = ["bookworm", "teatime", "plot_twist", "five_stars"];

const EVERYONE_CAN: Permission[] = ["viewChannel", "sendMessages", "attachFiles", "addReactions", "joinVoice", "speak", "invite"];
const everyone: Role = { id: EVERYONE, name: "everyone", color: null, everyone: true, position: 0, permissions: EVERYONE_CAN, listed: false };
const moderator: Role = {
  id: "moderator",
  name: "Moderators",
  color: "aqua",
  position: 0,
  permissions: ["mentionEveryone", "manageMessages", "muteOthers", "moveOthers", "manageChannels", "removeMembers", "banMembers"],
  listed: true,
};
const plain = (id: string, name: string, color: Role["color"]): Role => ({ id, name, color, position: 0, permissions: [], listed: true });

/** Six communities, with Alice as the owner of one, a moderator in another, and a member of the rest; one's server isn't answering. */
export function sampleCommunities(): Community[] {
  return [
    build({
      id: "book-club",
      name: "Book club",
      color: "#f2b544",
      address: "books.example.net",
      roles: [moderator, plain("leads", "Reading leads", "lilac")],
      holders: { owner: ["Alice"], moderator: ["Bob"], leads: ["Carol", "Grace", "Olivia"] },
      people: NAMES.slice(0, 24),
      offline: CROWD ? ["Xena", "Yara"] : ["Rupert", "Sybil", "Trent", "Victor", "Walter", "Xena", "Yara", "Zane", "Heidi"],
      channels: {
        loose: [{ id: "announcements", name: "announcements", topic: "News about meetings and picks" }],
        categories: [
          {
            name: "General",
            channels: [
              { id: "general", name: "general", topic: "Anything about books, and everything else" },
              { id: "recommendations", name: "recommendations", topic: "What should we read next?", unread: 2 },
              { id: "spoilers", name: "spoilers", topic: "Only for people who finished it", private: true },
            ],
          },
          {
            name: "This month",
            channels: [
              { id: "current-book", name: "current-book", topic: "The Lighthouse Keepers: chapters 1 to 12", unread: 4, mentions: 1 },
              { id: "quotes", name: "quotes", topic: "Lines worth keeping" },
            ],
          },
          {
            name: "Voice",
            channels: [
              { id: "reading-hour", name: "Reading hour", kind: "voice", voice: CROWD ? NAMES.slice(1, 18) : ["Bob", "Dave", "Carol"] },
              { id: "lounge", name: "Lounge", kind: "voice" },
            ],
          },
          { name: "Archive", folded: true, channels: [{ id: "past-picks", name: "past-picks", topic: "Every book we've read" }] },
        ],
      },
    }),
    build({
      id: "last-light",
      name: "Last Light Squad",
      color: "#ff7a59",
      address: "lastlight.example.net",
      roles: [moderator, plain("captains", "Squad captains", "amber"), plain("streamers", "Streamers", "lilac")],
      holders: { owner: ["Dave"], moderator: ["Alice", "Judy"], captains: ["Bob", "Heidi"], streamers: ["Erin", "Frank"] },
      // In this order, so that everyone in voice or in a game is around (see `statusFor`).
      people: ["Alice", "Bob", "Carol", "Erin", "Mallory", "Niaj", "Frank", "Peggy", "Rupert", "Heidi", "Bea", "Sybil", "Dave", "Grace", "Judy", "Olivia", "Cyrus", "Trent", "Amir", "Victor", "Walter", "Dina", "Xena", "Zane", "Yara"],
      playing: { Bob: ["VoxeLibre", 72], Heidi: ["VoxeLibre", 64], Erin: ["VoxeLibre", 58], Grace: ["SuperTuxKart", 18], Frank: ["SuperTuxKart", 21], Olivia: ["SuperTuxKart", 12], Amir: ["0 A.D.", 40] },
      emoji: ["gg", "clutch", "build_time", "one_more"],
      channels: {
        loose: [
          { id: "announcements", name: "announcements", topic: "Build nights, kart cups and server news" },
          { id: "rules", name: "rules", topic: "Play hard, be kind" },
        ],
        categories: [
          {
            name: "Squad chat",
            channels: [
              { id: "general", name: "general", topic: "Whatever's on your mind", unread: 6 },
              { id: "looking-for-squad", name: "looking-for-squad", topic: "Say what you play and when", unread: 3, mentions: 1 },
              { id: "clips", name: "clips", topic: "Your best moments, and your worst" },
              { id: "builds", name: "builds", topic: "Castles, farms and bad ideas" },
            ],
          },
          {
            name: "Voice",
            channels: [
              { id: "squad-one", name: "Squad one", kind: "voice", voice: ["Bob", "Frank", "Heidi", "Erin", "Dave"] },
              { id: "squad-two", name: "Squad two", kind: "voice", voice: ["Grace", "Olivia"] },
              { id: "chill", name: "Chill", kind: "voice" },
            ],
          },
          { name: "Events", channels: [{ id: "build-night", name: "build-night", topic: "Friday at 20:00: the castle" }, { id: "kart-cup", name: "kart-cup", topic: "Sign up by Saturday" }] },
        ],
      },
    }),
    build({
      id: "photography",
      name: "Photography",
      color: "#42d6f5",
      address: "photos.example.net",
      roles: [moderator, plain("pros", "Regulars", "#ff9f5a")],
      holders: { owner: ["Carol"], moderator: ["Bob", "Erin"], pros: ["Frank", "Mallory"] },
      people: ["Alice", "Bob", "Carol", "Erin", "Frank", "Grace", "Heidi", "Ivan", "Judy", "Mallory", "Niaj", "Olivia", "Peggy", "Amir", "Bea", "Cyrus", "Dina", "Zane"],
      offline: ["Ivan", "Judy", "Niaj", "Peggy", "Zane"],
      channels: {
        loose: [{ id: "welcome", name: "welcome", topic: "Say hello and read the pinned rules", unread: 1 }],
        categories: [
          {
            name: "Share",
            channels: [
              { id: "your-shots", name: "your-shots", topic: "Post your best frames of the week", unread: 7 },
              { id: "feedback", name: "feedback", topic: "Kind, specific critique, please" },
              { id: "gear-talk", name: "gear-talk", topic: "Lenses, tripods and bags" },
            ],
          },
          {
            name: "Challenges",
            channels: [
              { id: "weekly-theme", name: "weekly-theme", topic: "This week: reflections" },
              { id: "results", name: "results", muted: true },
            ],
          },
          {
            name: "Voice",
            channels: [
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
      roles: [moderator, plain("hosts", "Table hosts", "rose")],
      holders: { owner: ["Dave"], moderator: ["Alice", "Judy"], hosts: ["Erin", "Heidi", "Ivan"] },
      people: NAMES,
      offline: ["Mallory", "Niaj", "Peggy", "Rupert", "Sybil", "Trent", "Victor", "Zane", "Amir"],
      channels: {
        loose: [{ id: "rules", name: "rules", topic: "House rules, short and friendly" }],
        categories: [
          {
            name: "Chat",
            channels: [
              { id: "general", name: "general", topic: "Who's playing what this weekend?", unread: 12, mentions: 2 },
              { id: "looking-for-group", name: "looking-for-group", topic: "Need a fourth? Ask here" },
              { id: "memes", name: "memes", muted: true, unread: 9 },
            ],
          },
          {
            name: "Game nights",
            channels: [
              { id: "board-games", name: "board-games", topic: "Saturday at 19:00" },
              { id: "table-1", name: "Table 1", kind: "voice", voice: ["Bob", "Erin", "Heidi"] },
              { id: "table-2", name: "Table 2", kind: "voice", voice: ["Carol"] },
              { id: "table-3", name: "Table 3", kind: "voice" },
            ],
          },
          { name: "Planning", channels: [{ id: "schedule", name: "schedule", topic: "Pick a date, add your name" }] },
        ],
      },
    }),
    build({
      id: "garden-swap",
      name: "Garden swap",
      color: "#42f5b0",
      address: "garden.example.net",
      muted: true,
      roles: [moderator],
      holders: { owner: ["Judy"], moderator: ["Carol"] },
      people: ["Alice", "Carol", "Dave", "Judy", "Olivia", "Peggy", "Amir", "Bea", "Cyrus", "Dina", "Erin", "Frank", "Grace", "Heidi", "Ivan"],
      offline: ["Peggy", "Cyrus", "Ivan"],
      channels: {
        loose: [{ id: "general", name: "general", topic: "Seeds, cuttings and advice", unread: 5 }],
        categories: [
          {
            name: "Swaps",
            channels: [
              { id: "seeds", name: "seeds", topic: "Offer or ask for seeds" },
              { id: "cuttings", name: "cuttings" },
            ],
          },
          { name: "Voice", channels: [{ id: "coffee-break", name: "Coffee break", kind: "voice", voice: ["Judy"] }] },
        ],
      },
    }),
    build({
      id: "film-nights",
      name: "Film nights",
      color: "#7cb8ff",
      address: "films.example.net",
      serverOffline: true,
      roles: [moderator],
      holders: { owner: ["Frank"] },
      people: ["Alice", "Bob", "Frank", "Grace", "Heidi"],
      channels: {
        loose: [{ id: "general", name: "general", topic: "What to watch next" }],
        categories: [],
      },
    }),
  ];
}

/** A voice channel's name for the corner, for the preview's pretend call. */
export function voiceChannelLabel(channelId: string): string | null {
  for (const c of sampleCommunities()) {
    const r = c.channels[channelId];
    if (r?.kind === "voice") return r.name;
  }
  return null;
}

/** What people in a sample voice channel are playing: identity → game. */
export function voiceChannelGames(channelId: string): Community["playing"] {
  for (const c of sampleCommunities()) {
    const r = c.channels[channelId];
    if (r?.kind === "voice") return Object.fromEntries(r.voice.flatMap((p) => (c.playing[p] ? [[p, c.playing[p]]] : [])));
  }
  return {};
}

/** Who's in a sample voice channel. */
export function voiceChannelPeople(channelId: string): string[] {
  for (const c of sampleCommunities()) {
    const r = c.channels[channelId];
    if (r?.kind === "voice") return r.voice;
  }
  return [];
}

/** A sample picture on a message; mock.ts draws it by its id. */
export const samplePhoto = (id: string, name: string, width: number, height: number): Message["attachments"][number] => ({
  id, name, mime: "image/jpeg", size: 1_400_000, width, height, ready: true, fetching: false, progress: 1, thumb: null,
});

type Make = (chatId: string, authorId: string, body: string, sentAt: number, extra?: Partial<Message>) => Message;

/** Some messages for the text channels that have a history. `me` is your own identity. */
export function sampleChannelMessages(make: Make, me: string, now: number): Message[] {
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  const out: Message[] = [];
  const say = (channel: string, who: string, body: string, ago: number, extra?: Partial<Message>) =>
    out.push(make(channel, who === "Alice" ? me : personId(who), body, now - ago, extra));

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

  const squad = "last-light-general";
  say(squad, "Dave", "New world's up! Friday at 20:00 we finish the castle. We are not living in a dirt hut again.", 7 * hour);
  say(squad, "Bob", "The dirt hut was cosy.", 6 * hour, { reactions: [{ emoji: "😂", count: 4, mine: true, people: [me, personId("Erin"), personId("Heidi"), personId("Frank")] }] });
  say(squad, "Heidi", "Found a valley with a river running right through it. Come and see before Frank floods it.", 5 * hour);
  say(squad, "Erin", "On my way. I'll stream it in Squad one if anyone wants to watch.", 5 * hour - 3 * min, { reactions: [{ emoji: "🔥", count: 3, mine: false, people: [personId("Bob"), personId("Dave"), personId("Judy")] }] });
  say(squad, "Frank", "Quick kart race first? I need to win something this week.", 2 * hour);
  say(squad, "Grace", "We're already racing in Squad two. Come and lose.", 2 * hour - 4 * min, { reactions: [{ emoji: "🏁", count: 2, mine: false, people: [personId("Olivia"), personId("Frank")] }] });
  say(squad, "Alice", "Give me five minutes, the kettle's on.", 35 * min);

  const lfs = "last-light-looking-for-squad";
  say(lfs, "Amir", "Anyone up for 0 A.D. tonight? Two spots left, beginners welcome.", 3 * hour);
  say(lfs, "Olivia", "@Alice we need a fourth for the kart cup, are you in?", 40 * min, { mentions: [me] });

  const shots = "photography-your-shots";
  say(shots, "Frank", "Morning at the lake. Shot on a cheap prime, f/2.", 20 * hour, { attachments: [samplePhoto("demo-photo-1", "lake.jpg", 1600, 1200)], reactions: [{ emoji: "😍", count: 5, mine: true, people: [me, personId("Grace"), personId("Bob"), personId("Erin"), personId("Carol")] }] });
  say(shots, "Grace", "That light is unreal. How long did you wait?", 19 * hour);
  say(shots, "Frank", "About forty minutes. Worth it.", 19 * hour - 2 * min);
  say(shots, "Erin", "Blue hour over the ridge, handheld at 1/15.", 2 * hour);
  say(shots, "Bob", "Sharp! What's your trick for the shutter?", 90 * min);
  say(shots, "Heidi", "New to this: any tips for shooting through a window?", 40 * min);

  const games = "weekend-games-general";
  say(games, "Dave", "Saturday plan: two tables of the new strategy game, one table of card games.", 8 * hour);
  say(games, "Erin", "I can host table 1.", 7 * hour);
  say(games, "Heidi", "Count me in for table 1!", 7 * hour - 2 * min);
  say(games, "Bob", "I'll bring snacks and a spare deck.", 6 * hour);
  say(games, "Carol", "Is anyone up for a short co-op game before the main round?", 90 * min);
  say(games, "Dave", "@Alice can you check the schedule channel? I think the time is wrong.", 20 * min, { mentions: [me] });

  const rules = "weekend-games-rules";
  say(rules, "Dave", "Be kind. No spoiling twists. Say if you need to leave a game early.", 30 * day);

  const garden = "garden-swap-general";
  say(garden, "Judy", "Spare tomato seedlings this Saturday, free to a good home!", 4 * hour);
  say(garden, "Olivia", "Yes please, I'll bring jars for mint cuttings.", 3 * hour);

  const films = "film-nights-general";
  say(films, "Frank", "Next week: something old and black-and-white. Ideas?", 2 * day);
  say(films, "Grace", "Anything with a train in it.", 2 * day - 10 * min);
  return out;
}
