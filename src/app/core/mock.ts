/**
 * Browser preview of selfchat-core, so the UI runs with `pnpm dev:browser`
 * and no Rust build. Data lives in this browser's localStorage only, and
 * nothing here is encrypted: it is for designing screens, not for chatting.
 */
import { findMember, memberContact } from "./communities";
import type {
  CallInfo,
  CoreEvent,
  DeviceInfo,
  MailboxOfferInfo,
  AppState,
  ChatSummary,
  CheckItem,
  Contact,
  Message,
  NetworkStatus,
  Profile,
  Settings,
  MailboxDetails,
  MailboxSetupState,
  Mailbox,
  GifInfo,
} from "./bindings";
import type { CoreApi } from "./api";
import { CoreError } from "./errors";
import { CAN_DO_VIDEO, VideoSender } from "../lib/video-codec";
import { withSender } from "../lib/video-frame";
import { backupMocks, demoBackups } from "./mock-backups";
import { mockCaptureSources, mockCaptureStream } from "./mock-capture";
import { CROWD, personId, sampleChannelMessages, samplePhoto, voiceChannelGames, voiceChannelLabel, voiceChannelPeople } from "./mock-communities";
import { GAME_SCENES, GAME_SIZE } from "./mock-games";

const KEY = "selfchat-preview-v1";

/** The preview's simulated call, and who hears about it changing. */
let mockCall: import("./bindings").CallInfo | null = null;
let mockCallSent = 0;
let mockMicBeforeDeaf = true;
/** Your microphone and sound from the last call: the next call starts the same way. */
const mockSwitches = { microphone: true, deafened: false };
/** Push to talk held, in the preview. */
let mockTalking = false;
let mockVideo: import("./bindings").VideoSettings = { camera: null, cameraName: null, maxHeight: 0, maxFps: 0, hardwareAcceleration: true, codec: null };
let mockVoice: import("./bindings").VoiceSettings = {
  inputMode: "voiceActivity",
  automaticSensitivity: true,
  sensitivityDb: -45,
  processing: { noiseSuppression: true, noiseStrength: "moderate", echoCancellation: true, automaticGain: true },
};
const mockVolumes: Record<string, number> = {};
let mockMicTest: { hear: boolean } | null = null;
/**
 * `?demo=call-reconnect`, `call-dropped` and `call-unstable`: what happens
 * to the connection a few seconds into a call.
 * `?demo=new-device`: a device you didn't add signed in to your account.
 * `?demo=call-screen`: the other person shares their screen, camera off.
 * `?demo=call-quiet`: the other person sends no video, to try sharing yours.
 * `?demo=crowd`: the Reading hour voice channel is full, and four people there share screens.
 */
let mockScenario: string | null = null;
/** Group calls going on in the preview, by chat: when they started and who's in them (you too, once you've joined). */
const mockGroupCalls = new Map<string, { call: string; startedAt: number; people: string[] }>();
/** The preview's pretend microphones and speakers. */
let mockDevices: import("./bindings").CallDevices = {
  microphones: [
    { id: "mic-headset", name: "Headset microphone" },
    { id: "mic-webcam", name: "Webcam microphone" },
    // Another app's output, to show the processing hint.
    { id: "mic-virtual", name: "Virtual microphone (noise suppression)" },
  ],
  speakers: [
    { id: "spk-headset", name: "Headset" },
    { id: "spk-built-in", name: "Built-in speakers" },
  ],
  microphone: null,
  speaker: null,
  systemMicrophone: "Headset microphone",
  systemSpeaker: "Headset",
  microphoneVolume: 100,
  speakerVolume: 100,
};
function emitMock(e: CoreEvent) {
  for (const l of listeners) l(e);
}

/** Changes the preview's call, if it's still the same one, and says so. */
function changeMockCall(id: string, change: (call: import("./bindings").CallInfo) => import("./bindings").CallInfo) {
  if (mockCall?.id !== id) return;
  mockCall = change(mockCall);
  emitMock({ kind: "call" });
}

/** The preview's video watchers, and the sample cameras and screens sending to them. */
const mockVideoWatchers = new Set<(bytes: Uint8Array) => void>();
/** Sample tracks running, by person and track, each with its stop. */
const mockTracks = new Map<string, () => void>();
const mockSenders = new Map<string, VideoSender>();

/** Stops every sample track: the call is over. */
function stopMockVideo() {
  for (const stop of [...mockTracks.values()]) stop();
}

/** Sets one person's camera or screen flag in the preview's call. */
function setMockTrack(id: string, who: string, track: "camera" | "screen", on: boolean) {
  changeMockCall(id, (c) => ({ ...c, people: c.people.map((p) => (p.identity === who ? { ...p, [track]: on } : p)) }));
}

/**
 * Runs a sample track for someone in the preview's call: a canvas drawn
 * `fps` times a second, sent through the real encoder and decoder, so video
 * calls can be tried without a camera. Stops when the call does, or after
 * `forMs`.
 */
function runMockTrack(id: string, who: string, track: "camera" | "screen", size: [number, number], fps: number, draw: (ctx: CanvasRenderingContext2D, t: number) => void, forMs?: number) {
  const key = `${who}:${track}`;
  if (!CAN_DO_VIDEO || mockTracks.has(key) || mockCall?.id !== id) return;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = size;
  const ctx = canvas.getContext("2d")!;
  const sender = new VideoSender(track, { maxHeight: size[1], maxFps: fps }, async (bytes) => {
    const m = withSender(who, bytes);
    for (const w of mockVideoWatchers) w(m);
    return { keyframe: false, skipped: false };
  });
  const t0 = performance.now();
  const stop = () => {
    clearInterval(timer);
    clearTimeout(ending);
    sender.close();
    mockTracks.delete(key);
    mockSenders.delete(key);
    setMockTrack(id, who, track, false);
  };
  const timer = setInterval(() => {
    if (mockCall?.id !== id) return stop();
    const t = (performance.now() - t0) / 1000;
    draw(ctx, t);
    sender.encode(new VideoFrame(canvas, { timestamp: Math.round(t * 1_000_000) }));
  }, 1000 / fps);
  const ending = forMs ? setTimeout(stop, forMs) : undefined;
  mockTracks.set(key, stop);
  mockSenders.set(key, sender);
  setMockTrack(id, who, track, true);
}

/** Someone's sample camera: a ball in their colour moving about, with their name and the time. */
function startMockCamera(id: string, who: string) {
  const person = db.contacts.find((c) => c.identityId === who);
  const phase = (who.charCodeAt(0) % 7) / 2;
  runMockTrack(id, who, "camera", [640, 360], 24, (ctx, t) => {
    ctx.fillStyle = "#1b1d1a";
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = person?.color ?? "#c8f542";
    ctx.beginPath();
    ctx.arc(320 + Math.sin(t + phase) * 200, 180 + Math.cos((t + phase) * 1.3) * 90, 46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f2f2ee";
    ctx.font = "600 22px system-ui, sans-serif";
    ctx.fillText(`${person?.name ?? "Someone"}'s camera (sample)`, 24, 40);
    ctx.font = "16px system-ui, sans-serif";
    ctx.fillText(new Date().toLocaleTimeString(), 24, 336);
  });
}

/** Sample pages someone might share. */
const MOCK_PAGES = [
  ["Packing list", "", "• Tent and pegs", "• Stove and gas", "• Torches (charged)", "• Sunscreen", "• Warm jackets", "• Cards and snacks", "", "Leaving Saturday at 8, fuel stop at the bridge."],
  ["Route", "", "1. Ring road to the bridge", "2. Fuel stop, 20 minutes", "3. Mountain pass (slow)", "4. Campsite gate closes at 6", "", "About 3 hours with stops."],
];

/** Someone shares a sample screen (a page of text that scrolls) for a while, then stops. */
function startMockScreen(id: string, who: string, page = 0, forMs = 20_000) {
  const lines = MOCK_PAGES[page % MOCK_PAGES.length]!;
  runMockTrack(
    id,
    who,
    "screen",
    [1280, 720],
    15,
    (ctx, t) => {
      ctx.fillStyle = page % 2 ? "#eef3fb" : "#f6f5f0";
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = "#1b1d1a";
      lines.forEach((line, i) => {
        ctx.font = i === 0 ? "600 40px system-ui, sans-serif" : "28px system-ui, sans-serif";
        ctx.fillText(line, 96, 120 + i * 52 - ((t * 12) % 40));
      });
    },
    forMs,
  );
}

/** Someone streams the sample game they're playing. */
function startMockGame(id: string, who: string, title: string, forMs: number) {
  runMockTrack(id, who, "screen", GAME_SIZE, 30, GAME_SCENES[title]!, forMs);
}

/** What the chosen scenario does to a call once it's talking. */
function playMockScenario(id: string) {
  // A direct call: a moment in, the other person turns their camera on,
  // and a little later shares their screen for a while. (A group call's
  // people do theirs as they join.)
  const other = mockCall?.group ? null : (mockCall?.people[0]?.identity ?? mockCall?.friendId);
  if (mockScenario === "call-quiet") {
    // `?demo=call-quiet`: they send no video, so you can try sharing yours.
  } else if (other && mockScenario === "call-screen") {
    // `?demo=call-screen`: only their screen, from the start, for a long while.
    setTimeout(() => startMockScreen(id, other, 0, 10 * 60_000), 1500);
  } else if (other) {
    setTimeout(() => startMockCamera(id, other), 1500);
    setTimeout(() => startMockScreen(id, other), 8000);
  }
  const everyone = (patch: Partial<import("./bindings").CallPerson>, first = false) => (call: import("./bindings").CallInfo) => ({
    ...call,
    people: call.people.map((p, i) => (!first || i === 0 ? { ...p, ...patch } : p)),
  });
  if (mockScenario === "call-unstable") {
    setTimeout(() => changeMockCall(id, (c) => ({ ...everyone({ quality: "poor" }, c.group)(c), quality: "poor" })), 8000);
    setTimeout(() => changeMockCall(id, (c) => ({ ...everyone({ quality: "excellent" })(c), quality: "excellent" })), 20000);
  }
  if (mockScenario === "call-reconnect" || mockScenario === "call-dropped") {
    // A direct call loses its connection; in a group, one person does.
    const lose = (reconnecting: boolean) =>
      changeMockCall(id, (c) => ({
        ...everyone({ reconnecting, quality: reconnecting ? null : "good" }, c.group)(c),
        reconnecting: !c.group && reconnecting,
        quality: !c.group && reconnecting ? null : "good",
      }));
    setTimeout(() => lose(true), 8000);
    setTimeout(() => {
      if (mockScenario === "call-reconnect") return lose(false);
      if (mockCall?.id !== id) return;
      emitMock({ kind: "callTrouble", callId: id, trouble: "dropped" });
      mockCall = null;
      emitMock({ kind: "call" });
    }, 14000);
  }
}

/** A sample person in the preview's call. */
function mockPerson(identity: string, muted = false): import("./bindings").CallPerson {
  return { identity, muted, deafened: false, quality: "good", reconnecting: false };
}
const LINK_PREFIX = "selfchat://add/";

interface Db {
  profile: Profile | null;
  settings: Settings;
  words: string[];
  contacts: Contact[];
  chats: {
    id: string;
    members: string[];
    readUpTo: number;
    createdAt: number;
    title?: string;
    group?: boolean;
    closedAt?: number;
    mutedUntil?: number;
    /** A group invite from someone who isn't your friend. */
    invitedBy?: string;
    inviteDeclined?: boolean;
    /** Groups: who owns it, when it isn't you. */
    owner?: string;
    /** Groups: who deleted it, if someone else did. */
    deletedBy?: string;
  }[];
  messages: Message[];
  /** Friend requests you declined. */
  declined?: string[];
  /** Who pinned which message, and when. */
  pins?: Record<string, { by: string; at: number }>;
}

/** Your devices in the preview. */
let demoDevices: DeviceInfo[] = [
  { id: "preview", name: "This computer", thisDevice: true, addedAt: Date.now(), lastSeen: Date.now(), online: true, signedIn: "created", isNew: false, platform: "windows", version: "0.29.3" },
];

const defaultSettings: Settings = {
  theme: "system",
  layout: "tabs",
  builtinMailbox: false,
  stayAwake: true,
  autoDownloadMb: 50,
  photoMaxPx: 2560,
  status: "online",
  statusUntil: null,
  autoBackup: true,
  closeToTray: true,
  startMinimized: true,
  trayHintShown: false,
  awayAfterMin: 10,
  soundsOff: ["reading"],
  ringVolume: 100,
  ringOnDnd: false,
  gifsSearch: "mailbox",
  gifRelay: "selfchat",
  gifRelayAddress: null,
  hold: { on: false, everyone: true, chosen: [], perPersonMb: 1024, totalMb: 10240, keepDays: 30, deleteOldest: false, mailboxes: null },
  privacy: {
    friendRequests: "everyone",
    messagesFromAnyone: false,
    invitesFromAnyone: true,
    profileToGroups: true,
    picturesFromAnyone: true,
    requestPreviews: true,
    requireFirstContactWork: false,
    requests: { link: true, friendsOfFriends: true, groups: true },
    messages: "request",
    profileTo: "smallGroups",
    mediaFromFriends: "show",
    mediaFromOthers: "blur",
    mediaFromCommunities: "blur",
    requestsNotFrom: [],
    communityMessages: {},
    onlineTo: "everyone",
    onlineInCommunities: null,
    communityOnline: {},
    showTyping: true,
    hideAddresses: true,
  },
  myMessagesColor: null,
  backgroundConnection: true,
  pushViaGoogle: false,
  communityRail: [],
  soundMessages: true,
  soundSent: false,
  soundVolume: 100,
  wordsInPasswordManager: false,
  askFriendsLater: false,
  recoveryRemindedAt: null,
};

// A slice of the BIP-39 list, enough to look real in the preview.
const WORDS =
  "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album alcohol alert alien all alley allow almost alone alpha already also alter always amateur amazing among amount amused analyst anchor ancient anger angle angry animal ankle announce annual another answer antenna antique anxiety any apart apology appear apple approve april arch arctic area arena argue arm armed armor army around arrange arrest arrive arrow art artefact artist artwork ask aspect assault asset assist assume asthma athlete atom attack attend attitude attract auction audit august aunt author auto autumn average avocado avoid awake aware away awesome awful awkward axis".split(
    " ",
  );

function load(): Db {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Db;
      // Older previews lack newer settings, friends and blocking.
      saved.settings = { ...defaultSettings, ...saved.settings };
      saved.contacts.forEach((c) => {
        c.friend ??= true;
        c.blocked ??= false;
      });
      return saved;
    }
  } catch {
    // Fall through to an empty preview.
  }
  return { profile: null, settings: defaultSettings, words: [], contacts: [], chats: [], messages: [] };
}

let db = load();
const persist = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch {
    // Private windows may block storage; the preview still works in memory.
  }
};

/** Mailbox servers you turned copying off for, in the preview. */
const copiesOff = new Set<string>();
const delay = <T>(v: T, ms = 60) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), ms));
const rid = () => crypto.randomUUID();
const me = () => db.profile?.identityId ?? "";

/**
 * Files picked with the paperclip in the browser preview. There are no
 * paths in a browser, so each gets a made-up one, and a blob URL to read it
 * back by, as the app reads a picked file through `localfile:`.
 */
const pickedFiles = new Map<string, { file: File; url: string }>();

function pickInBrowser(): Promise<string[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    // On the page while it's open: some browsers only show a picker for an
    // input that's in the document.
    input.hidden = true;
    document.body.append(input);
    const done = (paths: string[]) => {
      input.remove();
      resolve(paths);
    };
    input.addEventListener("change", () => {
      const paths = [...(input.files ?? [])].map((file) => {
        const path = `browser-file:${crypto.randomUUID()}`;
        pickedFiles.set(path, { file, url: URL.createObjectURL(file) });
        return path;
      });
      done(paths);
    });
    input.addEventListener("cancel", () => done([]));
    input.click();
  });
}

function requireProfile(): Profile {
  if (!db.profile) throw new CoreError("Set up your account first.");
  return db.profile;
}

function safetyCode(a: string, b: string) {
  const s = [a, b].sort().join("|");
  let h = 2166136261;
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    for (const c of s + i) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    out.push(String(h % 100000).padStart(5, "0"));
  }
  return out.join(" ");
}

/** Declined requests, as a set that writes through to the saved preview. */
function declined() {
  const list = (db.declined ??= []);
  return {
    has: (id: string) => list.includes(id),
    add: (id: string) => void (list.includes(id) || list.push(id)),
    delete: (id: string) => void (db.declined = list.filter((x) => x !== id)),
  };
}

let mockCode: { code: string; expiresAt: number; used: boolean } | null = null;
let mockStartAtLogin = false;
let mockPin: string | null = null;
let mockRecovery: { friends: string[]; needed: number; at: number } | null = null;
let mockHelp: number | null = null;
const PREVIEW_WORDS =
  "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual".split(" ");

function recoveryFriend(c: Contact) {
  return { identityId: c.identityId, name: c.name, color: c.color, avatar: c.avatar ?? null };
}

function mockFriendRecovery() {
  if (!mockRecovery) return { on: false, needed: 0, friends: [], chosenAt: null };
  const friends = db.contacts.filter((c) => mockRecovery!.friends.includes(c.identityId)).map(recoveryFriend);
  return { on: true, needed: mockRecovery.needed, friends, chosenAt: mockRecovery.at };
}

function mockHelpStatus() {
  const helped = Math.min(2, Math.floor((Date.now() - (mockHelp ?? Date.now())) / 6000));
  return {
    link: "selfchat://help/k4X9mQ2vT7nR1pZ8wY3sL6dF0hJ5gB2cN9aE4uI7oK1?k=Qm3vX8nT2pR7wZ1sL4dF9hJ6gB0cN5aE2uI8oK3yM7",
    code: "4821 0937 5512",
    helped,
    needed: helped > 0 ? 2 : null,
    done: helped >= 2,
  };
}

/** Wallpapers chosen in the preview, until it reloads. */
const mockWallpapers = new Map<string, import("./api").Wallpaper>();
let mockLock = { on: false, afterMin: 15, hello: true, onNetworkChange: true };
let mockLinkResets = 0;

function summary(chatId: string): ChatSummary {
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat) throw new CoreError("That chat doesn't exist.");
  const members = db.contacts.filter((c) => chat.members.includes(c.identityId));
  const msgs = db.messages.filter((m) => m.chatId === chatId);
  const request =
    !chat.group &&
    members.some((m) => m.friend === false && !m.blocked && !declined().has(m.identityId)) &&
    msgs.some((m) => !m.mine) &&
    !msgs.some((m) => m.mine);
  const quiet = request || !!chat.invitedBy;
  const owner = chat.group ? (chat.owner ?? me()) : null;
  const mine = !chat.group || owner === me();
  return {
    id: chat.id,
    kind: chat.group ? "group" : "direct",
    title: chat.title || members.map((m) => m.name).join(", "),
    members,
    lastMessage: msgs.at(-1) ?? null,
    unread: quiet ? 0 : msgs.filter((m) => !m.mine && m.sentAt > chat.readUpTo).length,
    readUpTo: chat.readUpTo,
    ready: true,
    left: !!chat.deletedBy,
    deletedBy: chat.deletedBy ?? null,
    owner,
    grants: [],
    rights: { addPeople: mine, removePeople: mine, editGroup: mine, deleteGroup: mine, manage: mine },
    request,
    invitedBy: chat.invitedBy ?? null,
    closed: chat.closedAt !== undefined && (msgs.at(-1)?.sentAt ?? 0) <= chat.closedAt,
    mutedUntil: chat.mutedUntil !== undefined && chat.mutedUntil > Date.now() ? chat.mutedUntil : null,
    groupCall: groupCallOf(chat.id),
  };
}

function groupCallOf(chatId: string) {
  const going = mockGroupCalls.get(chatId);
  return going ? { call: going.call, startedAt: going.startedAt, people: going.people, full: going.people.length >= 5 } : null;
}

/** How each status you pick looks to others. */
const PRESENCE_OF = { online: "online", away: "away", doNotDisturb: "busy", invisible: "offline" } as const;

function addContact(name: string, color: string, identityId: string = rid()): string {
  const contact: Contact = {
    identityId,
    name,
    color,
    avatar: null,
    about: null,
    status: null,
    safetyCode: safetyCode(me(), identityId),
    presence: "online",
    onPhone: false,
    game: null,
    addedAt: Date.now(),
    friend: true,
    blocked: false,
    ignored: false,
    friendsInCommon: [],
    keyChangedAt: null,
    otherKeyChangeAt: null,
    banner: null,
    nameColor: null,
  };
  db.contacts.push(contact);
  const chatId = `dm-${identityId}`;
  db.chats.push({ id: chatId, members: [identityId], readUpTo: 0, createdAt: Date.now() });
  return chatId;
}

/** A friend with a short history, so the preview has something to show. */
function seed() {
  const chatId = addContact("Bob", "#42d6f5");
  const them = db.contacts[0]!.identityId;
  const t = Date.now() - 1000 * 60 * 42;
  const lines: [boolean, string][] = [
    [false, "Hey! Got your link, this is the new app?"],
    [true, "Yep. No account, no phone number. Just keys on our devices."],
    [false, "Nice. And nobody in the middle can read this?"],
    [true, "Only you and me. It's end-to-end encrypted."],
    [false, "Let's try a call later"],
  ];
  lines.forEach(([mine, body], i) =>
    db.messages.push({
      id: rid(),
      chatId,
      authorId: mine ? me() : them,
      mine,
      body,
      replyTo: null,
      mentions: [],
      attachments: [],
      embed: null,
      forwarded: false,
      editedAt: null,
      reactions: [],
      pinned: false,
      deleted: false,
      call: null,
      media: "show",
      sentAt: t + i * 1000 * 60 * 3,
      status: "read",
    }),
  );
}

/** One message for the demo. */
function demoMessage(chatId: string, authorId: string, body: string, sentAt: number, extra: Partial<Message> = {}): Message {
  return {
    id: rid(),
    chatId,
    authorId,
    mine: authorId === me(),
    body,
    replyTo: null,
    mentions: [],
    attachments: [],
    embed: null,
    forwarded: false,
    editedAt: null,
    reactions: [],
    pinned: false,
    deleted: false,
    call: null,
    media: "show",
    sentAt,
    status: "read",
    ...extra,
  };
}

/**
 * Signed in as Alice, with chats that show what's new: a long history to
 * scroll back through with unread messages at the end, a muted friend, a
 * group, a deleted message, and a friend offering to hold your messages.
 */
function demo(scenario: string | null = null): Db {
  db = { profile: null, settings: { ...defaultSettings, builtinMailbox: true, hold: { ...defaultSettings.hold, on: true } }, words: [], contacts: [], chats: [], messages: [] };
  db.profile = { identityId: rid(), name: "Alice", color: "#c8f542", recoverySaved: true, createdAt: Date.now() - 90 * 864e5 };
  db.words = Array.from({ length: 24 }, (_, i) => WORDS[i * 6]!);
  const now = Date.now();
  const minute = 60 * 1000;

  // Bob: weeks of history, the last few unread.
  const bobChat = addContact("Bob", "#42d6f5", personId("Bob"));
  db.contacts = db.contacts.map((c) =>
    c.name === "Bob"
      ? { ...c, about: "Climbing, coffee and bad puns. Usually up a hill.", status: { text: "Packing for the campsite", emoji: "🏕️", until: null } }
      : c,
  );
  const bob = db.contacts[0]!.identityId;
  const topics = [
    "Did you see the match last night?",
    "Lunch on Friday?",
    "I'll bring the tent and the torch",
    "Sending the photos now",
    "Running ten minutes late",
    "That recipe worked, thanks",
    "Can you check the booking for the 14th?",
    "Haha, yes",
    "Remind me to call the plumber",
    "Good morning!",
  ];
  const start = now - 30 * 864e5;
  for (let i = 0; i < 260; i++) {
    const mine = i % 3 === 1;
    db.messages.push(demoMessage(bobChat, mine ? me() : bob, `${topics[i % topics.length]} (${i + 1})`, start + i * 2.7 * 3600 * 1000));
  }
  const fromMe = demoMessage(bobChat, me(), "Oops, wrong chat", now - 50 * minute);
  db.messages.push({ ...fromMe, deleted: true, body: "" });
  db.messages.push(demoMessage(bobChat, me(), "Are we still on for the weekend?", now - 40 * minute, { reactions: [{ emoji: "👍", count: 1, mine: false, people: [bob] }] }));
  const bobChatRow = db.chats.find((c) => c.id === bobChat)!;
  bobChatRow.readUpTo = now - 35 * minute;
  db.messages.push(demoMessage(bobChat, bob, "Yes! I booked the campsite", now - 12 * minute));
  db.messages.push(demoMessage(bobChat, bob, "Bring warm clothes, it gets cold at night", now - 11 * minute));
  db.messages.push(demoMessage(bobChat, bob, "Carol is coming too", now - 10 * minute));

  // Carol: muted for a week.
  const carolChat = addContact("Carol", "#f5a742", personId("Carol"));
  const carol = db.contacts[1]!.identityId;
  db.chats.find((c) => c.id === carolChat)!.mutedUntil = now + 7 * 864e5;
  db.messages.push(demoMessage(carolChat, carol, "Here's the packing list", now - 3 * 3600 * 1000, {
    attachments: [{ id: "demo-file", name: "packing-list.pdf", mime: "application/pdf", size: 182_000, width: null, height: null, ready: true, fetching: false, progress: 1, thumb: null }],
  }));
  db.messages.push(demoMessage(carolChat, carol, "Photos from last year's trip", now - 2.5 * 3600 * 1000, {
    attachments: DEMO_PHOTOS.map(([id, width, height], i) => ({ id, name: `campsite-${i + 1}.jpg`, mime: "image/jpeg", size: 1_400_000, width, height, ready: true, fetching: false, progress: 1, thumb: null })),
  }));
  db.messages.push(demoMessage(carolChat, carol, "Did you get it?", now - 2 * 3600 * 1000));

  // Dave: a friend who offered to hold your messages.
  const daveChat = addContact("Dave", "#b07cf5", personId("Dave"));
  // One of each status: Bob is on his phone.
  for (const [name, presence, onPhone] of [["Bob", "online", true], ["Carol", "away", false], ["Dave", "busy", false]] as const) {
    const c = db.contacts.find((c) => c.name === name);
    if (c) Object.assign(c, { presence, onPhone });
  }
  const dave = db.contacts[2]!.identityId;
  // Bob is playing something.
  db.contacts[0]!.game = { title: "VoxeLibre", details: "", join: "", started: Math.floor((now - 72 * minute) / 1000) };
  db.contacts[1]!.game = { title: "SuperTuxKart", details: "", join: "", started: Math.floor((now - 9 * minute) / 1000) };
  db.contacts[2]!.game = { title: "VoxeLibre", details: "", join: "", started: Math.floor((now - 25 * minute) / 1000) };
  // Bob and Dave picked name colours; Carol didn't.
  for (const [name, nameColor] of [["Bob", "#7cb8ff"], ["Dave", "gradient:#c9a2ff,#f57cd8,90"]] as const) {
    const c = db.contacts.find((x) => x.name === name);
    if (c) c.nameColor = nameColor;
  }
  db.messages.push(demoMessage(daveChat, dave, "I turned on my mailbox, it can hold your messages too", now - 26 * 3600 * 1000));
  demoNodes = demoMailboxes(scenario, now);
  demoBackups(scenario, now);
  // `?demo=new-device`: a device you didn't add signed in with your recovery words.
  if (scenario === "new-device") {
    demoDevices = [
      ...demoDevices,
      { id: "demo-phone", name: "Alice's phone", thisDevice: false, addedAt: now - 40 * 864e5, lastSeen: now - 5 * minute, online: true, signedIn: "linked", isNew: false, platform: "android", version: "0.29.3" },
      { id: "demo-new", name: "Windows computer", thisDevice: false, addedAt: now - 2 * minute, lastSeen: now, online: true, signedIn: "words", isNew: true, platform: "windows", version: "0.28.0" },
    ];
  }
  if (scenario === "none") db.settings = { ...db.settings, builtinMailbox: false, hold: { ...db.settings.hold, on: false } };
  demoOffers = [{ id: "demo-offer", identity: dave, name: "Dave", outgoing: false, state: "pending", at: now - 26 * 3600 * 1000 }];

  // Erin, met in the trip group, wrote first: a friend request. Frank,
  // whom Alice doesn't know, added her to a group: an invite.
  const erin = rid();
  const frank = rid();
  for (const [identityId, name, color] of [[erin, "Erin", "#f54291"], [frank, "Frank", "#42f5b0"]] as const) {
    db.contacts.push({
      identityId,
      name,
      color,
      avatar: null,
      about: null,
      status: null,
      safetyCode: safetyCode(me(), identityId),
      presence: "offline",
      onPhone: false,
      game: null,
      addedAt: now - 864e5,
      friend: false,
      blocked: false,
    ignored: false,
    friendsInCommon: [],
    keyChangedAt: null,
    otherKeyChangeAt: null,
    banner: null,
    nameColor: null,
    });
  }
  db.chats.push({ id: `dm-${erin}`, members: [erin], readUpTo: 0, createdAt: now - 3 * 3600 * 1000 });
  db.messages.push(demoMessage(`dm-${erin}`, erin, "Hi! We met in the trip group. Photos here: https://example.com/album", now - 3 * 3600 * 1000));
  db.chats.push({ id: "group-invite-demo", members: [frank, erin], readUpTo: 0, createdAt: now - 2 * 3600 * 1000, title: "Crypto deals", group: true, invitedBy: frank });
  db.messages.push(demoMessage("group-invite-demo", frank, "Big returns, join now", now - 2 * 3600 * 1000));

  // A group Alice owns.
  const groupId = "group-demo";
  db.chats.push({ id: groupId, members: [bob, carol], readUpTo: now, createdAt: now - 5 * 864e5, title: "Weekend trip", group: true });
  db.messages.push(demoMessage(groupId, me(), "Made a group for the trip", now - 5 * 864e5));
  db.messages.push(demoMessage(groupId, bob, "Who's driving?", now - 4 * 864e5));
  db.messages.push(demoMessage(groupId, carol, "I can drive", now - 4 * 864e5 + 5 * minute, { mentions: [], reactions: [{ emoji: "🎉", count: 2, mine: true, people: [me(), bob] }] }));
  db.messages.push(demoMessage(groupId, carol, "Four seats, and room for the tent if nobody brings a chair.", now - 4 * 864e5 + 6 * minute));
  db.messages.push(demoMessage(groupId, me(), "I'm bringing a chair.", now - 4 * 864e5 + 9 * minute, { reactions: [{ emoji: "😂", count: 2, mine: false, people: [bob, carol] }] }));
  db.messages.push(demoMessage(groupId, bob, "This is the view from the site I picked:", now - 3 * 864e5, { attachments: [samplePhoto("demo-photo-3", "campsite.jpg", 1600, 1067)] }));
  db.messages.push(demoMessage(groupId, carol, "Sold. Leaving Saturday at 8, then?", now - 3 * 864e5 + 4 * minute));
  mockGroupCalls.clear();
  // `?demo=group-call`: a call is going in that group, ready to join.
  if (scenario === "group-call") mockGroupCalls.set(groupId, { call: "demo-call", startedAt: now - 7 * minute, people: [bob, carol] });
  // `?demo=group-call-full`: a group whose call has the most people, so joining says it's full.
  if (scenario === "group-call-full") {
    const gid = "group-full-demo";
    db.chats.push({ id: gid, members: [bob, carol, dave, erin, frank], readUpTo: now, createdAt: now - 3 * 864e5, title: "Game night", group: true });
    db.messages.push(demoMessage(gid, bob, "Everyone's on the call", now - 20 * minute));
    mockGroupCalls.set(gid, { call: "demo-full", startedAt: now - 15 * minute, people: [bob, carol, dave, erin, frank] });
  }

  // `?demo=long-chat`: ten thousand messages in the trip group, to try scrolling a long chat.
  if (scenario === "long-chat") {
    const lines = ["On my way", "Sounds good", "Who's bringing the map?", "Here's the plan for Saturday:\n- meet at 8\n- fuel at the bridge\n- lunch at the lake", "Ha, yes", "**Remember** the tent pegs", "Can't wait"];
    for (let i = 0; i < 10_000; i++) {
      const who = [me(), bob, carol][i % 3]!;
      db.messages.push(demoMessage(groupId, who, `${lines[(i * 7) % lines.length]} (${i + 1})`, now - 6 * 864e5 + i * 45_000));
    }
  }

  // The sample communities (Communities tab) have a few channels with a history.
  db.messages.push(...sampleChannelMessages(demoMessage, me(), now));

  persist();
  return db;
}

/**
 * Your mailboxes. `?demo` has the built-in one and a home server;
 * `?demo=servers` adds a server reached directly, one that's offline, and
 * the built-in mailbox of another device; `?demo=none` has none at all.
 */
let demoNodes: Mailbox[] = [];

const BUILTIN_ID = "YnVpbHQtaW4tbWFpbGJveC1kZW1vLWlkLTEyMzQ1Njc4";
const HOME_ID = "bEpJMmxMYTJGYnlVaG9tZS1zZXJ2ZXItZGVtby1pZA";
const ATTIC_ID = "QXR0aWMtc2VydmVyLWRlbW8taWQtZGlyZWN0LTEyMzQ1";
const OFFICE_ID = "T2ZmaWNlLXNlcnZlci1kZW1vLWlkLW9mZmxpbmUtMTIz";
const DESKTOP_ID = "QWxpY2VzLWRlc2t0b3AtYnVpbHQtaW4tZGVtby1pZC0x";

function demoMailboxes(scenario: string | null, now: number): Mailbox[] {
  const day = 864e5;
  const builtin: Mailbox = { id: BUILTIN_ID, name: null, builtin: true, builtinOn: null, selfchat: false, features: ["name", "setup"], addedAt: now - 30 * day, lastSeen: now - 10_000, online: true };
  // What a current mailbox server says it can do.
  const server = ["mailbox", "blobs", "backups", "sync", "name", "setup", "wake"];
  const home: Mailbox = { id: HOME_ID, name: "Home server", builtin: false, builtinOn: null, selfchat: false, features: server, addedAt: now - 9 * day, lastSeen: now - 20_000, online: true };
  if (scenario === "none") return [];
  if (scenario !== "servers") return [builtin, home];
  return [
    builtin,
    home,
    { id: ATTIC_ID, name: "Attic server", builtin: false, builtinOn: null, selfchat: false, features: [...server, "gifs", "relay=https://attic.example.net/"], addedAt: now - 20 * day, lastSeen: now - 5_000, online: true },
    { id: OFFICE_ID, name: "Office NAS", builtin: false, builtinOn: null, selfchat: false, features: ["mailbox", "name", "setup"], addedAt: now - 40 * day, lastSeen: now - 2 * day, online: false },
    { id: DESKTOP_ID, name: null, builtin: false, builtinOn: "Alice's desktop", selfchat: false, features: [], addedAt: now - 12 * day, lastSeen: now - 3 * 3600 * 1000, online: false },
  ];
}
/** A pretend server setup: pairs a few seconds after it starts. */
let mockSetup: { token: string; expires: number; startedAt: number } | null = null;
let mockPaired: string | null = null;

function mockNodeDetails(n: Mailbox): MailboxDetails {
  const now = Date.now();
  if (!n.online) return { node: n, version: { version: null, latest: null, outdated: false }, startedAt: null, connection: null, holds: null, error: "It didn't answer in time." };
  return {
    node: n,
    // The server in the attic is a release behind, to show how that looks.
    version: n.id === ATTIC_ID ? { version: "0.12.0", latest: "0.13.0", outdated: true } : { version: "0.13.0", latest: "0.13.0", outdated: false },
    startedAt: now - (n.builtin ? 2 : 9 * 24) * 3600 * 1000,
    connection: n.builtin
      ? { direct: true, rttMs: 1, via: "127.0.0.1:52140" }
      : n.id === ATTIC_ID
        ? { direct: true, rttMs: 9, via: "192.168.1.40:11204" }
        : { direct: false, rttMs: 48, via: "euw1-1.relay.iroh.network" },
    holds: {
      devices: [
        { id: "demo-this", name: "Alice's laptop", thisDevice: true, lastSeen: now - 20_000, waiting: 0 },
        { id: "demo-phone", name: "Alice's phone", thisDevice: false, lastSeen: now - 5 * 3600 * 1000, waiting: 3 },
      ],
      mailWaiting: 3,
      mailBytes: 24_576,
      files: 2,
      fileBytes: 3_400_000,
      backups: n.builtin ? 0 : 3,
      backupBytes: n.builtin ? 0 : 1_250_000,
      diskUsed: 48_000_000,
      diskFree: n.builtin ? 210_000_000_000 : 31_000_000_000,
    },
    error: null,
  };
}

/** Friends' offers to hold your messages (the demo has one). */
let demoOffers: MailboxOfferInfo[] = [];

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Pictures in the demo's album: id, width, height. */
const DEMO_PHOTOS: [string, number, number][] = [
  ["demo-photo-1", 1600, 1200],
  ["demo-photo-2", 1200, 1600],
  ["demo-photo-3", 1600, 1067],
  ["demo-photo-4", 1600, 1200],
  ["demo-photo-5", 1080, 1350],
];

/** A made-up landscape standing in for a photo in the preview. */
/** A sample community emoji's picture: a round badge with its first letters. */
function demoEmoji(id: string): string {
  const name = id.slice("demo-emoji-".length);
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="hsl(${hue} 70% 55%)"/><text x="32" y="41" font-family="system-ui,sans-serif" font-size="26" font-weight="700" text-anchor="middle" fill="#fff">${name.slice(0, 2).toUpperCase()}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function demoPhoto(id: string): string {
  const [, w, h] = DEMO_PHOTOS.find(([p]) => p === id) ?? [id, 1600, 1200];
  const hue = (Number(id.slice(-1)) * 47 + 180) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 70% 82%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#s)"/><circle cx="${w * 0.72}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.08}" fill="#fff6d5"/><path d="M0 ${h * 0.7} L${w * 0.3} ${h * 0.42} L${w * 0.55} ${h * 0.66} L${w * 0.78} ${h * 0.48} L${w} ${h * 0.68} V${h} H0Z" fill="hsl(${(hue + 120) % 360} 30% 28%)"/><path d="M0 ${h * 0.85} Q${w / 2} ${h * 0.75} ${w} ${h * 0.86} V${h} H0Z" fill="hsl(${(hue + 100) % 360} 35% 18%)"/></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** A moving coloured square standing in for a GIF in the preview. */
function demoGif(id: string): string {
  const hue = [...id].reduce((h, c) => h + c.charCodeAt(0), 0) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="hsl(${hue} 55% 45%)"/><circle r="28" cy="90" fill="hsl(${(hue + 150) % 360} 80% 70%)"><animate attributeName="cx" values="40;200;40" dur="1.6s" repeatCount="indefinite"/></circle></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** Who hears about changes, like the desktop app's core events. */
const listeners = new Set<(e: CoreEvent) => void>();
const tell = (e: CoreEvent) => listeners.forEach((cb) => cb(e));

/** Files sent in the preview with their data, by attachment id. */
const previewFiles = new Map<string, string>();

/** Settings › Storage › Clean up automatically, in the preview. */
const cleanup = { olderThanDays: 0, minBytes: 0, lastRun: 0, lastFreed: 0 };

/**
 * A group call in the preview: it rings, the first person answers after a
 * moment, the next a little later, and so on. The second one has muted.
 */
function startMockGroupCall(chatId: string) {
  const chat = db.chats.find((c) => c.id === chatId)!;
  const me = db.profile!.identityId;
  const id = rid();
  mockCall = {
    id,
    chatId,
    friendId: me,
    friendName: summary(chatId).title,
    outgoing: true,
    state: "ringing",
    answeredAt: null,
    microphone: mockSwitches.microphone,
    deafened: mockSwitches.deafened,
    direct: null,
    rttMs: null,
    problem: null,
    quality: null,
    reconnecting: false,
    cameras: true,
    sounds: true,
    group: true,
    people: [],
  };
  mockCallSent = 0;
  mockTalking = false;
  mockMicTest = null;
  emitMock({ kind: "call" });
  chat.members.slice(0, 4).forEach((identity, i) => {
    setTimeout(() => {
      if (mockCall?.id !== id) return;
      const startedAt = mockCall.answeredAt ?? Date.now();
      const people = [...mockCall.people, mockPerson(identity, i === 1)];
      if (i === 0) playMockScenario(id);
      mockCall = { ...mockCall, state: "active", answeredAt: startedAt, direct: true, rttMs: 18, quality: "good", people };
      // Video in the group: everyone but the third turns their camera on,
      // and the first two share screens at the same time for a while.
      if (i !== 2) setTimeout(() => startMockCamera(id, identity), 1200);
      if (i === 0) setTimeout(() => startMockScreen(id, identity, 0, 30_000), 9000);
      if (i === 1) setTimeout(() => startMockScreen(id, identity, 1, 24_000), 8000);
      mockGroupCalls.set(chatId, { call: id, startedAt, people: [me, ...people.map((p) => p.identity)] });
      emitMock({ kind: "call" });
      emitMock({ kind: "chats" });
    }, 2000 + i * 2500);
  });
  return mockCall;
}

/** A group gone from the sample app's list. */
function dropMockChat(chatId: string) {
  const i = db.chats.findIndex((c) => c.id === chatId);
  if (i >= 0) db.chats.splice(i, 1);
  persist();
}

/** The sample app's GIF key services (the keys themselves aren't kept) and favourite GIFs. */
const mockGifKeys = new Set<"klipy" | "giphy">();
let mockFavorites: { gif: GifInfo; data: string }[] = [];

export const mockApi: CoreApi = {
  kind: "preview",

  getState: () => delay<AppState>({ profile: db.profile, settings: db.settings, presence: PRESENCE_OF[db.settings.status], onPhone: /Android|iPhone/.test(navigator.userAgent) }, 0),

  async createAccount(name, color) {
    if (db.profile) throw new CoreError("This device already has an account.");
    const words = Array.from(crypto.getRandomValues(new Uint16Array(24)), (n) => WORDS[n % WORDS.length]!);
    db.profile = {
      identityId: rid(),
      name: name.trim() || "Me",
      color,
      recoverySaved: false,
      createdAt: Date.now(),
    };
    db.words = words;
    seed();
    persist();
    return delay({ profile: db.profile, words }, 400);
  },

  async restoreAccount(words, name, color) {
    const list = words.trim().split(/\s+/);
    if (list.length !== 24) throw new CoreError("Those recovery words don't look right. Check each word and try again.");
    db.profile = { identityId: rid(), name: name.trim() || "Me", color, recoverySaved: true, createdAt: Date.now() };
    db.words = list.map((w) => w.toLowerCase());
    persist();
    return delay(db.profile, 400);
  },

  recoveryWords: async () => (requireProfile(), delay(db.words)),

  async confirmRecoverySaved() {
    const p = requireProfile();
    p.recoverySaved = true;
    persist();
    return delay(p);
  },

  async updateProfile(name, color) {
    const p = requireProfile();
    p.name = name.trim() || "Me";
    p.color = color;
    persist();
    return delay(p);
  },

  async updateSettings(s) {
    db.settings = s;
    persist();
    return delay(s);
  },

  async friendLink() {
    const p = requireProfile();
    const payload = btoa(JSON.stringify({ id: p.identityId, name: p.name }));
    const t = `?t=preview${mockLinkResets}`;
    return delay({ short: LINK_PREFIX + p.identityId.slice(0, 43) + t, full: LINK_PREFIX + payload + t });
  },

  async resetFriendLink() {
    mockLinkResets += 1;
    return mockApi.friendLink();
  },

  async addFriend(link) {
    requireProfile();
    let parsed: { id: string; name: string };
    try {
      parsed = JSON.parse(atob(link.trim().replace(LINK_PREFIX, "")));
    } catch {
      throw new CoreError("That link isn't a selfchat friend link.");
    }
    if (parsed.id === me()) throw new CoreError("That's your own link. Send it to a friend instead.");
    const existing = db.contacts.find((c) => c.identityId === parsed.id);
    const chatId = existing ? `dm-${existing.identityId}` : addContact(parsed.name, "#f5a742", parsed.id);
    persist();
    return delay(summary(chatId));
  },

  listContacts: async () => delay(db.contacts.filter((c) => c.friend !== false)),

  async listChats() {
    const list = db.chats.filter((c) => !c.inviteDeclined).map((c) => summary(c.id));
    list.sort((a, b) => (b.lastMessage?.sentAt ?? 0) - (a.lastMessage?.sentAt ?? 0));
    return delay(list);
  },

  async listMessages(chatId, before, limit) {
    const all = db.messages.filter((m) => m.chatId === chatId && (before === null || m.sentAt < before));
    // Pictures and files follow your privacy settings for who sent them.
    const p = db.settings.privacy;
    const media = (m: Message) =>
      m.mine ? "show" : db.contacts.find((c) => c.identityId === m.authorId)?.friend ? p.mediaFromFriends : p.mediaFromOthers;
    // At most 500 at once, as the core gives.
    return delay(all.slice(-Math.min(limit, 500)).map((m) => ({ ...m, media: media(m) })));
  },

  async sendMessage(chatId, body, options) {
    requireProfile();
    const them = db.chats.find((c) => c.id === chatId);
    const blocked = !them?.group && db.contacts.find((c) => them?.members.includes(c.identityId) && c.blocked);
    if (blocked) throw new CoreError(`You blocked ${blocked.name}. Unblock them to send messages.`);
    const files = options?.files ?? [];
    if (!body.trim() && !files.length) throw new CoreError("Type a message first.");
    const reply = options?.replyTo ? db.messages.find((m) => m.id === options.replyTo) : undefined;
    const msg: Message = {
      id: rid(),
      chatId,
      authorId: me(),
      mine: true,
      body: body.trim(),
      sentAt: Date.now(),
      status: "waiting",
      replyTo: reply ? { id: reply.id, authorId: reply.authorId, snippet: reply.body.slice(0, 140) } : null,
      mentions: options?.mentions ?? [],
      // Files sent with their data (a GIF) show in the preview; others don't.
      attachments: files.map((f) => {
        const id = rid();
        if (f.data) previewFiles.set(id, `data:${f.mime ?? "application/octet-stream"};base64,${f.data}`);
        return { id, name: f.name ?? "file", mime: f.mime ?? "application/octet-stream", size: Math.round(((f.data?.length ?? 0) * 3) / 4), width: f.width, height: f.height, ready: !!f.data, fetching: false, progress: 1, thumb: null };
      }),
      embed: null,
      forwarded: false,
      editedAt: null,
      reactions: [],
      pinned: false,
      deleted: false,
      call: null,
      media: "show",
    };
    db.messages.push(msg);
    persist();
    return delay(msg, 150);
  },

  async markRead(chatId) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat) chat.readUpTo = Date.now();
    persist();
  },

  async markUnread(chatId, messageId) {
    const chat = db.chats.find((c) => c.id === chatId);
    const from = messageId
      ? db.messages.find((m) => m.id === messageId)
      : db.messages.filter((m) => m.chatId === chatId && !m.mine).at(-1);
    if (chat && from) chat.readUpTo = from.sentAt - 1;
    persist();
  },

  mailboxOffers: async () => delay(demoOffers),
  answerMailboxOffer: async (offerId, accept) => {
    demoOffers = demoOffers.map((o) => (o.id === offerId ? { ...o, state: accept ? "accepted" : "declined" } : o));
  },
  stopFriendHoldingMine: async () => {},
  syncMailboxOffers: async () => {},
  clearHeldFor: async () => {},
  heldFor: async () => [],

  async searchMessages(query, f) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (!words.length && !(f.from || f.has || f.mentions || f.before != null || f.after != null)) return [];
    const has = (m: Message) => {
      switch (f.has) {
        case "file":
          return m.attachments.length > 0;
        case "image":
        case "video":
          return m.attachments.some((a) => a.mime.startsWith(`${f.has}/`));
        case "link":
          return !!m.embed || /https?:\/\//.test(m.body);
        default:
          return true;
      }
    };
    const hits = db.messages.filter((m) => {
      const text = `${m.body} ${m.attachments.map((a) => a.name).join(" ")}`.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      return (
        !m.deleted &&
        (!f.chatId || m.chatId === f.chatId) &&
        (!f.from || m.authorId === f.from) &&
        has(m) &&
        (!f.mentions || m.mentions.includes(f.mentions)) &&
        (f.before == null || m.sentAt < f.before) &&
        (f.after == null || m.sentAt >= f.after) &&
        words.every((w) => text.some((t) => t.startsWith(w)))
      );
    });
    return delay(hits.sort((a, b) => b.sentAt - a.sentAt).slice(0, 50));
  },

  async deleteMessage(messageId, forEveryone) {
    const m = db.messages.find((x) => x.id === messageId);
    if (!m) return;
    if (forEveryone) Object.assign(m, { deleted: true, body: "", attachments: [], embed: null, reactions: [], pinned: false });
    else db.messages = db.messages.filter((x) => x.id !== messageId);
    persist();
  },

  async muteChat(chatId, until) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat) chat.mutedUntil = until ?? undefined;
    persist();
  },

  async setUnreadBadge() {},
  async showWindow() {},
  async requestAttention() {},

  async closeChat(chatId, closed) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat) chat.closedAt = closed ? Date.now() : undefined;
    persist();
  },

  async clearChat(chatId, before) {
    db.messages = db.messages.filter((m) => m.chatId !== chatId || (before !== null && m.sentAt >= before));
    persist();
  },

  async createGroupChat(title, members) {
    requireProfile();
    if (members.length === 0) throw new CoreError("Pick at least one friend for the group.");
    const id = `group-${rid()}`;
    db.chats.push({ id, members, readUpTo: 0, createdAt: Date.now(), title: title.trim() || undefined, group: true });
    persist();
    return delay(summary(id));
  },

  async addToGroup(chatId, identity) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat && !chat.members.includes(identity)) chat.members.push(identity);
    persist();
    return delay(summary(chatId));
  },

  async deleteGroup(chatId) {
    dropMockChat(chatId);
  },
  async leaveGroup(chatId) {
    dropMockChat(chatId);
  },
  async forgetGroup(chatId) {
    dropMockChat(chatId);
  },
  async removeFromGroup(chatId, identity) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat) chat.members = chat.members.filter((m) => m !== identity);
    persist();
    return delay(summary(chatId));
  },

  async renameGroup(chatId, title) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat) chat.title = title.trim() || undefined;
    persist();
    return delay(summary(chatId));
  },

  networkStatus: () =>
    delay<NetworkStatus>({ started: true, online: true, relay: "preview", published: false, outbox: 0, tailscale: false, networkId: "preview" }),

  startDeviceCode: async (code) => ({ state: "waiting", code: code ?? "7KQ2-M9XD", message: null }),
  deviceCodeStatus: async () => ({ state: "waiting", code: "7KQ2-M9XD", message: null }),
  cancelDeviceCode: async () => {},
  async addDevice() {
    throw new CoreError("Linking devices needs the desktop app.");
  },
  offerDeviceCode: async () => ({ state: "waiting", code: "H4TP-8WQN", name: null, message: null }),
  deviceOfferStatus: async () => ({ state: "waiting", code: "H4TP-8WQN", name: null, message: null }),
  cancelDeviceOffer: async () => {},
  listDevices: async () => [...demoDevices],
  removeDevice: async (id) => {
    demoDevices = demoDevices.filter((d) => d.id !== id);
    return [...demoDevices];
  },
  confirmDevice: async (id) => {
    demoDevices = demoDevices.map((d) => (d.id === id ? { ...d, isNew: false } : d));
    return [...demoDevices];
  },
  filesLeft: async () => 0,
  renameDevice: async (id, name) => {
    demoDevices = demoDevices.map((d) => (d.id === id ? { ...d, name: name.trim() || "This computer" } : d));
    return [...demoDevices];
  },
  setTyping: async () => {},
  async editMessage(id, body, mentions) {
    const m = db.messages.find((x) => x.id === id);
    if (!m) throw new CoreError("That message can't be found.");
    Object.assign(m, { body, mentions, editedAt: Date.now() });
    persist();
    return delay(m);
  },
  async react(id, emoji, on) {
    const m = db.messages.find((x) => x.id === id);
    if (!m) return;
    const mine = me();
    let r = m.reactions.find((x) => x.emoji === emoji);
    if (on && !r) m.reactions.push((r = { emoji, count: 0, mine: false, people: [] }));
    if (r) {
      r.people = on ? [...new Set([...r.people, mine])] : r.people.filter((p) => p !== mine);
      r.count = r.people.length;
      r.mine = r.people.includes(mine);
    }
    m.reactions = m.reactions.filter((x) => x.count > 0);
    persist();
    tell({ kind: "messages", chatId: m.chatId });
  },
  async pinMessage(id, on) {
    const m = db.messages.find((x) => x.id === id);
    if (!m) return;
    db.pins ??= {};
    if (on) db.pins[id] ??= { by: me(), at: Date.now() };
    else delete db.pins[id];
    m.pinned = on;
    persist();
  },
  async pinnedMessages(chatId) {
    const pins = db.pins ?? {};
    return db.messages
      .filter((m) => m.chatId === chatId && pins[m.id])
      .map((m) => ({ message: { ...m, pinned: true }, pinnedBy: pins[m.id]!.by, pinnedAt: pins[m.id]!.at }))
      .sort((a, b) => b.pinnedAt - a.pinnedAt);
  },
  async forwardMessage(id, to) {
    const m = db.messages.find((x) => x.id === id);
    if (!m) throw new CoreError("That message can't be found.");
    const sent = await mockApi.sendMessage(to, m.body);
    sent.forwarded = true;
    return sent;
  },
  async messageInfo(id) {
    const m = db.messages.find((x) => x.id === id);
    if (!m || m.authorId !== me()) throw new CoreError("You can only see this for your own messages.");
    const chat = db.chats.find((c) => c.id === m.chatId);
    // Sample times: the first person has read it, the next has it, the rest wait.
    const people = (chat?.members ?? []).filter((p) => p !== me()).map((identity, i) => {
      const read = m.status === "read" || i === 0;
      const delivered = read || m.status === "delivered" || i === 1;
      return {
        identity,
        storedAt: !delivered && i === 2 ? m.sentAt + 2_000 : null,
        deliveredAt: delivered ? m.sentAt + 1_500 + i * 4_000 : null,
        readAt: read ? m.sentAt + 60_000 + i * 90_000 : null,
      };
    });
    return { messageId: m.id, status: m.status, people, sentHere: true };
  },
  // No page is fetched here: a card with sample words, to see where it goes.
  linkPreview: async (url) => ({ url, title: "A page to share", description: "What the page says about itself.", site: new URL(url).host, image: null, isImage: false, isVideoFile: false, isGif: false, video: null }),
  downloadLinkVideo: async () => null,
  async setEmbed(id, embed) {
    const m = db.messages.find((x) => x.id === id);
    if (!m) return;
    m.embed = embed;
    persist();
    for (const cb of listeners) cb({ kind: "messages", chatId: m.chatId });
  },
  setCommunityEmbed: async () => {},
  attachmentUrl: (_m, id) => previewFiles.get(id) ?? (id.startsWith("demo-photo-") ? demoPhoto(id) : id.startsWith("demo-emoji-") ? demoEmoji(id) : ""),
  saveAttachmentAs: async () => false,
  downloadAttachment: async () => {},
  pickFiles: pickInBrowser,
  stageFiles: async (paths) =>
    paths.flatMap((path) => {
      const picked = pickedFiles.get(path);
      return picked ? [{ token: path, path, name: picked.file.name, size: picked.file.size }] : [];
    }),
  ...backupMocks({
    mailboxes: () => demoNodes,
    emit: emitMock,
    restore: (words) => mockApi.restoreAccount(words, "Alice", "#c8f542", null),
  }),
  async restoreFromMailbox() {
    throw new CoreError("Restoring from a mailbox needs the desktop app.");
  },
  async replaceRecoveryWords(_keep) {
    requireProfile();
    db.words = [...db.words].sort(() => Math.random() - 0.5);
    db.profile = { ...db.profile!, recoverySaved: false };
    persist();
    return delay(db.words);
  },
  async friendRecovery() {
    return mockFriendRecovery();
  },
  async setFriendRecovery(friends, needed) {
    if (needed < 2 || friends.length < needed || friends.length > 10)
      throw new CoreError("Choose up to 10 friends, and need at least 2 of them.");
    mockRecovery = { friends, needed, at: Date.now() };
    return delay(mockFriendRecovery());
  },
  async turnOffFriendRecovery() {
    mockRecovery = null;
    return delay(mockFriendRecovery());
  },
  // The preview holds a share for the first two friends, so helping can be tried.
  heldShares: async () => db.contacts.slice(0, 2).map(recoveryFriend),
  async checkHelpLink(link) {
    if (!link.trim().startsWith("selfchat://help/")) throw new CoreError("That isn't a help link. Ask your friend to send it again.");
    const people = db.contacts.slice(0, 2).map(recoveryFriend);
    if (!people.length) throw new CoreError("You don't hold anyone's recovery share, so you can't help with this one.");
    return delay({ code: "4821 0937 5512", people });
  },
  helpFriend: async () => {
    await delay(null);
  },
  // A new device asking for help: a friend helps every few seconds.
  async startHelp() {
    mockHelp ??= Date.now();
    return mockHelpStatus();
  },
  helpStatus: async () => (mockHelp ? mockHelpStatus() : null),
  async helpWords() {
    if (!mockHelp || !mockHelpStatus().done) return null;
    mockHelp = null;
    return PREVIEW_WORDS;
  },
  stopHelp: async () => {
    mockHelp = null;
  },
  localFileUrl: (token) => pickedFiles.get(token)?.url ?? "",
  storageInfo: async () => ({ sentBytes: 0, receivedBytes: 0, chats: [] }),
  clearReceivedFiles: async () => 0,
  async removeFiles(ids) {
    let freed = 0;
    for (const m of db.messages)
      for (const a of m.attachments)
        if (ids.includes(a.id) && !m.mine && !m.pinned && a.ready) {
          a.ready = false;
          freed += a.size;
        }
    return freed;
  },
  fileCleanup: async () => ({ ...cleanup }),
  async removeFromThisDevice() {
    // The preview keeps its data in this browser: forget it and start over.
    try {
      localStorage.clear();
    } catch {
      // Nothing saved.
    }
    location.assign("/");
  },
  // GIFs come through a mailbox server that has them (`?demo=servers`) unless you chose to search
  // directly, and directly when your choice allows it.
  gifKeyServices: async () => [...mockGifKeys],
  async setGifKey(service, key) {
    if (!key.trim()) throw new Error("That doesn't look like a GIF key.");
    mockGifKeys.add(service);
  },
  async removeGifKey(service) {
    mockGifKeys.delete(service);
  },
  gifFavorites: async () => mockFavorites.map((f) => f.gif),
  async addGifFavorite(gif, data) {
    if (!mockFavorites.some((f) => f.gif.id === gif.id)) mockFavorites.unshift({ gif, data });
  },
  async removeGifFavorite(id) {
    mockFavorites = mockFavorites.filter((f) => f.gif.id !== id);
  },
  async gifFavoriteData(id) {
    const f = mockFavorites.find((x) => x.gif.id === id);
    if (!f) throw new Error("That GIF isn't a favourite any more.");
    return f.data;
  },
  gifStatus: async () => ({
    route:
      db.settings.gifsSearch !== "direct" && demoNodes.some((n) => n.online && n.features.includes("gifs"))
        ? "own"
        : db.settings.gifsSearch !== "direct" && db.settings.gifRelay !== "none"
          ? db.settings.gifRelay === "own"
            ? "ownRelay"
            : "relay"
          : db.settings.gifsSearch === "mailbox"
            ? "none"
            : "direct",
    friend: null,
    directAvailable: true,
    selfchatRelay: true,
  }),
  async setOwnGifRelay(address) {
    await new Promise((r) => setTimeout(r, 400));
    if (address.trim().length < 40) throw new Error("That isn't a GIF relay address. Copy it from `selfchat-gif-relay address`.");
    db.settings = { ...db.settings, gifRelay: "own", gifRelayAddress: address.trim() };
  },
  gifRelayVersion: async () => delay({ version: "0.2.0", latest: "0.2.0", outdated: false }),
  shareMailboxGifs: async () => {},
  mailboxCopies: async (id) => delay(!copiesOff.has(id)),
  setMailboxCopies: async (id, on) => {
    if (on) copiesOff.delete(id);
    else copiesOff.add(id);
  },
  async gifSearch(query, page) {
    await new Promise((r) => setTimeout(r, 250));
    const words = ["Wave", "Thumbs up", "Dance", "Laugh", "Wow", "Cheers", "Nope", "Party", "Clap", "High five", "Sleepy", "Hug"];
    const gifs = words
      .filter((w) => !query.trim() || w.toLowerCase().includes(query.trim().toLowerCase()) || query.length > 6)
      .map((w, i) => ({ id: `demo-gif-${page}-${i}`, title: w, width: 220 + ((i * 37) % 120), height: 160 + ((i * 53) % 90) }));
    return { gifs, next: page < 2 && gifs.length ? page + 1 : null };
  },
  async gifData(id) {
    return demoGif(id);
  },
  gifUrl(kind, id) {
    return kind === "fav" ? (mockFavorites.find((x) => x.gif.id === id)?.data ?? "") : demoGif(id);
  },
  async setFileCleanup(olderThanDays, minBytes) {
    Object.assign(cleanup, { olderThanDays, minBytes, lastRun: Date.now(), lastFreed: 0 });
    return { ...cleanup };
  },
  onFileDrop: () => () => {},
  async removeFriend(identity) {
    const c = db.contacts.find((x) => x.identityId === identity);
    if (c) c.friend = false;
    persist();
    return db.contacts.filter((x) => x.friend !== false);
  },
  async befriend(identity) {
    const c = db.contacts.find((x) => x.identityId === identity);
    if (!c) throw new CoreError("You don't know this person yet.");
    c.friend = true;
    c.blocked = false;
    declined().delete(identity);
    const chatId = `dm-${identity}`;
    if (!db.chats.some((x) => x.id === chatId)) db.chats.push({ id: chatId, members: [identity], readUpTo: 0, createdAt: Date.now() });
    persist();
    return summary(chatId);
  },
  async meetMember(identity, name, friend) {
    let c = db.contacts.find((x) => x.identityId === identity);
    if (!c) {
      const found = findMember(identity);
      if (!found) throw new CoreError("You don't share a community with them any more.");
      c = { ...memberContact(found.member), name, addedAt: Date.now() };
      db.contacts.push(c);
    }
    if (friend) return mockApi.befriend(identity);
    const chatId = `dm-${identity}`;
    if (!db.chats.some((x) => x.id === chatId)) db.chats.push({ id: chatId, members: [identity], readUpTo: 0, createdAt: Date.now() });
    persist();
    return summary(chatId);
  },
  async block(identity) {
    const c = db.contacts.find((x) => x.identityId === identity);
    if (c) Object.assign(c, { blocked: true, friend: false });
    persist();
  },
  async unblock(identity) {
    const c = db.contacts.find((x) => x.identityId === identity);
    if (c) c.blocked = false;
    persist();
  },
  blockedPeople: async () => db.contacts.filter((c) => c.blocked),
  async ignorePerson(identity, on) {
    const c = db.contacts.find((x) => x.identityId === identity);
    if (c) c.ignored = on;
    persist();
  },
  ignoredPeople: async () => db.contacts.filter((c) => c.ignored),
  approveRequest: (identity) => mockApi.befriend(identity),
  startAtLogin: async () => mockStartAtLogin,
  async setStartAtLogin(on) {
    mockStartAtLogin = on;
    return on;
  },
  async friendCode(fresh) {
    if (fresh || !mockCode || (!mockCode.used && mockCode.expiresAt < Date.now() + 120_000)) {
      const letters = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
      const chars = Array.from({ length: 8 }, () => letters[Math.floor(Math.random() * letters.length)]).join("");
      const code = `${chars.slice(0, 4)}-${chars.slice(4)}`;
      mockCode = { code, expiresAt: Date.now() + 10 * 60_000, used: false };
    }
    return delay(mockCode, 300);
  },
  async findFriendCode(input) {
    const code = input.replace(/[\s-]/g, "").toUpperCase();
    if (/^\d{6}$/.test(code)) throw new CoreError("That's an old 6-digit code. Ask your friend to update selfchat: new codes have 8 letters and numbers.");
    if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(code)) throw new CoreError("A friend code has 8 letters and numbers, like 7KQ2-M9XD.");
    if (code === mockCode?.code.replace("-", "")) throw new CoreError("That's your own code. Give it to your friend instead.");
    // In the preview, any code finds a made-up friend.
    const name = "Erin";
    return delay({ name, link: LINK_PREFIX + btoa(JSON.stringify({ id: `code-${code}`, name })), code: `${code.slice(0, 4)}-${code.slice(4)}`, safety: "40213" }, 600);
  },
  async useFriendCode() {},
  async declineRequest(identity) {
    declined().add(identity);
    persist();
  },
  async declineAllRequests() {
    for (const c of db.chats) {
      if (c.invitedBy) Object.assign(c, { invitedBy: undefined, inviteDeclined: true });
      else if (summary(c.id).request) c.members.forEach((m) => declined().add(m));
    }
    persist();
  },
  async acceptInvite(chatId) {
    const c = db.chats.find((x) => x.id === chatId);
    if (!c?.invitedBy) throw new CoreError("That chat doesn't exist.");
    c.invitedBy = undefined;
    persist();
    return summary(chatId);
  },
  async declineInvite(chatId, block) {
    const c = db.chats.find((x) => x.id === chatId);
    if (!c?.invitedBy) throw new CoreError("That chat doesn't exist.");
    if (block) await mockApi.block(c.invitedBy);
    Object.assign(c, { invitedBy: undefined, inviteDeclined: true });
    db.messages = db.messages.filter((m) => m.chatId !== chatId);
    persist();
  },
  async resendMessage(id) {
    const m = db.messages.find((x) => x.id === id);
    if (m) Object.assign(m, { status: "waiting", sentAt: Date.now() });
    persist();
  },
  async setGroupGrant(chatId) {
    return delay(summary(chatId));
  },
  async transferGroup(chatId, identity) {
    const chat = db.chats.find((c) => c.id === chatId);
    if (!chat?.group || (chat.owner ?? me()) !== me()) throw new CoreError("Only the group's owner can hand it to someone else.");
    if (!chat.members.includes(identity)) throw new CoreError("They aren't in this group.");
    chat.owner = identity;
    persist();
    return delay(summary(chatId));
  },
  async setAvatar(avatar) {
    if (db.profile) db.profile = { ...db.profile, avatar };
    persist();
    return delay(db.profile!);
  },
  async appLock() {
    return mockLock;
  },
  async setAppLockPin(pin, current) {
    if (pin !== null && !/^\d{4,12}$/.test(pin)) throw new CoreError("Use 4 to 12 digits.");
    if (mockPin !== null && current !== mockPin) throw new CoreError("That isn't your current PIN.");
    mockPin = pin;
    mockLock = { ...mockLock, on: pin !== null };
    return mockLock;
  },
  async setAppLockOptions(afterMin, hello, onNetworkChange) {
    mockLock = { ...mockLock, afterMin, hello, onNetworkChange };
    return mockLock;
  },
  checkAppLockPin: async (pin) => pin === mockPin,
  systemUnlock: async () => null,
  systemUnlockVerify: async () => false,
  async setBanner(banner) {
    if (db.profile) db.profile = { ...db.profile, banner };
    persist();
    return delay(db.profile!);
  },
  wallpapers: () => delay([...mockWallpapers].map(([place, wallpaper]) => ({ place, wallpaper }))),
  async setWallpaper(place, wallpaper) {
    if (wallpaper) mockWallpapers.set(place, wallpaper);
    else mockWallpapers.delete(place);
  },
  async setNameColor(color) {
    if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new CoreError("That colour can't be used.");
    if (db.profile) db.profile = { ...db.profile, nameColor: color };
    persist();
    return delay(db.profile!);
  },
  async setAbout(about) {
    if (about.length > 190) throw new CoreError("Keep it to 190 characters or fewer.");
    if (db.profile) db.profile = { ...db.profile, about: about.trim() || null };
    persist();
    return delay(db.profile!);
  },
  async setCustomStatus(status) {
    if (db.profile) db.profile = { ...db.profile, status };
    persist();
    return delay(db.profile!);
  },
  typingIn: async () => [],
  async startCall(chatId) {
    // Joining a sample voice channel: you're in at once, there's no one to ring.
    const channel = voiceChannelLabel(chatId);
    if (channel) {
      const games = voiceChannelGames(chatId);
      const call: CallInfo = {
        games,
        group: true,
        people: voiceChannelPeople(chatId).map((p) => mockPerson(p)),
        id: rid(),
        chatId,
        friendId: chatId,
        friendName: channel,
        outgoing: true,
        state: "active",
        answeredAt: Date.now(),
        microphone: mockSwitches.microphone,
        deafened: mockSwitches.deafened,
        direct: true,
        rttMs: 24,
        problem: null,
        quality: "good",
        reconnecting: false,
        cameras: true,
        sounds: true,
      };
      mockCall = call;
      mockCallSent = 0;
      emitMock({ kind: "call" });
      // A moment in, the first two people there share their screens (four in a crowd).
      // Where people are playing, they stream their games instead.
      const streaming = call.people.filter((p) => GAME_SCENES[games[p.identity]?.title ?? ""]);
      if (streaming.length) streaming.slice(0, 2).forEach((p, i) => setTimeout(() => startMockGame(call.id, p.identity, games[p.identity]!.title, 60 * 60_000), 1500 + i * 1000));
      else call.people.slice(0, CROWD ? 4 : 2).forEach((p, i) => setTimeout(() => startMockScreen(call.id, p.identity, i, 10 * 60_000), 1500 + i * 1000));
      // The next person along has their camera on.
      const camera = call.people[CROWD ? 4 : 2];
      if (camera && !streaming.length) setTimeout(() => startMockCamera(call.id, camera.identity), 1200);
      return call;
    }
    const chat = db.chats.find((c) => c.id === chatId);
    if (chat?.group) return startMockGroupCall(chat.id);
    const friend = db.contacts.find((c) => chat?.members.includes(c.identityId));
    if (!friend) throw new CoreError("Calls are for direct chats.");
    mockCall = {
      group: false,
      people: [],
      id: rid(),
      chatId,
      friendId: friend.identityId,
      friendName: friend.name,
      outgoing: true,
      state: "ringing",
      answeredAt: null,
      microphone: mockSwitches.microphone,
      deafened: mockSwitches.deafened,
      direct: null,
      rttMs: null,
      problem: null,
      quality: null,
      reconnecting: false,
      cameras: true,
      sounds: true,
    };
    mockCallSent = 0;
    mockTalking = false;
    mockMicTest = null;
    const id = mockCall.id;
    emitMock({ kind: "call" });
    // They answer after a moment.
    setTimeout(() => {
      changeMockCall(id, (c) => ({
        ...c,
        state: "active",
        answeredAt: Date.now(),
        direct: true,
        rttMs: 18,
        quality: "good",
        people: [mockPerson(c.friendId)],
      }));
      playMockScenario(id);
    }, 2000);
    return mockCall;
  },
  async joinCall(chatId) {
    const going = mockGroupCalls.get(chatId);
    const me = db.profile!.identityId;
    if (!going) throw new CoreError("This call has ended.");
    if (going.people.length >= 5 && !going.people.includes(me)) throw new CoreError("This call is full.");
    if (mockCall) throw new CoreError("You're already in a call.");
    const chat = db.chats.find((c) => c.id === chatId)!;
    mockCall = {
      id: going.call,
      chatId,
      friendId: "",
      friendName: summary(chatId).title,
      outgoing: false,
      state: "active",
      answeredAt: going.startedAt,
      microphone: mockSwitches.microphone,
      deafened: mockSwitches.deafened,
      direct: true,
      rttMs: 22,
      problem: null,
      quality: "good",
      reconnecting: false,
      cameras: true,
      sounds: true,
      group: true,
      people: going.people.filter((p) => p !== me && chat.members.includes(p)).map((identity) => mockPerson(identity)),
    };
    mockCallSent = 0;
    mockTalking = false;
    mockMicTest = null;
    playMockScenario(mockCall.id);
    mockGroupCalls.set(chatId, { ...going, people: [...new Set([...going.people, me])] });
    emitMock({ kind: "call" });
    emitMock({ kind: "chats" });
    return mockCall;
  },
  answerCall: async () => {},
  declineCall: async () => {},
  async hangUp() {
    const left = mockCall;
    mockCall = null;
    stopMockVideo();
    // A group call goes on for the others.
    if (left?.group && left.state === "active") {
      const me = db.profile!.identityId;
      const rest = left.people.map((p) => p.identity).filter((p) => p !== me);
      if (rest.length > 0) mockGroupCalls.set(left.chatId, { call: left.id, startedAt: left.answeredAt ?? Date.now(), people: rest });
      else mockGroupCalls.delete(left.chatId);
      emitMock({ kind: "chats" });
    }
    emitMock({ kind: "call" });
  },
  async setMicrophone(on) {
    // In a call or not: the next call starts the same way.
    Object.assign(mockSwitches, { microphone: on, deafened: on ? false : mockSwitches.deafened });
    if (mockCall) mockCall = { ...mockCall, ...mockSwitches };
    emitMock({ kind: "call" });
  },
  async setGameActivity(channel, game) {
    if (!mockCall || mockCall.chatId !== channel) return;
    mockCall = { ...mockCall, games: game ? { [me()]: game } : {} };
    emitMock({ kind: "call" });
  },
  async setCallVideo(video, on) {
    if (!mockCall) return;
    mockCall = { ...mockCall, [video]: on };
    emitMock({ kind: "call" });
  },
  // Your own video goes nowhere in the preview: there's no one to send it to.
  sendVideoFrame: async () => ({ keyframe: false, skipped: false }),
  setVideoDecodes: async () => {},
  askForKeyframe: async (identity, video) => mockSenders.get(`${identity}:${video}`)?.keyframe(),
  async watchVideo(onFrame) {
    mockVideoWatchers.add(onFrame);
    return () => mockVideoWatchers.delete(onFrame);
  },
  async setDeafened(on) {
    if (mockSwitches.deafened !== on) {
      if (on) mockMicBeforeDeaf = mockSwitches.microphone;
      Object.assign(mockSwitches, { deafened: on, microphone: on ? false : mockMicBeforeDeaf });
      if (mockCall) mockCall = { ...mockCall, ...mockSwitches };
    }
    emitMock({ kind: "call" });
  },
  currentCall: async () => mockCall,
  callSwitches: async () => ({ ...mockSwitches }),
  chatPath: async () => ({ direct: true, settling: false, rttMs: 18 }),
  async callLevels() {
    if (mockCall?.state !== "active") return null;
    // Take turns talking, a few seconds each, with pauses between words.
    const t = Date.now() / 1000;
    const turn = Math.floor(t / 4) % 2 === 0;
    const words = Math.sin(t * 7) > -0.3;
    const talking = turn && words;
    const db = talking ? -28 + Math.sin(t * 13) * 8 + (mockDevices.microphoneVolume - 100) / 10 : -70 + Math.random() * 6;
    const thresholdDb = mockVoice.automaticSensitivity ? -55 : mockVoice.sensitivityDb;
    // With push to talk, your voice goes while the key is held.
    const sending = mockVoice.inputMode === "pushToTalk" ? mockTalking : db >= thresholdDb;
    const mine = mockCall.microphone && sending && (mockVoice.inputMode === "pushToTalk" || talking);
    // In a group, the others take turns.
    const others = mockCall.people.map((p) => p.identity);
    const who = others.length ? others[Math.floor(t / 3) % others.length]! : null;
    const theirs = mockCall.group ? (!turn && words && who ? [who] : []) : [];
    return { me: mine, them: mockCall.group ? theirs.length > 0 : !turn && words, talking: theirs, microphoneDb: db, thresholdDb };
  },
  async setTalking(held) {
    mockTalking = held;
  },
  // A browser can't hear keys outside its tab; the in-app key still works.
  async setTalkKeyAnywhere() {},
  onTalkKey: () => () => {},
  // `?link=selfchat://…`: a link opened from outside, to try where it goes.
  onLinksOpened(cb) {
    const link = new URLSearchParams(location.search).get("link");
    const t = link ? setTimeout(() => cb([link]), 300) : undefined;
    return () => clearTimeout(t);
  },
  voiceSettings: async () => structuredClone(mockVoice),
  captureSources: async () => (CAN_DO_VIDEO ? mockCaptureSources() : null),
  captureSource: async (id, maxHeight, maxFps) => mockCaptureStream(id, maxHeight, maxFps),
  videoSettings: async () => structuredClone(mockVideo),
  async setVideoSettings(settings) {
    mockVideo = structuredClone(settings);
  },
  async setVoiceSettings(settings) {
    mockVoice = structuredClone(settings);
  },
  personVolumes: async () => ({ ...mockVolumes }),
  async setPersonVolume(identity, percent) {
    const v = Math.max(0, Math.min(200, Math.round(percent)));
    if (v === 100) delete mockVolumes[identity];
    else mockVolumes[identity] = v;
  },
  async startMicTest(hear) {
    if (mockCall) throw new CoreError("You can test your microphone after the call.");
    mockMicTest = { hear };
  },
  async setMicTestHear(hear) {
    if (mockMicTest) mockMicTest = { hear };
  },
  // The preview's microphone: someone saying a few words, over and over.
  async micTestLevels() {
    if (!mockMicTest) return null;
    const t = Date.now() / 1000;
    const talking = Math.floor(t / 3) % 2 === 0 && Math.sin(t * 7) > -0.3;
    const microphoneDb = talking ? -28 + Math.sin(t * 13) * 8 + (mockDevices.microphoneVolume - 100) / 10 : -68 + Math.random() * 5;
    const thresholdDb = mockVoice.automaticSensitivity ? -55 : mockVoice.sensitivityDb;
    return { microphoneDb, thresholdDb, sending: mockVoice.inputMode === "pushToTalk" || microphoneDb >= thresholdDb };
  },
  async stopMicTest() {
    mockMicTest = null;
  },
  callDevices: async () => ({ ...mockDevices }),
  async callStats() {
    if (mockCall?.state !== "active") return null;
    // A good connection that wobbles a little, and settles on Excellent.
    const secs = (Date.now() - (mockCall.answeredAt ?? Date.now())) / 1000;
    const quality = secs > 6 ? "excellent" : "good";
    if (mockCall.quality !== quality) {
      mockCall = { ...mockCall, quality };
      emitMock({ kind: "call" });
    }
    const rtt = Math.round(16 + Math.sin(secs / 3) * 4 + Math.random() * 6);
    const bitrate = quality === "excellent" ? 128 : 64;
    mockCallSent += 50;
    return {
      direct: true,
      remote: "192.168.1.24:51820",
      relay: null,
      ipVersion: "v4" as const,
      localNetwork: "local" as const,
      remoteNetwork: "local" as const,
      relayReason: null,
      rttMs: rtt,
      mtu: 1452,
      congestionWindowKb: 120,
      networkLost: 0,
      sendKbps: bitrate + 6 + Math.random() * 3,
      receiveKbps: bitrate + 4 + Math.random() * 3,
      audioSent: mockCallSent,
      audioReceived: mockCallSent - 1,
      audioLost: 0,
      audioLate: 1,
      lossPercent: 0.1,
      jitterMs: 2 + Math.random() * 2,
      bufferMs: 40,
      speakerBufferMs: 20,
      concealed: 1,
      microphoneDb: mockCall.microphone ? -32 - Math.random() * 6 : null,
      speakerDb: -30 - Math.random() * 6,
      codec: `Opus ${bitrate} kbps, 48 kHz mono, 20 ms`,
      bitrateKbps: bitrate,
      quality,
      connections: (mockCall.group ? mockCall.people.map((p) => p.identity) : [mockCall.friendId]).map((identity, i) => ({
        identity,
        direct: i % 3 !== 2,
        remote: i % 3 === 2 ? "relay.example" : "192.168.1.24:51820",
        relay: i % 3 === 2 ? "relay.example" : null,
        ipVersion: i % 3 === 2 ? null : ("v4" as const),
        localNetwork: i % 3 === 2 ? null : ("local" as const),
        remoteNetwork: i % 3 === 2 ? null : i % 3 === 1 ? ("internet" as const) : ("local" as const),
        relayReason: i % 3 === 2 ? ("theirStrictNat" as const) : null,
        rttMs: rtt + i * 7,
        mtu: 1452,
        congestionWindowKb: 120,
        networkLost: 0,
        sendKbps: bitrate + 6 + Math.random() * 3,
        receiveKbps: bitrate + 4 + Math.random() * 3,
        audioReceived: mockCallSent - 1,
        audioLost: 0,
        audioLate: 1,
        lossPercent: 0.1,
        jitterMs: 2 + Math.random() * 2,
        bufferMs: 40,
        concealed: 1,
        speakerDb: -30 - Math.random() * 6,
        quality: i % 3 === 2 ? ("fair" as const) : quality,
      })),
    };
  },
  async setCallDevice(kind, id) {
    mockDevices = kind === "microphone" ? { ...mockDevices, microphone: id } : { ...mockDevices, speaker: id };
    return { ...mockDevices };
  },
  async setCallVolume(kind, percent) {
    const v = Math.max(0, Math.min(200, Math.round(percent)));
    mockDevices = kind === "microphone" ? { ...mockDevices, microphoneVolume: v } : { ...mockDevices, speakerVolume: v };
  },
  async setMailbox(on) {
    db.settings = { ...db.settings, builtinMailbox: on };
    const now = Date.now();
    demoNodes = on
      ? demoNodes.some((n) => n.builtin)
        ? demoNodes
        : [{ id: BUILTIN_ID, name: null, builtin: true, builtinOn: null, selfchat: false, features: ["name", "setup"], addedAt: now, lastSeen: now, online: true }, ...demoNodes]
      : demoNodes.filter((n) => !n.builtin);
    persist();
    return delay(db.settings);
  },

  listMailboxes: async () => delay(demoNodes, 0),
  // The sample communities live in communities.ts; real ones need a community server.
  async requestCommunities() {},
  async networkChanged() {},
  async listCommunities() {
    return [];
  },
  async getCommunity() {
    throw new CoreError("Communities need the desktop app.");
  },
  async previewCommunityInvite(link) {
    // A sample, so invite cards and the join dialog can be seen in the preview.
    return delay({ id: `sample-${link.length}`, name: "Book club", description: "", members: 12, server: "qM3WxI4kVWr_XyKqE5bARdtWBz6HQmtVeZY3RcTO2p0", joined: false });
  },
  async joinCommunity() {
    throw new CoreError("Joining a community needs the desktop app.");
  },
  async createCommunity() {
    throw new CoreError("Creating a community needs the desktop app.");
  },
  async leaveCommunity() {},
  async communityMessages() {
    return { messages: [], more: false, waiting: [] };
  },
  async resendCommunityMessage() {
    throw new CoreError("Communities need the desktop app.");
  },
  async deleteWaitingMessage() {},
  async sendCommunityMessage() {
    throw new CoreError("Communities need the desktop app.");
  },
  async editCommunityMessage() {},
  async deleteCommunityMessage() {},
  async reactCommunityMessage() {},
  async pinCommunityMessage() {},
  async communityPins() {
    return [];
  },
  async communityTyping() {},
  async createCommunityChannel() {
    throw new CoreError("Communities need the desktop app.");
  },
  // The preview's voice channels are calls with the channel's id.
  joinVoiceChannel(_communityId, channelId) {
    return this.startCall(channelId);
  },
  async createCommunityCategory() {
    throw new CoreError("Communities need the desktop app.");
  },
  async setCommunityLayout() {},
  async createCommunityInvite() {
    throw new CoreError("Communities need the desktop app.");
  },
  async communityInvites() {
    return [];
  },
  // One sample server is a release behind, to show how that looks.
  async communityServerStatus(communityId) {
    return delay(communityId === "book-club" ? { version: "0.5.0", latest: "0.5.1", outdated: true } : { version: "0.5.1", latest: "0.5.1", outdated: false });
  },
  async setCommunityPicture() {},
  async removeCommunityPicture() {},
  async deleteCommunity() {},
  async communityBans() {
    return [];
  },
  async liftCommunityBan() {},
  async communityModeratorLog() {
    return { entries: [], more: false };
  },
  // The preview changes its sample communities itself (core/communities.ts).
  async updateCommunityChannel() {},
  async deleteCommunityChannel() {},
  async renameCommunityCategory() {},
  async deleteCommunityCategory() {},
  async setCommunityChannelLimit() {},
  async updateCommunity() {},
  async removeCommunityMember() {},
  async revokeCommunityInvite() {},
  async createCommunityRole() {
    return `role-${Date.now().toString(36)}`;
  },
  async updateCommunityRole() {},
  async deleteCommunityRole() {},
  // The preview's communities live in the app's own store; their channels' messages are here.
  async searchCommunity(communityId, words, filter) {
    // A sample channel's id starts with its community's (see mock-communities.ts).
    const found = await mockApi.searchMessages(words, filter);
    return { messages: found.filter((m) => m.chatId.startsWith(`${communityId}-`)), more: false };
  },
  async addCommunityEmoji() {},
  async renameCommunityEmoji() {},
  async removeCommunityEmoji() {},
  async setCommunityRoleOrder() {},
  async setCommunityMemberRoles() {},
  async setCommunityOverride() {},
  async followCommunityCategory() {},
  async reportCommunity() {},
  async communityReports() {
    return [];
  },
  async closeCommunityReport() {},
  async muteInVoice() {},
  async moveInVoice() {},
  async disconnectFromVoice() {},
  async pairMailboxServer() {
    throw new CoreError("Adding a mailbox needs the desktop app.");
  },
  selfchatMailboxAvailable: async () => !new URLSearchParams(location.search).has("noservers"),
  async joinSelfchatMailbox() {
    await new Promise((r) => setTimeout(r, 900));
    const now = Date.now();
    if (!demoNodes.some((n) => n.selfchat))
      demoNodes = [
        ...demoNodes,
        { id: "c2VsZmNoYXRzLW1haWxib3gtc2VydmVy", name: null, builtin: false, builtinOn: null, selfchat: true, features: ["mailbox", "blobs", "backups", "wake"], addedAt: now, lastSeen: now, online: true },
      ];
    return delay(demoNodes);
  },
  async removeMailbox(id) {
    demoNodes = demoNodes.filter((n) => n.id !== id);
    return delay(demoNodes);
  },
  async startMailboxSetup() {
    if (!mockSetup) mockSetup = { token: "eyJ2IjoxLCJkZXZpY2UiOiJkZW1vIiwiY29kZSI6ImRlbW8iLCJleHBpcmVzIjowfQ", expires: Date.now() + 864e5, startedAt: Date.now() };
    mockPaired = null;
    return delay({ token: mockSetup.token, expires: mockSetup.expires });
  },
  async cancelMailboxSetup() {
    mockSetup = null;
    mockPaired = null;
  },
  async mailboxSetupState(): Promise<MailboxSetupState> {
    // In the demo, a server "checks in" eight seconds after the command is shown.
    if (mockSetup && Date.now() - mockSetup.startedAt > 8000) {
      const id = "ZGVtby1uZXctc2VydmVyLWlkLWZvci10aGUtcHJldmlldw";
      demoNodes = [...demoNodes, { id, name: null, builtin: false, builtinOn: null, selfchat: false, features: ["name", "setup"], addedAt: Date.now(), lastSeen: Date.now(), online: true }];
      mockSetup = null;
      mockPaired = id;
    }
    const waiting = mockSetup ? { token: mockSetup.token, expires: mockSetup.expires } : null;
    return delay({ waiting, paired: mockPaired, error: null }, 0);
  },
  async mailboxDetails(id) {
    const n = demoNodes.find((x) => x.id === id);
    if (!n) throw new CoreError("That mailbox is gone.");
    return delay(mockNodeDetails(n), 300);
  },
  async renameMailbox(id, name) {
    demoNodes = demoNodes.map((n) => (n.id === id ? { ...n, name: name?.trim() || null } : n));
    return delay(demoNodes);
  },
  async forgetMailboxDevice() {},
  async setStatus(status, until) {
    db.settings = { ...db.settings, status, statusUntil: until };
    persist();
    return delay(db.settings);
  },
  setIdle: async () => {},
  setOverlay: async () => {},
  setGame: async () => {},
  systemIdleSeconds: async () => null,
  screenLocked: async () => false,

  onEvent(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  async connectionCheck() {
    const items: CheckItem[] = [
      { id: "keys", group: "device", label: "Your account is on this device", state: "ok", detail: "Browser preview: nothing here is encrypted.", fix: null, fixPage: null },
      { id: "internet", group: "device", label: "Internet", state: "ok", detail: "Connected.", fix: null, fixPage: null },
      {
        id: "relay",
        group: "device",
        label: "Relay",
        state: "warning",
        detail: "euc1-1.relay.n0.iroh.link, 220 ms away. Calls that can't go direct are slow through a relay this far away. Run your own relay on a mailbox server near you.",
        fix: null,
        fixPage: null,
      },
      { id: "find", group: "friends", label: "Friends can find you", state: "ok", detail: "Your address is published, so friends can find you from anywhere.", fix: null, fixPage: null },
      {
        id: "direct",
        group: "friends",
        label: "Direct connections",
        state: "warning",
        detail:
          "Your router gives each connection a different outside address (a strict or carrier-grade NAT, common on mobile data). Friends behind a similar router reach you through a relay, so calls with them have more delay.",
        fix: null,
        fixPage: null,
      },
      {
        id: "mailbox",
        group: "mailboxes",
        label: "Mailbox",
        state: "warning",
        detail: "Without one, messages wait until you and your friend are both online.",
        fix: "Set one up",
        fixPage: "node",
      },
    ];
    return delay(items, 300);
  },

  copyRecoveryWords: () => navigator.clipboard.writeText(db.words.join(" ")),
  async givesAwayWords(text) {
    const said = new Set(text.toLowerCase().match(/[a-z]+/g));
    return new Set(db.words.filter((w) => said.has(w))).size >= 12;
  },
  async saveRecoveryWordsAs() {
    const lines = db.words.map((w, i) => `${String(i + 1).padStart(2)}. ${w}`).join("\n");
    download("selfchat-recovery-words.txt", `selfchat recovery words (browser preview)\n\n${lines}\n`);
    return true;
  },

  async exportBackupAs() {
    download("selfchat-backup-preview.json", JSON.stringify({ ...db, words: undefined }, null, 2));
    return true;
  },

  async pickBackupFile() {
    return null;
  },
};

/** Clears the preview, for "Start over" in the browser. */
export function resetPreview() {
  localStorage.removeItem(KEY);
  db = load();
}

// Start signed in with sample chats: open the preview with ?demo (which
// starts over each time), or run `pnpm demo` for the desktop window (which
// keeps what you do until you start over).
if (typeof location !== "undefined") {
  const params = new URLSearchParams(location.search);
  if (params.has("demo")) {
    mockScenario = params.get("demo");
    db = demo(mockScenario);
    history.replaceState(null, "", location.pathname + location.hash);
  } else if (import.meta.env.VITE_SELFCHAT_DEMO === "1" && !db.profile) {
    db = demo();
  }
}

