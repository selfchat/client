/**
 * Settings › Games: the game running now, the games found on this computer
 * (or added by hand) with a switch each, and whether friends and which
 * communities may see what you're playing. Everything here stays on this
 * computer; others only ever get the name of the game you're playing and
 * since when.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Avatar, Button, Dialog, Input, Switch } from "@selfchat/ui";
import { Gamepad2, Plus, Search, Users, X } from "@selfchat/ui/icons";
import { useCommunities } from "../core/communities";
import { canDetectGames, useGame, useGames, useLookForGames } from "../core/game-detection";
import { openPrograms } from "../core/native-capture";
import { useCall } from "../core/queries";
import type { DetectedGame } from "../lib/game-activity";
import { lastPlayed } from "../lib/game-list";
import { openGameActivity } from "./game-activity";
import { settingsHeading, settingsList } from "./settings-window";

/** A search box appears once a list is longer than this. */
const LONG = 8;

function GameIcon({ icon }: { icon: string | null }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-2 text-muted">
      {icon ? <img src={icon} alt="" className="size-7" /> : <Gamepad2 className="size-5" />}
    </span>
  );
}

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
  const { games, show, setShow, setOff, remove } = useGames();
  const [adding, setAdding] = useState(false);
  const inVoice = !!call?.games;

  return (
    <>
      {canDetectGames && (
        <section aria-label="Playing now" className="flex items-center gap-3.5 rounded-2xl bg-surface px-4 py-3.5">
          <GameIcon icon={running?.icon ?? null} />
          <div className="min-w-0 flex-1" role="status">
            <p className="truncate font-medium">{running ? running.name : "No game running"}</p>
            <p className="mt-0.5 text-[13px] text-muted">{running ? "Running now" : "Not seeing your game? Open it, then add it."}</p>
          </div>
          <Button onClick={() => setAdding(true)}>
            <Plus /> Add a game
          </Button>
        </section>
      )}

      <div className={settingsList}>
        {canDetectGames && (
          <SwitchRow title="Show the game I'm playing" detail="Friends and your communities see its name and for how long." checked={show} onChange={setShow} />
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

      {canDetectGames && (
        <section>
          <h3 className={settingsHeading}>Your games</h3>
          <p className="mt-1 text-[13px] text-muted">Turn one off and selfchat acts as if it isn't running.</p>
          {games.length ? (
            <ul className={`mt-3 ${settingsList}`}>
              {games.map((g) => (
                <Line
                  key={g.name}
                  picture={<GameIcon icon={g.icon} />}
                  title={g.name}
                  detail={running?.name === g.name ? "Playing now" : g.last === null ? "Added by you" : `Last played ${lastPlayed(g.last, Date.now())}`}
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
                <GameIcon icon={p.icon} />
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
