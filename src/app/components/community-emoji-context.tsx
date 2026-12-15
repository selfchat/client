import { createContext, useContext, useMemo, type ReactNode } from "react";
import { api } from "../core/api";
import type { Community } from "../core/communities";
import type { EmojiSuggestion } from "@selfchat/ui";
import type { CustomEmojiSet } from "./emoji-panel";

/**
 * The emoji of the community whose channel is open, for the pickers, the
 * `:name` suggestions and the messages and reactions that use them.
 * Outside a community there are none.
 */
const CommunityEmoji = createContext<CustomEmojiSet | null>(null);

export function CommunityEmojiProvider({ community, children }: { community: Community; children: ReactNode }) {
  const set = useMemo<CustomEmojiSet | null>(
    () =>
      community.emoji.length
        ? { label: community.name, color: community.color, items: community.emoji.map((e) => ({ name: e.name, picture: api.attachmentUrl("emoji", e.file) })) }
        : null,
    [community.name, community.color, community.emoji],
  );
  return <CommunityEmoji.Provider value={set}>{children}</CommunityEmoji.Provider>;
}

/** The open community's emoji, or null outside one. */
export function useCommunityEmoji(): CustomEmojiSet | null {
  return useContext(CommunityEmoji);
}

type Suggestions = { preload?: () => void; resolve?: (name: string) => string | undefined; find: (query: string) => EmojiSuggestion[]; picked?: (emoji: string) => void };

/** `:name` suggestions with the community's own emoji first; picking one types `:name:`. */
export function withCustomEmoji(base: Suggestions, custom: CustomEmojiSet | null): Suggestions {
  if (!custom) return base;
  return {
    preload: base.preload,
    resolve: (name) => custom.items.some((e) => e.name === name) ? undefined : base.resolve?.(name),
    find(query) {
      const q = query.toLowerCase();
      const own = custom.items
        .filter((e) => e.name.includes(q))
        .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
        .slice(0, 8)
        .map((e) => ({ emoji: `:${e.name}:`, name: e.name, picture: e.picture }));
      return [...own, ...base.find(query)].slice(0, 8);
    },
    picked: (emoji) => {
      if (!emoji.startsWith(":")) base.picked?.(emoji);
    },
  };
}
