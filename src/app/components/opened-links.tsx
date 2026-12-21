/**
 * selfchat links opened from outside the app go where you'd paste them:
 * a friend link to Add a friend, an invite or owner link to the
 * community dialog, a pairing link to Settings › Mailbox, a message link to
 * its message. The others are filled
 * in for you to look at and confirm; nothing happens on its own.
 */
import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { api } from "../core/api";
import { useOpenMessageLink } from "../core/message-links";
import { useUi } from "../core/ui-store";
import { cleanOpenedLink, openedLinkKind } from "../lib/opened-links";

/** Mount once, inside the app (after signing in, so links wait until then). */
export function useOpenedLinks() {
  const navigate = useNavigate();
  const openMessageLink = useOpenMessageLink();
  useEffect(
    () =>
      api.onLinksOpened((links) => {
        // Several at once (a burst of clicks): the newest one counts.
        const link = links.map(cleanOpenedLink).findLast((l) => openedLinkKind(l) !== null);
        if (!link) return;
        const ui = useUi.getState();
        ui.close();
        if (openedLinkKind(link) === "message") return openMessageLink(link);
        ui.setLinkOpened(link);
        switch (openedLinkKind(link)) {
          case "friend":
            ui.open("addFriend");
            break;
          case "invite":
            ui.open("joinCommunity");
            break;
          case "owner":
            ui.open("createCommunity");
            break;
          case "pair":
            void navigate({ to: "/settings", hash: "node" });
            break;
        }
      }),
    [navigate, openMessageLink],
  );
}
