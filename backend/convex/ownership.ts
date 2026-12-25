// Who may touch which row. Pure, so every rule is tested without a backend
// (ownership.test.ts). One user must never read or change another user's row.
//
// Two laws for every caller of these helpers:
//   1. The caller comes from the session, never from a request argument.
//   2. "Not yours" and "does not exist" give the same answer, so guessing an
//      id tells a stranger nothing.
//
// No imports on purpose: `node --experimental-strip-types --test` runs this
// file as it is.

type Id = string | { toString(): string };
const same = (a: Id | null | undefined, b: Id | null | undefined) =>
  a != null && b != null && String(a) !== "" && String(a) === String(b);

/** The one text for "this device is not there for you". */
export const DEVICE_NOT_FOUND = "Device not found";

/** The row if it belongs to the caller, else null. A missing row, a foreign
 *  row and a missing caller are the same null. */
export function ownedRow<T extends { userId?: Id | null }>(row: T | null | undefined, callerId: Id | null | undefined): T | null {
  return row && same(row.userId, callerId) ? row : null;
}

/** Same, for tables that name the owner `ownerUserId`. */
export function ownedByOwnerField<T extends { ownerUserId?: Id | null }>(row: T | null | undefined, callerId: Id | null | undefined): T | null {
  return row && same(row.ownerUserId, callerId) ? row : null;
}

/** A device that was removed from the account is a tombstone, not a device. */
export function isRemoved(row: object | null | undefined): boolean {
  return !!row && (row as { removed?: boolean }).removed === true;
}

/** The caller's own device that is still in the account, else null. */
export function ownedActiveDevice<T extends { userId?: Id | null }>(row: T | null | undefined, callerId: Id | null | undefined): T | null {
  const mine = ownedRow(row, callerId);
  return mine && !isRemoved(mine) ? mine : null;
}

// ── Relay ────────────────────────────────────────────────────────────

export type RelayVerdict =
  | { ok: true }
  | { ok: false; reason: "bad_password" | "dead_token" | "device_mismatch" };

export interface RelayAsk {
  action: string;
  /** Owner of the relay password that was presented. Null: no such password. */
  passwordOwnerId: Id | null;
  /** User of the session token sent with a registration. Null: none or dead. */
  sessionUserId: Id | null;
  deviceId: string;
  /** The devices row with that id, whoever owns it. */
  device: { userId?: Id | null; removed?: boolean } | null;
  /** A phone's mesh row with that id (phones have no devices row). */
  meshNode: { userId?: Id | null } | null;
}

/**
 * May the relay carry this? Called for every tunnel registration and every
 * request to /d/{deviceId}/ that uses the account's relay password.
 *
 *   register: password and session belong to one user; a known device id must
 *             be that user's and must not be removed.
 *   proxy:    the device must exist, be the password owner's, and not be
 *             removed. Unknown, foreign and removed all read "device_mismatch".
 *   other:    the password alone (account-level relay pages: own usage, ICE).
 */
export function relayPasswordVerdict(ask: RelayAsk): RelayVerdict {
  if (ask.passwordOwnerId == null) return { ok: false, reason: "bad_password" };
  const action = (ask.action || "").trim().toLowerCase();
  const deviceId = (ask.deviceId || "").trim();

  if (action === "register") {
    if (!same(ask.sessionUserId, ask.passwordOwnerId)) return { ok: false, reason: "dead_token" };
    if (!deviceId) return { ok: true };
    if (ask.device) {
      return ownedActiveDevice(ask.device, ask.passwordOwnerId) ? { ok: true } : { ok: false, reason: "device_mismatch" };
    }
    if (ask.meshNode && !ownedRow(ask.meshNode, ask.passwordOwnerId)) return { ok: false, reason: "device_mismatch" };
    return { ok: true };
  }

  if (action === "proxy") {
    return deviceId && ownedActiveDevice(ask.device, ask.passwordOwnerId) ? { ok: true } : { ok: false, reason: "device_mismatch" };
  }

  return { ok: true };
}

// ── Sign-in on a new device with a short code ────────────────────────

/**
 * Approving a code signs the waiting device in AS the approver, with a full
 * sign-in. Only a full sign-in may do that: otherwise a box, TV or watch
 * token could approve a code it made itself and come out with more than it
 * was given.
 */
export function mayApproveDeviceCode(scope: string | null | undefined): boolean {
  return !scope || scope === "full";
}

// ── Whose e-mail address is proven ───────────────────────────────────

/**
 * Does a sign-in through this provider prove the e-mail address it reports?
 *
 * Only where the sign-in code REFUSES an unproven address before it reaches
 * the backend (web/lib/oauth.ts: Google and Apple check the provider's
 * verified flag). Microsoft, GitHub, GitLab and a custom OIDC server report
 * an address the account holder or the server's admin can set freely; nothing
 * checks it. Treating those as proven let a stranger sign in with somebody
 * else's address and be joined to that person's account, or accept a box
 * invitation sent to that address. They still sign in; their address counts
 * as proven only after the confirmation link.
 */
const PROVES_EMAIL: Record<string, boolean> = {
  google: true,
  apple: true,
  microsoft: false,
  github: false,
  gitlab: false,
  oidc: false,
  email: false,
  passkey: false,
};

export function providerProvesEmail(provider: string | null | undefined): boolean {
  return PROVES_EMAIL[String(provider ?? "")] === true;
}

/**
 * May a new sign-in (provider + address) be joined to an existing account
 * that has the same address? Only when both sides are proven, and exactly one
 * account has that address.
 */
export function mayJoinByEmail(args: {
  newProvider: string;
  email: string;
  candidates: { provider?: string; emailVerified?: boolean }[];
}): boolean {
  if (!providerProvesEmail(args.newProvider)) return false;
  const email = (args.email || "").trim().toLowerCase();
  if (!email || !email.includes("@")) return false;
  if (args.candidates.length !== 1) return false;
  // The account's own address is proven when it clicked the confirmation link
  // (or a proving provider set the flag), or when it was made by a provider
  // that proves addresses (accounts older than the flag).
  const c = args.candidates[0];
  return c.emailVerified === true || providerProvesEmail(c.provider);
}

// ── Sign-in through a company's own OIDC server ──────────────────────

/**
 * Which account does an OIDC sign-in open? Only the one already tied to this
 * exact (issuer, subject). An address the server reports never opens or takes
 * over an account that was made another way: whoever runs the server can
 * report any address.
 */
export function oidcSignInTarget(args: { sameIdentityExists: boolean; emailHasAccount: boolean }): "existing" | "create" | "refuse" {
  if (args.sameIdentityExists) return "existing";
  return args.emailHasAccount ? "refuse" : "create";
}

// ── A new token never gets more than the token that asked for it ─────

const NARROW_SCOPES = ["machine", "tv", "watch", "vision", "spatial"] as const;
export type NarrowScope = (typeof NARROW_SCOPES)[number];

/** The scope to store on a session minted FOR a caller: a narrow caller stays
 *  narrow; a full caller (or an old row with no scope) stays full (undefined). */
export function inheritedScope(callerScope: string | null | undefined): NarrowScope | undefined {
  return (NARROW_SCOPES as readonly string[]).includes(String(callerScope ?? "")) ? (callerScope as NarrowScope) : undefined;
}

// ── Old product: tokens for a code repository ────────────────────────

/**
 * May this caller get a write token for a GitHub repository through the Yaver
 * GitHub App? The backend holds no record that ties a user to a repository,
 * so the repository name in the request proves nothing: any user could name
 * another customer's repository. Until such a record exists only the platform
 * owner's own proven account may use it.
 */
export function mayMintRepoToken(caller: { isOwner: boolean; emailVerified: boolean; scope?: string | null }): boolean {
  return caller.isOwner === true && caller.emailVerified === true && mayApproveDeviceCode(caller.scope);
}

/**
 * May the caller write a provider server id onto this machine row? Only on
 * their own row, only one they brought themselves, and only once. A row that
 * Yaver manages is deleted with Yaver's own provider key, so a client-chosen
 * id there would point that key at somebody else's server.
 */
export function mayCompleteOwnMachine(
  machine: { userId?: Id | null; origin?: string | null; hetznerServerId?: string | null } | null | undefined,
  callerId: Id | null | undefined,
): boolean {
  const mine = ownedRow(machine, callerId);
  return !!mine && mine.origin === "self-hosted" && !String(mine.hetznerServerId ?? "").trim();
}

// ── Server-to-server routes (our own web server calls the backend) ───

/** The one switch that lets these routes run with no secret, for a transition.
 *  Set it to "1" on the backend; every call is then logged as unsafe. */
export const UNSET_SECRET_ESCAPE_ENV = "YAVER_ALLOW_UNSET_INTERNAL_SECRET";

/**
 * May a call to a server-to-server route go on? These routes create a
 * session for any user, so a missing secret must close them, not open them.
 *
 *   secret set:            only a matching header.
 *   secret missing:        "unconfigured" (answer 503 and name the setting),
 *                          unless the owner set the escape: "allow_unsafe".
 */
export function serverSecretGate(a: { secretSet: boolean; headerMatches: boolean; escape: string | null | undefined }):
  "allow" | "forbidden" | "unconfigured" | "allow_unsafe" {
  if (a.secretSet) return a.headerMatches ? "allow" : "forbidden";
  return String(a.escape ?? "").trim() === "1" ? "allow_unsafe" : "unconfigured";
}

// ── The relay asks the backend (/relay/validate, /relay/resolve-sig) ──

/** The switch that keeps an old relay working, which sends no proof. */
export const UNPROVEN_RELAY_ESCAPE_ENV = "YAVER_ALLOW_UNPROVEN_RELAY";

/**
 * Who is asking? Both routes return the owner's user id and tell a valid
 * credential from a wrong one, so only our relay may ask. It proves itself
 * with the relay secret in the X-Relay-Secret header.
 *
 *   "proven":  the header matches the stored relay secret.
 *   "unsafe":  no proof, but the owner set the escape: old answers, logged.
 *   "refuse":  everything else. One answer, whatever was asked.
 */
export function relayCallerGate(a: { secretSet: boolean; headerMatches: boolean; escape: string | null | undefined }): "proven" | "unsafe" | "refuse" {
  if (a.secretSet && a.headerMatches) return "proven";
  return String(a.escape ?? "").trim() === "1" ? "unsafe" : "refuse";
}

// ── Guessing a short sign-in code ────────────────────────────────────

/** Wrong codes one caller may send before a pause. */
export const CODE_GUESS_LIMIT = 5;
/** Wrong codes one network address may send (several people can share one). */
export const CODE_GUESS_LIMIT_PER_ADDRESS = 20;
/** Wrong codes from everybody together; past this, looking a code up without
 *  a sign-in is paused for all. Approving with a sign-in still works. */
export const CODE_GUESS_LIMIT_GLOBAL = 300;
export const CODE_GUESS_WINDOW_MS = 15 * 60 * 1000;
/** Waiting sign-ins that may name one user as their owner at a time. */
export const MAX_HINTED_CODES_PER_USER = 3;
/** May one more waiting sign-in name this user? The name comes from an
 *  unsigned request and puts an approval request on that user's phone. */
export function mayHintOwner(waitingForThatUser: number): boolean {
  return waitingForThatUser < MAX_HINTED_CODES_PER_USER;
}

export interface GuessCount { windowStart: number; count: number }

/** Has this caller used up their wrong guesses? Checked BEFORE the code is
 *  looked up, so a blocked caller learns nothing, not even from a right guess. */
export function guessBlocked(row: GuessCount | null | undefined, now: number, limit: number, windowMs: number = CODE_GUESS_WINDOW_MS): boolean {
  return !!row && now - row.windowStart < windowMs && row.count >= limit;
}

/** The counter after one more wrong guess. */
export function afterWrongGuess(row: GuessCount | null | undefined, now: number, windowMs: number = CODE_GUESS_WINDOW_MS): GuessCount {
  return row && now - row.windowStart < windowMs ? { windowStart: row.windowStart, count: row.count + 1 } : { windowStart: now, count: 1 };
}

/**
 * What does approving this code do? A code works once and only while it
 * waits. An unknown code, an expired one and one somebody else already used
 * are the same "none": a stranger cannot tell a near miss from a miss.
 * The approver's own repeat of a code they just approved is "already_mine"
 * (answered ok, nothing changes), so a double tap is not counted as a guess.
 */
export function approveCodeVerdict(
  code: { status?: string; expiresAt: number; approvedUserId?: Id | null } | null | undefined,
  callerId: Id | null | undefined,
  now: number,
): "approve" | "already_mine" | "none" {
  if (!code || code.expiresAt < now) return "none";
  if (code.status === "pending") return "approve";
  return code.status === "authorized" && same(code.approvedUserId, callerId) ? "already_mine" : "none";
}

/** Is there a code to show details for? Unknown and expired are the same no. */
export function codeIsVisible(code: { expiresAt: number; status?: string } | null | undefined, now: number): boolean {
  return !!code && code.expiresAt >= now && code.status !== "expired";
}

// ── Pre-made devices (made at flash time, claimed later by a buyer) ──

/** May the caller write new keys onto this row? Only its maker, and only
 *  while nobody has claimed it. A row with no recorded maker has no one. */
export function mayRemintDevice(row: { status?: string; mintedByUserId?: Id | null } | null | undefined, callerId: Id | null | undefined): boolean {
  return !!row && row.status === "minted" && same(row.mintedByUserId, callerId);
}

/** May the caller revoke this row? The owner once it is claimed; before
 *  that, only its maker. */
export function mayRevokeProvisioned(
  row: { ownerUserId?: Id | null; mintedByUserId?: Id | null } | null | undefined,
  callerId: Id | null | undefined,
): boolean {
  if (!row) return false;
  return row.ownerUserId != null ? same(row.ownerUserId, callerId) : same(row.mintedByUserId, callerId);
}

// ── A removed box comes back only through a new sign-in ──────────────

/**
 * May this session put a removed device back into the account? Removal
 * deletes the sessions bound to the device id; a token that was not bound to
 * it survived and could register the box again a second later. Only a
 * sign-in made AFTER the removal counts as "the owner added it again".
 */
export function mayReviveRemovedDevice(device: { removed?: boolean; removedAt?: number | null }, sessionCreatedAt: number | null | undefined): boolean {
  if (device.removed !== true) return true;
  if (device.removedAt == null) return true; // old tombstone with no time: nothing to compare
  return sessionCreatedAt != null && sessionCreatedAt > device.removedAt;
}

// ── Machine rows ─────────────────────────────────────────────────────

/** The one text for "this machine is not there for you". */
export const MACHINE_NOT_FOUND = "Machine not found";

/** Is this a machine Yaver rents and may delete with its own provider key?
 *  A row the user brought never is, whatever server id it carries. */
export function isYaverManagedMachine(machine: { origin?: string | null } | null | undefined): boolean {
  return !!machine && (machine.origin ?? "managed") === "managed";
}

// ── Admin export ─────────────────────────────────────────────────────

const EXPORT_SECRET_FIELDS = [
  "passwordHash", "totpSecret", "totpRecoveryCodes", "totpLastUsedStep", "relayPassword", "platformRelayPassword",
  "tunnelToken", "apiKey", "apiKeys", "speechApiKey", "ttsApiKey", "machineTokenHash", "agentTokenHash",
] as const;

/** A row for an export, without anything that signs in or opens a box. */
export function withoutSecrets<T extends object>(row: T | null | undefined): Partial<T> | null {
  if (!row) return null;
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const key of Object.keys(out)) {
    if ((EXPORT_SECRET_FIELDS as readonly string[]).includes(key) || /secret|password|recoverycode|tokenhash|apikey/i.test(key)) delete out[key];
  }
  return out as Partial<T>;
}

// ── Mesh ─────────────────────────────────────────────────────────────

export const MAX_MESH_NODES_PER_USER = 64;
/** May this user add one more mesh node? */
export function mayAddMeshNode(ownNodeCount: number): boolean {
  return ownNodeCount < MAX_MESH_NODES_PER_USER;
}
