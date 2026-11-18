/** A failure with a plain-words message, ready to show. */
export class CoreError extends Error {}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Something went wrong. Try again.";
}
