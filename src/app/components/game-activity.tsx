/**
 * The game you're playing, in a voice channel: the Live badge, what others
 * see of a game, and the dialog to write your own activity.
 */
import { SettingsField as Field } from "./settings-ui";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { Button, Dialog, Input, cn } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import type { GameActivity } from "../core/bindings";
import { shownGame, useGame, useGames } from "../core/game-detection";
import { useCall, useProfile } from "../core/queries";
import { gameLink, playingTime } from "../lib/game-activity";
import { GameTile } from "./game-tile";
import { openLink } from "./link-check";
import { useMinute } from "./playing-now";

/** `small` for lists, where rows sit close together. */
export function LiveBadge({ small = false }: { small?: boolean }) {
  return (
    <span className={cn("shrink-0 rounded-full bg-danger-fill font-medium text-on-danger", small ? "px-1.5 text-[10.5px] leading-4" : "px-2 py-0.5 text-[11.5px]")}>
      Live
    </span>
  );
}

export function GameDetails({ game, you }: { game: GameActivity; you: boolean }) {
  const now = useMinute();
  const url = gameLink(game.join);
  return (
    <div className="flex max-w-full flex-col items-center gap-1 text-center text-[12.5px] wrap-anywhere text-muted">
      <span className="flex max-w-full items-center gap-2 font-medium text-fg">
        <GameTile title={game.title} size="sm" />
        <span className="truncate">Playing {game.title}</span>
      </span>
      {game.details && <span>{game.details}</span>}
      <span>{playingTime(game.started, now)}</span>
      {!you && url && <Button size="sm" onClick={() => openLink(url)}>Join game</Button>}
    </div>
  );
}

const useGameDialog = create<{ open: boolean }>(() => ({ open: false }));

/** Opens the Game activity dialog (Settings › Games). */
export const openGameActivity = () => useGameDialog.setState({ open: true });

/** What you're playing, as your voice channel sees it. Mount once. */
export function GameActivityDialog() {
  const call = useCall().data;
  const profile = useProfile();
  const open = useGameDialog((s) => s.open) && !!call?.games && !!profile;
  const mine = profile ? call?.games?.[profile.identityId] : undefined;
  const { running, own } = useGame();
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [join, setJoin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const close = () => useGameDialog.setState({ open: false });
  useEffect(() => {
    if (!open) return;
    setTitle(mine?.title ?? running?.name ?? "");
    setDetails(mine?.details ?? "");
    setJoin(mine?.join ?? "");
    setError("");
    // Filled in as it opens; a game starting meanwhile doesn't change what you're typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const save = async (game: GameActivity | null) => {
    if (!call) return;
    setBusy(true);
    try {
      // Yours stays instead of the game that was found, until you leave or clear it.
      useGame.setState({ own: !!game });
      if (game || !shownGame(running, call.chatId, useGames.getState())) await api.setGameActivity(call.chatId, game);
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={close} title="Game activity" description="Show what you're playing to everyone in this voice channel.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const link = gameLink(join.trim());
          if (join.trim() && !link) return setError("Enter a valid https link or leave it blank.");
          if (!title.trim() || busy) return;
          void save({
            title: title.trim(),
            details: details.trim(),
            join: link ?? "",
            started: mine?.title === title.trim() ? mine.started : Math.floor(Date.now() / 1000),
          });
        }}
      >
        <Field label="Game">
          <Input data-autofocus required maxLength={96} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Details (optional)">
          <Input maxLength={160} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
        <Field label="Join link (optional)">
          <Input type="url" maxLength={512} value={join} onChange={(e) => setJoin(e.target.value)} />
        </Field>
        <p className="text-[12.5px] text-muted">Anyone in this channel can copy the link. Leaving clears your game activity.</p>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {own && (
            <Button type="button" disabled={busy} onClick={() => void save(null)}>
              Clear activity
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
