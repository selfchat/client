const kinds = new Map([
  ["android", "Android phone"],
  ["windows", "Windows PC"],
  ["macos", "Mac"],
  ["linux", "Linux PC"],
  ["ios", "iPhone or iPad"],
]);

export function deviceDetails({ name, platform, version }: { name: string; platform: string | null; version: string | null }) {
  const kind = kinds.get(platform ?? "");
  const title = (name.trim() !== "Another device" && name.trim()) || kind || "Another device";
  const detail = [kind !== title && kind, version && "selfchat " + version].filter(Boolean).join(" · ");
  return { title, detail, kind };
}
