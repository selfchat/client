/**
 * Stops your recovery words being pasted into selfchat: into a message, a
 * link field, your profile or any other box. The core refuses to send or
 * save them too, however they got there; this says so before they're even in
 * the box. Checked on this device only.
 */
import { useEffect, useState } from "react";
import { Button, Dialog } from "@selfchat/ui";
import { api } from "../core/api";
import { looksLikeWords } from "../lib/words-shape";
import { DocsLink } from "./docs-link";

type Box = HTMLInputElement | HTMLTextAreaElement;

export function WordsGuard() {
  const [caught, setCaught] = useState(false);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const box = e.target;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!(box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) || !looksLikeWords(text)) return;
      // Held back until it's known not to be yours, then put in as usual.
      e.preventDefault();
      e.stopImmediatePropagation();
      void api
        .givesAwayWords(text)
        .catch(() => false)
        .then((mine) => (mine ? setCaught(true) : insert(box, text)));
    };
    document.addEventListener("paste", onPaste, true);
    return () => document.removeEventListener("paste", onPaste, true);
  }, []);
  return (
    <Dialog
      open={caught}
      onClose={() => setCaught(false)}
      title="These are your recovery words"
      description="Nobody from selfchat will ever ask for them."
    >
      <div className="text-left">
        <p className="text-[13.5px] leading-relaxed text-muted">
          Anyone who has them can take over your account, so selfchat won't send or save them. If someone asked you for them, they're trying
          to get into your account: don't answer, and block them.
        </p>
        <DocsLink path="privacy-and-safety/recovery-words" className="mt-3" />
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={() => setCaught(false)}>
            Keep them private
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Puts text where the cursor is, as pasting would: undo and React both see it. */
function insert(box: Box, text: string) {
  box.focus();
  if (!document.execCommand("insertText", false, text)) {
    box.setRangeText(text, box.selectionStart ?? box.value.length, box.selectionEnd ?? box.value.length, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
