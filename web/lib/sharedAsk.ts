// Where this browser asks about PCs other people shared with the signed-in user.
//
// Pure decision: tested by lib/sharedAsk.test.ts.
//
// With the hosted account: this site's own /api/box, which passes the question
// and the caller's sign-in on to the hosted account server.
//
// With a private server address saved in this browser (lib/privateVps.ts), the
// sign-in in this browser belongs to THAT server. It must never be sent to the
// hosted site: the hosted site has no business seeing it, and the hosted
// account server would not know it anyway. The private server's own /box route
// has no answer for a browser's cross-site check today, so the browser cannot
// ask it directly either. So the page asks nobody and says so in a sentence.
// When the account server answers that check for /box, change only `direct`
// below: the page then asks the private server itself, still never this site.

import { normalizePrivateVpsUrl } from "./privateVps.ts";

export const SHARED_NEED_HOSTED =
  "PCs that other people share with you are not shown here. This browser uses your own server, and shared PCs need the hosted Yaver account.";

/** True once a private server's /box route answers a browser's cross-site check. */
const PRIVATE_SERVER_ANSWERS_BROWSERS = false;

export type SharedAskWay =
  /** Ask this site; it passes the question to the hosted account server. */
  | { kind: "hosted"; url: "/api/box" }
  /** Ask the private server itself. The sign-in goes only there. */
  | { kind: "direct"; url: string }
  /** Ask nobody. `sentence` is what the page shows. */
  | { kind: "none"; sentence: string };

/**
 * `savedAddress` is the raw value saved in this browser, or null. Anything
 * saved there, even an address that is no longer valid, means the sign-in may
 * belong to another server: the hosted site is then never asked.
 */
export function sharedAskWay(savedAddress: string | null | undefined, directWorks: boolean = PRIVATE_SERVER_ANSWERS_BROWSERS): SharedAskWay {
  if (savedAddress === null || savedAddress === undefined || savedAddress.trim() === "") return { kind: "hosted", url: "/api/box" };
  const base = normalizePrivateVpsUrl(savedAddress);
  if (base && directWorks) return { kind: "direct", url: `${base}/box` };
  return { kind: "none", sentence: SHARED_NEED_HOSTED };
}

/** May a request with this sign-in go to this site's /api/box? Only with the hosted account. */
export function maySendSignInToThisSite(savedAddress: string | null | undefined): boolean {
  return sharedAskWay(savedAddress).kind === "hosted";
}
