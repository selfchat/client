/**
 * What the small call bar says about video while the call is made small:
 * who's sharing their screen and whose camera is on, so nothing shows
 * without you knowing.
 */

export type VideoPerson = { name: string; camera: boolean; screen: boolean };

/** "Bob", "Bob and Carol", "Bob, Carol and Dave", "Bob, Carol and 2 others". */
function names(list: string[]): string {
  if (list.length <= 2) return list.join(" and ");
  if (list.length === 3) return `${list[0]}, ${list[1]} and ${list[2]}`;
  return `${list[0]}, ${list[1]} and ${list.length - 2} others`;
}

/**
 * The line for others' screens and cameras, and your camera (your own
 * shared screen has its own bar). `null` when no video is on.
 */
export function callVideoText(people: VideoPerson[], myCamera: boolean): string | null {
  const parts: string[] = [];
  const screens = people.filter((p) => p.screen).map((p) => p.name);
  const cameras = people.filter((p) => p.camera).map((p) => p.name);
  // One person with both: one sentence.
  if (screens.length === 1 && cameras.length === 1 && screens[0] === cameras[0]) parts.push(`${screens[0]} is sharing their screen, with their camera on`);
  else {
    if (screens.length === 1) parts.push(`${screens[0]} is sharing their screen`);
    else if (screens.length > 1) parts.push(`${names(screens)} are sharing their screens`);
    if (cameras.length === 1) parts.push(`${cameras[0]}'s camera is on`);
    else if (cameras.length > 1) parts.push(`${names(cameras)} have their cameras on`);
  }
  if (myCamera) parts.push("your camera is on");
  if (parts.length === 0) return null;
  const text = parts.join(", ");
  return text[0]!.toUpperCase() + text.slice(1);
}
