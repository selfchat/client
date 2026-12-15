import { useEffect, useState } from "react";
import { Button, Dialog, Field, Input, Switch } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import type { GameActivity } from "../core/bindings";
import { canDetectGames, useDetection } from "../core/game-detection";
import { useCall, useProfile } from "../core/queries";
import { stopScreenShare, useScreenShare } from "../core/video";
import { gameLink, playingTime } from "../lib/game-activity";
import { CAN_DO_VIDEO } from "../lib/video-codec";
import { openLink } from "./link-check";
import { CAN_SHARE_SCREEN, shareScreen } from "./share-screen";

export function LiveBadge() {
  return <span className="shrink-0 rounded-full bg-danger-fill px-2 py-0.5 text-[11.5px] font-medium text-on-danger">Live</span>;
}

export function GameDetails({ game, you }: { game: GameActivity; you: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const url = gameLink(game.join);
  return (
    <div className="flex max-w-full flex-col items-center gap-1 text-center text-[12.5px] wrap-anywhere text-muted">
      <span className="font-medium text-fg">Playing {game.title}</span>
      {game.details && <span>{game.details}</span>}
      <span>{playingTime(game.started, now)}</span>
      {!you && url && <Button size="sm" onClick={() => openLink(url)}>Join game</Button>}
    </div>
  );
}

export function ActivityControls({ channel }: { channel: string }) {
  const call = useCall().data;
  const profile = useProfile();
  const detecting = useDetection((s) => s.channel === channel);
  const sharing = useScreenShare((s) => s.what);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [join, setJoin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (call?.chatId !== channel || !call.games || !profile) return null;
  const mine = call.games[profile.identityId];
  const save = async (game: GameActivity | null) => {
    setBusy(true);
    try {
      useDetection.setState({ channel: null });
      await api.setGameActivity(channel, game);
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e));
      setOpen(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {CAN_DO_VIDEO && CAN_SHARE_SCREEN && (
        <Button onClick={() => void (call.screen ? stopScreenShare() : shareScreen())}>
          {call.screen ? "Stop sharing" : "Share screen"}
        </Button>
      )}
      {canDetectGames && (
        <div className="flex items-center gap-2 text-[13px]" data-tooltip={mine && !detecting ? "Clear your current game activity first." : "Automatically show recognised game names to everyone here until you leave."}>
          Detect games
          <Switch label="Detect games" checked={detecting} disabled={busy || (!detecting && !!mine)}
            onCheckedChange={(on) => {
              if (on) useDetection.setState({ channel });
              else void save(null);
            }} />
        </div>
      )}
      <Button onClick={() => {
        setTitle(mine?.title ?? "");
        setDetails(mine?.details ?? "");
        setJoin(mine?.join ?? "");
        setError("");
        setOpen(true);
      }}>Game activity</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Game activity" description="Show what you're playing to everyone in this voice channel.">
        <form className="flex flex-col gap-4" onSubmit={(event) => {
          event.preventDefault();
          const link = gameLink(join.trim());
          if (join.trim() && !link) return setError("Enter a valid https link or leave it blank.");
          if (!title.trim() || busy) return;
          void save({ title: title.trim(), details: details.trim(), join: link ?? "",
            started: mine?.title === title.trim() ? mine.started : Math.floor(Date.now() / 1000) });
        }}>
          {detecting && <p className="text-[13px] text-muted">Saving your own activity turns off automatic detection.</p>}
          <Field label="Game"><Input data-autofocus required maxLength={96} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          {sharing && <Button type="button" size="sm" variant="ghost" onClick={() => setTitle(sharing.slice(0, 96))}>Use shared window name</Button>}
          <Field label="Details (optional)"><Input maxLength={160} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
          <Field label="Join link (optional)"><Input type="url" maxLength={512} value={join} onChange={(e) => setJoin(e.target.value)} /></Field>
          <p className="text-[12.5px] text-muted">Anyone in this channel can copy the link. Leaving clears your game activity.</p>
          {error && <p role="alert" className="text-danger">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {mine && <Button type="button" disabled={busy} onClick={() => void save(null)}>Clear activity</Button>}
            <Button type="submit" variant="primary" disabled={busy || !title.trim()}>Save</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
