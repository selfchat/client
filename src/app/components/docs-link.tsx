/**
 * "Learn more": opens a guide in the browser. Shows nothing when the app
 * was built without the guides' address (see `lib/docs.ts`). And
 * `ExternalLink`, for another site's address in a sentence.
 */
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BookOpen } from "@selfchat/ui/icons";
import { cn } from "@selfchat/ui";
import { docsUrl } from "../lib/docs";

export function DocsLink({ path, children = "Learn more", className }: { path: string; children?: React.ReactNode; className?: string }) {
  const url = docsUrl(path);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (!isTauri()) return;
        e.preventDefault();
        void openUrl(url);
      }}
      className={cn("inline-flex w-fit items-center gap-1.5 text-[13px] text-volt-text underline-offset-2 hover:underline", className)}
    >
      <BookOpen className="size-3.5 shrink-0" aria-hidden />
      {children}
    </a>
  );
}

/** Another site's address in a sentence, opened in the browser. Shows the
    address without `https://`. */
export function ExternalLink({ url, className }: { url: string; className?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (!isTauri()) return;
        e.preventDefault();
        void openUrl(url);
      }}
      className={cn("font-medium text-volt-text underline underline-offset-2 hover:text-fg", className)}
    >
      {url.replace(/^https:\/\//, "").replace(/\/$/, "")}
    </a>
  );
}
