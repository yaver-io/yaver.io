// Which screens the app shows. Login stays the first screen for signed-out users.
const OPEN = ["/", "/login", "/auth", "/oauth-callback", "/two-factor-challenge", "/legal"];
const SIGNED_IN = ["/pcs", "/add-box", "/me", "/pc-rescue", "/pc-running", "/pc-keep", "/box", "/two-factor-setup", "/approve-device"];
const inside = (list: string[], path: string) => list.some((r) => path === r || (r !== "/" && path.startsWith(`${r}/`)));

/** Where to go instead, or null when the screen is fine. */
export function routeFor(path: string, signedIn: boolean): "/login" | "/pcs" | null {
  if (inside(OPEN, path)) return null;
  if (!signedIn) return "/login";
  return inside(SIGNED_IN, path) ? null : "/pcs";
}
