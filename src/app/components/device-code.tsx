import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, Loader2 } from "@selfchat/ui/icons";
import { Button, CodeBlocks, Shimmer } from "@selfchat/ui";

export function DeviceCode({ code, waiting }: { code: string | null; waiting: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-surface px-2 py-4 text-center">
      {code ? (
        <>
          <span className="rounded-xl bg-white p-3">
            <QRCodeSVG value={code} size={148} level="M" fgColor="#0f1211" title="QR code to add a device" />
          </span>
          <CodeBlocks code={code} />
          <CopyCode key={code} code={code} />
        </>
      ) : <Loader2 className="size-6 animate-spin text-muted" />}
      <div role="status" className="text-[13px] text-muted">
        <Shimmer>{code ? waiting : "Making a code…"}</Shimmer>
        {code && <p className="mt-1 text-[12px] text-faint">The code works for 10 minutes.</p>}
      </div>
    </div>
  );
}

export function DeviceFailure({ message }: { message: string | null }) {
  return (
    <span role="alert" className="block text-center text-[13px] text-muted">
      Keep both devices online. If the new one is signed in, check Your devices before trying again.
      {message && <span className="mt-2 block text-[12px] [overflow-wrap:anywhere] text-faint">{message}</span>}
    </span>
  );
}

/** Copies the code, and says so for a moment. */
function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label="Copy the code"
      data-tooltip={copied ? undefined : "Copy the code"}
      onClick={async () => {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
    </Button>
  );
}
