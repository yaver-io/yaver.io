// Handing a finished sign-in to Yaver on this computer (`yaver auth`, opened
// with /auth?client=desktop&dstate=<one-time code>).
//
// Pure decisions, no imports: tested by lib/desktopHandoff.test.ts.
//
// The old way wrote the sign-in into an address:
//   the listener address, a question mark, then the sign-in itself.
// An address ends up in the browser's history, in the address bar, and in any
// program that reads either. The sign-in now travels in the BODY of one POST
// to the listener on this computer, together with the one-time code that the
// waiting program made up itself and put on the sign-in page's address. The
// code is not a secret worth anything alone: it only lets the listener tell
// "the answer to the question I asked" from an answer somebody else sent.
//
// What the listener on the computer must do (it lives in desktop/agent, not
// here): accept POST only, read `token` and `state` from the form body, never
// from the address; compare `state` with its own code; check the `Origin`
// header is the site it opened; take exactly one answer; close.
//
// There is no fallback to the old way. Without a valid one-time code the page
// says so and nothing is sent.

/** The only place a sign-in is ever handed to. Fixed: never taken from a page address. */
export const DESKTOP_LISTENER = "http://127.0.0.1:19836/callback";

/** Name of the one-time code on the sign-in page's address. */
export const DESKTOP_STATE_PARAM = "dstate";

export const DESKTOP_OLD_PROGRAM =
  "This sign-in was started by an older Yaver on this computer. Update Yaver, then start the sign-in again.";
export const DESKTOP_NO_SIGN_IN = "The sign-in did not finish. Start it again from Yaver on this computer.";

/** A one-time code as the waiting program makes it: 32 to 128 URL-safe characters. */
export function desktopState(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return /^[A-Za-z0-9_-]{32,128}$/.test(raw) ? raw : "";
}

export type DesktopHandoff =
  | { ok: true; method: "POST"; action: string; fields: { token: string; state: string } }
  | { ok: false; sentence: string };

export function desktopHandoff(token: unknown, rawState: unknown): DesktopHandoff {
  const state = desktopState(rawState);
  if (!state) return { ok: false, sentence: DESKTOP_OLD_PROGRAM };
  if (typeof token !== "string" || !token.trim() || /\s/.test(token.trim())) {
    return { ok: false, sentence: DESKTOP_NO_SIGN_IN };
  }
  // The address is the constant: nothing of the sign-in or the code is in it.
  return { ok: true, method: "POST", action: DESKTOP_LISTENER, fields: { token: token.trim(), state } };
}

/** The sign-in as this site's own cookie holds it right after signing in. */
export function tokenFromCookie(cookie: unknown): string {
  if (typeof cookie !== "string") return "";
  for (const part of cookie.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() === "yaver_auth_token") {
      try { return decodeURIComponent(part.slice(at + 1).trim()); } catch { return ""; }
    }
  }
  return "";
}

type FormDoc = {
  createElement(tag: string): any;
  body: { appendChild(el: any): unknown };
};

/**
 * Send it: one form POST, as a page change, so the listener's answer ("you can
 * close this tab") is what the person sees. Returns the sentence to show when
 * nothing was sent, or null when the form went out.
 */
export function sendDesktopHandoff(doc: FormDoc, token: unknown, rawState: unknown): string | null {
  const h = desktopHandoff(token, rawState);
  if (!h.ok) return h.sentence;
  const form = doc.createElement("form");
  form.method = h.method;
  form.action = h.action;
  form.style.display = "none";
  for (const [name, value] of Object.entries(h.fields)) {
    const input = doc.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  doc.body.appendChild(form);
  form.submit();
  return null;
}
