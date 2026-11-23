/**
 * Reads new messages out to screen readers, politely (after whatever
 * they're saying). Muted chats stay quiet unless you're @-mentioned, like
 * notifications; requests and ignored people never announce. Mount once.
 */
import { useEffect, useState } from "react";
import { api } from "../core/api";

export function Announcer() {
  const [text, setText] = useState("");
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.kind !== "incoming" || (e.muted && !e.mentionsMe)) return;
        const where = e.chatTitle !== e.author ? ` in ${e.chatTitle}` : "";
        setText(`${e.author}${where}: ${e.body}`);
      }),
    [],
  );
  return (
    <div aria-live="polite" role="status" className="sr-only">
      {text}
    </div>
  );
}
