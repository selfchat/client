import type { ReactNode } from "react";
import { Button } from "@selfchat/ui";

export function CommunityEditor({ open, title, description, onClose, children }: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div><Button variant="ghost" size="sm" onClick={onClose}>Back</Button></div>
      <header>
        <h1 className="font-display text-[22px] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-[13.5px] text-muted">{description}</p>
      </header>
      {children}
    </>
  );
}
