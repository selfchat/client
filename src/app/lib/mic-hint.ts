/**
 * Spotting a microphone that's another app's output: someone who runs their
 * own noise suppression or voice effects may want selfchat's processing off,
 * so it isn't done twice. Goes by the words such devices have in their
 * names; a guess, so it's only ever a hint.
 */
const PROCESSED = /virtual|\bcable\b|noise[ -]?(suppress|cancel|remov|reduc)|denois|voice[ -]?(changer|mod)|broadcast|loopback|aggregate|\bmix(er)?\b|monitor of/i;

export function looksProcessed(name: string | null | undefined): boolean {
  return !!name && PROCESSED.test(name);
}

/** The name of the microphone calls use: the one you picked, or the system's. */
export function micInUse(d: {
  microphones: { id: string; name: string }[];
  microphone: string | null;
  systemMicrophone: string | null;
}): string | null {
  return d.microphones.find((m) => m.id === d.microphone)?.name ?? d.systemMicrophone;
}
