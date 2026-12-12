const editors = ["notifications", "channelSettings", "renameCategory", "role", "memberRoles", "permissions"];

export function isCommunityEditor(page: string) {
  return editors.includes(page);
}

export function communitySettingsHash(id: string, page = "overview", target?: string | null) {
  return ["community", encodeURIComponent(id), page, ...(target ? [encodeURIComponent(target)] : [])].join("/");
}

export function readCommunitySettings(hash: string) {
  const [, id, page = "overview", target] = hash.split("/");
  try {
    return { id: decodeURIComponent(id ?? ""), page, target: target ? decodeURIComponent(target) : null };
  } catch {
    return { id: "", page: "overview", target: null };
  }
}
