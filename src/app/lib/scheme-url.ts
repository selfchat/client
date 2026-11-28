/**
 * The address of something the app serves itself (a file in a message, a
 * GIF, a local file). Windows' and Android's web views serve these as
 * http://<scheme>.localhost; the others as <scheme>://localhost.
 */
export function schemeUrl(scheme: string, path: string, userAgent = navigator.userAgent): string {
  return /Windows|Android/i.test(userAgent) ? `http://${scheme}.localhost/${path}` : `${scheme}://localhost/${path}`;
}

