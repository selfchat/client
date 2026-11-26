import { useState } from "react";
import { create } from "zustand";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button, Checkbox, Dialog } from "@selfchat/ui";
import { isTrusted, siteOf, trustSite } from "../lib/trusted-links";

const useLinkCheck = create<{ url: string | null; ask: (url: string | null) => void }>((set) => ({
  url: null,
  ask: (url) => set({ url }),
}));

/**
 * Opens a link someone sent. Links to a trusted website open straight away;
 * any other asks first and shows where it really goes.
 */
export function openLink(url: string) {
  if (!siteOf(url)) return;
  if (isTrusted(url)) void openUrl(url);
  else useLinkCheck.getState().ask(url);
}

/** Asks before a link leaves selfchat. Mount once. */
export function LinkCheckDialog() {
  const url = useLinkCheck((s) => s.url);
  const ask = useLinkCheck((s) => s.ask);
  // Kept while the dialog animates out.
  const [shown, setShown] = useState<string | null>(null);
  if (url && url !== shown) setShown(url);
  const close = () => ask(null);
  return (
    <Dialog open={!!url} onClose={close} title="Open this link?" description="It goes to a website outside selfchat. Only open links you trust.">
      {shown && <Body key={shown} url={shown} onClose={close} />}
    </Dialog>
  );
}

function Body({ url, onClose }: { url: string; onClose: () => void }) {
  const [trust, setTrust] = useState(false);
  const site = siteOf(url) ?? "";
  // The real website stands out, so a link dressed up as another can't hide it.
  const at = hostAt(url, site);
  return (
    <>
      <p className="rounded-xl border border-line bg-surface px-3 py-2.5 text-[13px] break-all text-muted">
        {at >= 0 ? (
          <>
            {url.slice(0, at)}
            <span className="font-semibold text-fg">{url.slice(at, at + site.length)}</span>
            {url.slice(at + site.length)}
          </>
        ) : (
          url
        )}
      </p>
      <label className="mt-4 flex items-center gap-2.5 text-[13.5px]">
        <Checkbox checked={trust} onCheckedChange={(v) => setTrust(v === true)} />
        <span>
          Trust links to <span className="font-medium">{site}</span> from now on
        </span>
      </label>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Go back
        </Button>
        <Button
          variant="primary"
          data-autofocus
          onClick={() => {
            if (trust) trustSite(site);
            void openUrl(url);
            onClose();
          }}
        >
          Open link
        </Button>
      </div>
    </>
  );
}

/** Where the website starts in the link: after any "name@" before it. */
function hostAt(url: string, site: string): number {
  const start = url.indexOf("//") + 2;
  const end = url.slice(start).search(/[/?#]/);
  const authority = end < 0 ? url.length : start + end;
  const from = Math.max(start, url.lastIndexOf("@", authority) + 1);
  return url.toLowerCase().indexOf(site, from);
}
