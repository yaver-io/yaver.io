// Where to go after sign-in. A page that needs sign-in sends its own path as
// `?return=` (older pages: `?next=`). Only a path on this site is accepted, so
// a link to our sign-in page can never send a signed-in user somewhere else.
// No imports: runs under `node --experimental-strip-types --test`.

/** The path itself when it is a plain path on this site, otherwise undefined. */
export function safeSitePath(value?: string | null): string | undefined {
  if (!value) return undefined;
  const path = value.trim();
  // "/pcs" yes. "//host", "/\host" and "https://host" are other sites to a browser.
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return undefined;
  // Tabs and line breaks are dropped by browsers, which can turn "/\t/host" into "//host".
  if (/[\u0000-\u001f\u007f]/.test(path)) return undefined;
  if (path.length > 2000) return undefined;
  try {
    const base = "https://site.invalid";
    const url = new URL(path, base);
    if (url.origin !== base) return undefined;
  } catch {
    return undefined;
  }
  return path;
}

/** The destination a sign-in link asked for: `return` first, then `next`. */
export function signInDestination(params: { get(name: string): string | null }): string | undefined {
  return safeSitePath(params.get("return")) ?? safeSitePath(params.get("next"));
}

/** Where a signed-in user lands when the link asked for nothing. */
export const SIGNED_IN_HOME = "/pcs";
