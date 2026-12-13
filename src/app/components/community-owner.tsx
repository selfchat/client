import { Crown } from "@selfchat/ui/icons";

export function CommunityOwnerBadge() {
  return (
    <span className="inline-flex size-[18px] shrink-0 items-center justify-center self-center rounded-md bg-warning/15 text-warning" data-tooltip="Community owner">
      <Crown aria-label="Community owner" className="size-3.5 fill-current" />
    </span>
  );
}
