/**
 * Settings › Games: the game running now, the games found on this computer
 * (or added by hand) with a switch each, and whether friends and which
 * communities may see what you're playing. Everything here stays on this
 * computer, your play time too; others only ever get the name of the game
 * you're playing and since when.
 */
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Avatar, Button, Dialog, IconTile, Input, Select, Switch, cn, collapse } from "@selfchat/ui";
import { Gamepad2, Plus, Search, Users, X } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import type { OverlayCorner, OverlayPerson } from "../core/bindings";
import { useOverlayChoices } from "../core/overlay";
import { OverlayPeople } from "./overlay-people";
import { useCommunities } from "../core/communities";
import { canDetectGames, useGame, useGames, useLookForGames } from "../core/game-detection";
import { openPrograms } from "../core/native-capture";
import { useCall, useProfile } from "../core/queries";
import type { DetectedGame } from "../lib/game-activity";
import { playingTime } from "../lib/game-activity";
import { gameColor } from "../lib/game-look";
import { lastPlayed, playTime, weekOf, type KnownGame } from "../lib/game-list";
import { openGameActivity } from "./game-activity";
import { GameTile } from "./game-tile";
import { useMinute } from "./playing-now";
import { settingsHeading, settingsList } from "./settings-window";

/** A search box appears once a list is longer than this. */
const LONG = 8;

function Line({ picture, title, detail, children }: { picture: ReactNode; title: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3.5 border-b border-line py-3 last:border-b-0">
      {picture}
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{title}</div>
        <div className="mt-0.5 truncate text-[13px] text-faint">{detail}</div>
      </div>
      {children}
    </li>
  );
}

export function GamesSettings() {
  useLookForGames();
  const call = useCall().data;
  const running = useGame((s) => s.running);
  const own = useGame((s) => s.own);
  const since = useGame((s) => s.game?.started);
  const now = useMinute();
  const { games, show, setShow, quiet, setQuiet, setOff, remove } = useGames();
  const [adding, setAdding] = useState(false);
  const inVoice = !!call?.games;

  return (
    <>
      {canDetectGames && (
        <section aria-label="Playing now" className="glow flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line bg-surface p-4"
          style={{ "--glow": running ? gameColor(running.name) : "transparent" } as CSSProperties}
        >
          {running ? (
            <GameTile title={running.name} icon={running.icon} size="xl" />
          ) : (
            <IconTile>
              <Gamepad2 />
            </IconTile>
          )}
          <div className="min-w-0 flex-1 basis-40" role="status">
            {running && <p className="text-[12px] font-medium text-volt-text">Playing now</p>}
            <p className="truncate font-display text-[18px] font-semibold tracking-tight">{running ? running.name : "No game running"}</p>
            <p className="mt-0.5 text-[13px] text-muted">{running ? (since ? playingTime(since, now) : "Running now") : "Not seeing your game? Open it, then add it."}</p>
          </div>
          <Button onClick={() => setAdding(true)}>
            <Plus /> Add a game
          </Button>
        </section>
      )}

      {canDetectGames && <Week games={games} now={now} />}

      <div className={settingsList}>
        {canDetectGames && (
          <SwitchRow title="Show the game I'm playing" detail="Friends and your communities see its name and for how long." checked={show} onChange={setShow} />
        )}
        {canDetectGames && (
          <SwitchRow title="Quiet while playing" detail="Messages make no sound and show no notification while you're in a game. Calls still ring." checked={quiet} onChange={setQuiet} />
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line py-3.5 last:border-b-0">
          <div className="min-w-0 flex-1 basis-52">
            <div className="font-medium">Details and a join link</div>
            <div className="mt-0.5 text-[13px] leading-relaxed text-faint">
              {inVoice ? "Say more about what you're playing, and let people join. Clears when you leave the voice channel." : "Join a voice channel to add these."}
            </div>
          </div>
          <Button disabled={!inVoice} onClick={openGameActivity}>
            {own ? "Change" : "Add"}
          </Button>
        </div>
      </div>

      {canDetectGames && <OverlaySettings game={running?.name ?? null} />}

      {canDetectGames && (
        <section>
          <h3 className={settingsHeading}>Your games</h3>
          <p className="mt-1 text-[13px] text-muted">Turn one off and selfchat acts as if it isn't running.</p>
          {games.length ? (
            <ul className={`mt-3 ${settingsList}`}>
              {games.map((g) => (
                <Line
                  key={g.name}
                  picture={<GameTile title={g.name} icon={g.icon} />}
                  title={g.name}
                  detail={[
                    g.played ? playTime(g.played) : null,
                    running?.name === g.name ? <span key="now" className="text-volt-text">Playing now</span> : g.last === null ? "Added by you" : `Last played ${lastPlayed(g.last, now)}`,
                  ]
                    .filter(Boolean)
                    .map((part, i) => (
                      <span key={i}>
                        {i > 0 && " · "}
                        {part}
                      </span>
                    ))}
                >
                  {g.added && (
                    <Button variant="ghost" size="icon-sm" aria-label={`Remove ${g.name}`} data-tooltip={`Remove ${g.name}`} onClick={() => remove(g.name)}>
                      <X />
                    </Button>
                  )}
                  <Switch label={g.name} checked={!g.off} onCheckedChange={(on) => setOff(g.name, !on)} />
                </Line>
              ))}
            </ul>
          ) : (
            <p className="mt-3 border-t border-line pt-3.5 text-[13.5px] text-muted">Games you play show up here.</p>
          )}
        </section>
      )}
      {canDetectGames && show && <WhereShown />}

      {!canDetectGames && <p className="text-[13px] text-muted">Finding games by itself works on Windows for now. Anywhere else, add what you're playing above.</p>}
      <AddGameDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function SwitchRow({ title, detail, checked, onChange }: { title: string; detail: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        <div className="mt-0.5 text-[13px] leading-relaxed text-faint">{detail}</div>
      </div>
      <Switch label={title} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

const CORNERS: { value: OverlayCorner; label: string }[] = [
  { value: "topLeft", label: "Top left" },
  { value: "topRight", label: "Top right" },
  { value: "bottomLeft", label: "Bottom left" },
  { value: "bottomRight", label: "Bottom right" },
];

/** Who's talking, over the game: on or off, where and who, with a preview. */
function OverlaySettings({ game }: { game: string | null }) {
  const { on, corner, onlyTalking, set } = useOverlayChoices();
  return (
    <section>
      <h3 className={settingsHeading}>In-game overlay</h3>
      <p className="mt-1 text-[13px] text-muted">For games in a window or borderless full screen. Clicks go straight through to the game.</p>
      <div className={`mt-3 ${settingsList}`}>
        <SwitchRow title="Show who's talking over my game" detail="While you're in a call or a voice channel." checked={on} onChange={(on) => set({ on })} />
        <AnimatePresence initial={false}>
          {on && (
            <motion.div key="choices" {...collapse} className="overflow-hidden">
              <div className="flex items-center gap-4 border-b border-line py-3.5">
                <div className="min-w-0 flex-1 font-medium">Corner</div>
                <Select label="Corner" value={corner} options={CORNERS} onChange={(corner) => set({ corner })} />
              </div>
              <SwitchRow title="Only people talking" detail="Nothing covers your game while it's quiet." checked={onlyTalking} onChange={(onlyTalking) => set({ onlyTalking })} />
              <OverlayPreview game={game ?? "Space Trader"} corner={corner} onlyTalking={onlyTalking} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}

/** A made-up game with the overlay on it, its people taking turns to talk. */
function OverlayPreview({ game, corner, onlyTalking }: { game: string; corner: OverlayCorner; onlyTalking: boolean }) {
  const me = useProfile();
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTurn((t) => t + 1), 1600);
    return () => clearInterval(timer);
  }, []);
  const person = (id: string, name: string, color: string, muted = false): OverlayPerson => ({ id, name, color, avatar: null, you: false, muted, deafened: false });
  const people = [{ ...person("you", me?.name ?? "You", me?.color ?? "#c8f542"), avatar: me?.avatar ?? null, you: true }, person("bob", "Bob", "#42d6f5"), person("carol", "Carol", "#f5a742", true)];
  const talker = ["bob", "you", ""][turn % 3];
  const color = gameColor(game);
  return (
    <div
      aria-hidden
      className="relative mt-4 aspect-video overflow-hidden rounded-xl border border-line"
      style={{
        background: `radial-gradient(60% 45% at 62% 30%, color-mix(in oklab, ${color} 55%, transparent), transparent), linear-gradient(color-mix(in oklab, ${color} 30%, #101413), #101413 62%, color-mix(in oklab, ${color} 22%, #0a0c0b) 62%, #0a0c0b)`,
      }}
    >
      <OverlayPeople view={{ game: "", corner, onlyTalking, direct: false, people }} talking={{ me: talker === "you", them: false, talking: talker ? [talker] : [] }} className="absolute inset-0 p-4" />
    </div>
  );
}

/** Your play time over the last seven days. Only you see it, and only once there's some. */
function Week({ games, now }: { games: KnownGame[]; now: number }) {
  const week = weekOf(games, now);
  const total = week.reduce((n, d) => n + d.seconds, 0);
  if (total < 60) return null;
  const most = Math.max(...week.map((d) => d.seconds));
  const of = (g: KnownGame) => week.reduce((n, d) => n + (g.days?.[d.day] ?? 0), 0);
  const top = games.reduce((a, b) => (of(b) > of(a) ? b : a));
  return (
    <section aria-label="Your week" className="flex flex-wrap items-end gap-x-8 gap-y-5">
      <div className="min-w-0 flex-1 basis-56">
        <h3 className={settingsHeading}>Your week</h3>
        <p className="mt-1 text-[13px] text-muted">Counted while selfchat is open, and only you can see it.</p>
        <p className="mt-3 font-display text-[26px] leading-none font-semibold tracking-tight tabular-nums">{playTime(total)}</p>
        <p className="mt-3 flex min-w-0 items-center gap-2 text-[13px] text-muted">
          <GameTile title={top.name} icon={top.icon} size="sm" />
          <span className="truncate">
            Mostly <span className="font-medium text-fg">{top.name}</span>, {playTime(of(top))}
          </span>
        </p>
      </div>
      <ol className="flex h-32 w-full max-w-[280px] items-stretch gap-2">
        {week.map((d, i) => {
          const date = new Date(`${d.day}T12:00`);
          const today = i === week.length - 1;
          const label = `${date.toLocaleDateString(undefined, { weekday: "long" })}: ${playTime(d.seconds)}`;
          return (
            <li key={d.day} aria-label={label} data-tooltip={label} className="flex flex-1 flex-col items-center gap-1.5">
              <span className="flex w-full flex-1 items-end">
                <span
                  className={cn("w-full rounded-md", d.seconds ? (today ? "bg-volt" : "bg-volt-edge/45") : "bg-surface-2")}
                  style={{ height: d.seconds ? `max(6px, ${(d.seconds / most) * 100}%)` : "4px" }}
                />
              </span>
              <span aria-hidden className={cn("text-[11.5px]", today ? "font-medium text-fg" : "text-faint")}>
                {date.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Whether your friends, and which communities, see the game you're playing. */
function WhereShown() {
  const communities = useCommunities((s) => s.communities);
  const { hiddenIn, setHiddenIn, hideFromFriends, setHideFromFriends } = useGames();
  const [query, setQuery] = useState("");
  const found = communities.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const all = !hideFromFriends && communities.every((c) => !hiddenIn.includes(c.id));
  return (
    <section>
      <div className="flex items-center gap-3">
        <h3 className={settingsHeading}>Where it shows</h3>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => {
            setHideFromFriends(all);
            setHiddenIn(all ? communities.map((c) => c.id) : []);
          }}
        >
          {all ? "Turn all off" : "Turn all on"}
        </Button>
      </div>
      <p className="mt-1 text-[13px] text-muted">Nobody sees it while you appear offline. A community you join later starts on.</p>
      {communities.length > LONG && (
        <div className="relative mt-3">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input aria-label="Search your communities" placeholder="Search your communities" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-9" />
        </div>
      )}
      <ul className={`mt-3 ${settingsList}`}>
        {!query.trim() && (
          <Line
            picture={
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted">
                <Users className="size-5" />
              </span>
            }
            title="Friends"
            detail="In your chats, the Friends page and your profile"
          >
            <Switch label="Show your game to friends" checked={!hideFromFriends} onCheckedChange={(on) => setHideFromFriends(!on)} />
          </Line>
        )}
        {found.map((c) => (
          <Line
            key={c.id}
            picture={<Avatar name={c.name} color={c.color} src={c.picture} size="md" />}
            title={c.name}
            detail={c.offline ? "Not responding" : c.members.length === 1 ? "1 member" : `${c.members.length} members`}
          >
            <Switch
              label={`Show your game in ${c.name}`}
              checked={!hiddenIn.includes(c.id)}
              onCheckedChange={(on) => setHiddenIn(on ? hiddenIn.filter((id) => id !== c.id) : [...hiddenIn, c.id])}
            />
          </Line>
        ))}
        {!found.length && !!query.trim() && <li className="py-3.5 text-[13.5px] text-muted">No community called that.</li>}
      </ul>
    </section>
  );
}

/** The programs open now, to add one selfchat didn't see as a game. */
function AddGameDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [programs, setPrograms] = useState<DetectedGame[] | null>(null);
  const { games, add } = useGames();
  useEffect(() => {
    if (!open) return;
    let closed = false;
    setPrograms(null);
    void openPrograms()
      .catch(() => [])
      .then((found) => !closed && setPrograms(found));
    return () => {
      closed = true;
    };
  }, [open]);
  const left = programs?.filter((p) => !games.some((g) => g.added && g.path === p.path));
  return (
    <Dialog open={open} onClose={onClose} title="Add a game" description="Choose your game from the programs open now.">
      {left && !left.length ? (
        <p className="py-4 text-[13.5px] text-muted">Nothing else is open. Start your game, then come back here.</p>
      ) : (
        <ul aria-busy={!left} className="-mx-2 flex max-h-80 min-h-24 flex-col gap-0.5 overflow-y-auto">
          {left?.map((p) => (
            <li key={p.path}>
              <button
                type="button"
                onClick={() => {
                  add(p);
                  onClose();
                }}
                className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hover"
              >
                <GameTile title={p.name} icon={p.icon} />
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
