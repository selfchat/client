import type { ReactNode } from "react";
import { Button } from "@selfchat/ui";
import { ArrowLeft } from "@selfchat/ui/icons";

/** One thing's own page in community settings. `onClose` adds Back, where the sections beside it don't lead there. */
export function CommunityEditor({ open, title, description, onClose, children }: {
  open: boolean;
  title: string;
  description: string;
  onClose?: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      {onClose && (
        <div className="-mt-2 -mb-3 -ml-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            <ArrowLeft /> Back
          </Button>
        </div>
      )}
      <header>
        <h1 className="font-display text-[22px] leading-tight font-semibold tracking-tight">{title}</h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">{description}</p>
      </header>
      {children}
    </>
  );
}
