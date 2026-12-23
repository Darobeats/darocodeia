/**
 * The Daro assistant is an internal tool: it is shown only to signed-in users,
 * and never on top of the embed viewer (/view), which must render the external page clean.
 */
export function shouldShowChat(pathname: string, isSignedIn: boolean): boolean {
  if (!isSignedIn) return false;
  return !pathname.startsWith("/view");
}
