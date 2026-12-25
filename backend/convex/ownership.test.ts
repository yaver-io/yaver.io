import assert from "node:assert/strict";
import test from "node:test";
import {
  DEVICE_NOT_FOUND, inheritedScope, mayApproveDeviceCode, mayCompleteOwnMachine, mayJoinByEmail, mayMintRepoToken,
  oidcSignInTarget, ownedActiveDevice, ownedByOwnerField, ownedRow, providerProvesEmail, relayPasswordVerdict,
  afterWrongGuess, approveCodeVerdict, CODE_GUESS_LIMIT, CODE_GUESS_WINDOW_MS, codeIsVisible, guessBlocked, isYaverManagedMachine,
  MAX_HINTED_CODES_PER_USER, mayHintOwner, MAX_MESH_NODES_PER_USER, mayAddMeshNode, mayRemintDevice, mayReviveRemovedDevice, mayRevokeProvisioned, relayCallerGate,
  serverSecretGate, withoutSecrets,
} from "./ownership.ts";

const A = "user-a";
const B = "user-b";
const boxOfA = { userId: A, deviceId: "box-a" };

test("a row is returned only to its owner; foreign and missing are the same null", () => {
  assert.equal(ownedRow(boxOfA, A), boxOfA);
  assert.equal(ownedRow(boxOfA, B), null);
  assert.equal(ownedRow(null, B), null);
  assert.equal(ownedRow(undefined, B), null);
  assert.equal(ownedRow(boxOfA, null), null);
  assert.equal(ownedRow({ userId: "" }, ""), null, "two empty ids are not a match");
  assert.equal(ownedRow({ userId: undefined }, undefined), null);
  assert.equal(ownedByOwnerField({ ownerUserId: A }, A)?.ownerUserId, A);
  assert.equal(ownedByOwnerField({ ownerUserId: A }, B), null);
  assert.equal(DEVICE_NOT_FOUND, "Device not found");
});

test("a removed device is nobody's device", () => {
  assert.equal(ownedActiveDevice(boxOfA, A), boxOfA);
  assert.equal(ownedActiveDevice({ ...boxOfA, removed: true }, A), null);
  assert.equal(ownedActiveDevice({ ...boxOfA, removed: false }, A)?.deviceId, "box-a");
  assert.equal(ownedActiveDevice(boxOfA, B), null);
});

const ask = (over: Partial<Parameters<typeof relayPasswordVerdict>[0]>) =>
  relayPasswordVerdict({ action: "proxy", passwordOwnerId: B, sessionUserId: null, deviceId: "box-a", device: boxOfA, meshNode: null, ...over });

test("relay: user B's password never opens user A's box, and a guessed id says nothing", () => {
  const foreign = ask({});
  const unknown = ask({ device: null, deviceId: "no-such-box" });
  const removed = ask({ passwordOwnerId: A, device: { ...boxOfA, removed: true } });
  assert.deepEqual(foreign, { ok: false, reason: "device_mismatch" });
  assert.deepEqual(unknown, foreign, "unknown id and somebody else's box give the same answer");
  assert.deepEqual(removed, foreign, "a removed box gives the same answer too");
  assert.deepEqual(ask({ deviceId: "" }), foreign);
  assert.deepEqual(ask({ passwordOwnerId: A }), { ok: true });
  assert.deepEqual(ask({ passwordOwnerId: null }), { ok: false, reason: "bad_password" });
});

test("relay: a box registers only with its owner's password and session", () => {
  const reg = (over: Partial<Parameters<typeof relayPasswordVerdict>[0]>) => ask({ action: "register", passwordOwnerId: A, sessionUserId: A, ...over });
  assert.deepEqual(reg({}), { ok: true });
  assert.deepEqual(reg({ sessionUserId: null }), { ok: false, reason: "dead_token" });
  assert.deepEqual(reg({ sessionUserId: B }), { ok: false, reason: "dead_token" }, "password of A with a session of B");
  assert.deepEqual(reg({ passwordOwnerId: B, sessionUserId: B }), { ok: false, reason: "device_mismatch" }, "B registering A's box id");
  assert.deepEqual(reg({ device: { ...boxOfA, removed: true } }), { ok: false, reason: "device_mismatch" }, "a removed box cannot put its tunnel back");
  assert.deepEqual(reg({ device: null, meshNode: { userId: B } }), { ok: false, reason: "device_mismatch" }, "A registering B's phone id");
  assert.deepEqual(reg({ device: null, meshNode: { userId: A } }), { ok: true });
  assert.deepEqual(reg({ device: null, meshNode: null }), { ok: true }, "a first registration, before the device row exists");
});

test("relay: other actions need the password only", () => {
  assert.deepEqual(ask({ action: "" }), { ok: true });
  assert.deepEqual(ask({ action: "", passwordOwnerId: null }), { ok: false, reason: "bad_password" });
});

test("only a full sign-in may approve a new device, and a narrow token stays narrow", () => {
  assert.equal(mayApproveDeviceCode("full"), true);
  assert.equal(mayApproveDeviceCode(undefined), true, "old rows have no scope and are full");
  for (const narrow of ["machine", "tv", "watch", "vision", "spatial", "anything-else"]) assert.equal(mayApproveDeviceCode(narrow), false);
  assert.equal(inheritedScope("full"), undefined);
  assert.equal(inheritedScope(undefined), undefined);
  for (const narrow of ["machine", "tv", "watch", "vision", "spatial"]) assert.equal(inheritedScope(narrow), narrow);
});

test("only providers that check the address count as proving it", () => {
  assert.equal(providerProvesEmail("google"), true);
  assert.equal(providerProvesEmail("apple"), true);
  for (const p of ["microsoft", "github", "gitlab", "oidc", "email", "passkey", "", undefined, "constructor", "toString"]) {
    assert.equal(providerProvesEmail(p as string), false, String(p));
  }
});

test("a new sign-in joins an existing account only when both sides are proven", () => {
  const proven = [{ provider: "email", emailVerified: true }];
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "a@example.com", candidates: proven }), true);
  assert.equal(mayJoinByEmail({ newProvider: "apple", email: "a@example.com", candidates: [{ provider: "google" }] }), true, "an older Google account without the flag");
  assert.equal(mayJoinByEmail({ newProvider: "microsoft", email: "a@example.com", candidates: proven }), false, "the address a Microsoft tenant reports is not checked");
  assert.equal(mayJoinByEmail({ newProvider: "github", email: "a@example.com", candidates: proven }), false);
  assert.equal(mayJoinByEmail({ newProvider: "oidc", email: "a@example.com", candidates: proven }), false);
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "a@example.com", candidates: [{ provider: "email", emailVerified: false }] }), false, "somebody signed up with this address and never proved it");
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "a@example.com", candidates: [{ provider: "microsoft" }] }), false);
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "a@example.com", candidates: [...proven, ...proven] }), false, "two accounts with one address: never guess");
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "a@example.com", candidates: [] }), false);
  assert.equal(mayJoinByEmail({ newProvider: "google", email: "", candidates: proven }), false);
});

test("a company sign-in server cannot take over an account by reporting its address", () => {
  assert.equal(oidcSignInTarget({ sameIdentityExists: true, emailHasAccount: true }), "existing");
  assert.equal(oidcSignInTarget({ sameIdentityExists: true, emailHasAccount: false }), "existing");
  assert.equal(oidcSignInTarget({ sameIdentityExists: false, emailHasAccount: true }), "refuse");
  assert.equal(oidcSignInTarget({ sameIdentityExists: false, emailHasAccount: false }), "create");
});

test("a repository token is not given to a user who merely names the repository", () => {
  assert.equal(mayMintRepoToken({ isOwner: true, emailVerified: true, scope: "full" }), true);
  assert.equal(mayMintRepoToken({ isOwner: false, emailVerified: true, scope: "full" }), false);
  assert.equal(mayMintRepoToken({ isOwner: true, emailVerified: false, scope: "full" }), false, "an unproven address on the owner list is not the owner");
  assert.equal(mayMintRepoToken({ isOwner: true, emailVerified: true, scope: "machine" }), false);
});

test("a provider server id is written only on the caller's own, self-brought, empty machine row", () => {
  const mine = { userId: A, origin: "self-hosted", hetznerServerId: "" };
  assert.equal(mayCompleteOwnMachine(mine, A), true);
  assert.equal(mayCompleteOwnMachine(mine, B), false);
  assert.equal(mayCompleteOwnMachine(null, A), false);
  assert.equal(mayCompleteOwnMachine({ ...mine, origin: "managed" }, A), false, "a managed row is deleted with Yaver's own provider key");
  assert.equal(mayCompleteOwnMachine({ ...mine, origin: undefined }, A), false);
  assert.equal(mayCompleteOwnMachine({ ...mine, hetznerServerId: "12345" }, A), false, "never re-point a row that already names a server");
});

// ── Round two ────────────────────────────────────────────────────────
const T = 1_800_000_000_000;

test("server-to-server routes are closed when the secret is missing", () => {
  assert.equal(serverSecretGate({ secretSet: true, headerMatches: true, escape: undefined }), "allow");
  assert.equal(serverSecretGate({ secretSet: true, headerMatches: false, escape: undefined }), "forbidden");
  assert.equal(serverSecretGate({ secretSet: true, headerMatches: false, escape: "1" }), "forbidden", "the escape never weakens a set secret");
  assert.equal(serverSecretGate({ secretSet: false, headerMatches: false, escape: undefined }), "unconfigured", "a missing setting must not open sign-in as any user");
  assert.equal(serverSecretGate({ secretSet: false, headerMatches: true, escape: "" }), "unconfigured");
  assert.equal(serverSecretGate({ secretSet: false, headerMatches: false, escape: "true" }), "unconfigured", "only the exact value 1 opens it");
  assert.equal(serverSecretGate({ secretSet: false, headerMatches: false, escape: "1" }), "allow_unsafe");
});

test("only a relay that proves itself is told who owns a device", () => {
  assert.equal(relayCallerGate({ secretSet: true, headerMatches: true, escape: undefined }), "proven");
  assert.equal(relayCallerGate({ secretSet: true, headerMatches: false, escape: undefined }), "refuse");
  assert.equal(relayCallerGate({ secretSet: false, headerMatches: false, escape: undefined }), "refuse", "no secret stored: nobody is proven");
  assert.equal(relayCallerGate({ secretSet: false, headerMatches: true, escape: undefined }), "refuse", "an empty secret matches nothing");
  assert.equal(relayCallerGate({ secretSet: true, headerMatches: false, escape: "1" }), "unsafe");
  assert.equal(relayCallerGate({ secretSet: false, headerMatches: false, escape: "yes" }), "refuse");
});

test("a short sign-in code works once; unknown, expired and used look the same", () => {
  const waiting = { status: "pending", expiresAt: T + 1000 };
  assert.equal(approveCodeVerdict(waiting, A, T), "approve");
  assert.equal(approveCodeVerdict(null, A, T), "none");
  assert.equal(approveCodeVerdict({ ...waiting, expiresAt: T - 1 }, A, T), "none", "expired is the same as unknown");
  assert.equal(approveCodeVerdict({ status: "authorized", expiresAt: T + 1000, approvedUserId: B }, A, T), "none", "used by somebody else is the same as unknown");
  assert.equal(approveCodeVerdict({ status: "expired", expiresAt: T + 1000 }, A, T), "none");
  assert.equal(approveCodeVerdict({ status: "authorized", expiresAt: T + 1000, approvedUserId: A }, A, T), "already_mine", "the owner's double tap is not a guess");
  assert.equal(approveCodeVerdict({ status: "authorized", expiresAt: T - 1, approvedUserId: A }, A, T), "none");
  assert.equal(codeIsVisible(waiting, T), true);
  assert.equal(codeIsVisible(null, T), false);
  assert.equal(codeIsVisible({ ...waiting, expiresAt: T - 1 }, T), false);
  assert.equal(codeIsVisible({ status: "expired", expiresAt: T + 1000 }, T), false);
});

test("wrong guesses are limited per caller and the pause ends by itself", () => {
  let row = null as { windowStart: number; count: number } | null;
  for (let i = 0; i < CODE_GUESS_LIMIT; i++) {
    assert.equal(guessBlocked(row, T + i, CODE_GUESS_LIMIT), false, `guess ${i + 1} is still allowed`);
    row = afterWrongGuess(row, T + i);
  }
  assert.equal(row!.count, CODE_GUESS_LIMIT);
  assert.equal(guessBlocked(row, T + 10, CODE_GUESS_LIMIT), true, "the sixth is refused before the code is looked up");
  assert.equal(guessBlocked(row, T + CODE_GUESS_WINDOW_MS - 1, CODE_GUESS_LIMIT), true);
  assert.equal(guessBlocked(row, T + CODE_GUESS_WINDOW_MS, CODE_GUESS_LIMIT), false, "the honest owner is not locked out for ever");
  assert.deepEqual(afterWrongGuess(row, T + CODE_GUESS_WINDOW_MS), { windowStart: T + CODE_GUESS_WINDOW_MS, count: 1 });
  assert.equal(guessBlocked(null, T, CODE_GUESS_LIMIT), false);
});

test("a pre-made device is changed only by its maker, or by its owner once claimed", () => {
  const minted = { status: "minted", mintedByUserId: A };
  assert.equal(mayRemintDevice(minted, A), true);
  assert.equal(mayRemintDevice(minted, B), false, "any signed-in user could overwrite it before");
  assert.equal(mayRemintDevice({ status: "minted" }, A), false, "a row with no recorded maker has no one");
  assert.equal(mayRemintDevice({ status: "claimed", mintedByUserId: A }, A), false);
  assert.equal(mayRemintDevice(null, A), false);
  assert.equal(mayRevokeProvisioned(minted, A), true);
  assert.equal(mayRevokeProvisioned(minted, B), false, "any signed-in user could revoke it before");
  assert.equal(mayRevokeProvisioned({ mintedByUserId: A, ownerUserId: B }, B), true);
  assert.equal(mayRevokeProvisioned({ mintedByUserId: A, ownerUserId: B }, A), false, "after the sale the maker has no say");
  assert.equal(mayRevokeProvisioned({}, A), false);
  assert.equal(mayRevokeProvisioned(null, A), false);
});

test("a removed box comes back only through a sign-in made after the removal", () => {
  const gone = { removed: true, removedAt: T };
  assert.equal(mayReviveRemovedDevice(gone, T - 1), false, "a token that survived the removal cannot put the box back");
  assert.equal(mayReviveRemovedDevice(gone, T), false);
  assert.equal(mayReviveRemovedDevice(gone, undefined), false);
  assert.equal(mayReviveRemovedDevice(gone, T + 1), true, "the owner signed in again on the box");
  assert.equal(mayReviveRemovedDevice({ removed: false, removedAt: T }, T - 1), true, "a device that is not removed is not held back");
  assert.equal(mayReviveRemovedDevice({}, T - 1), true);
});

test("pause never deletes a server of a machine the user brought", () => {
  assert.equal(isYaverManagedMachine({ origin: "managed" }), true);
  assert.equal(isYaverManagedMachine({}), true, "old rows have no origin and are Yaver's");
  assert.equal(isYaverManagedMachine({ origin: "self-hosted" }), false);
  assert.equal(isYaverManagedMachine(null), false);
});

test("an export carries nothing that signs in or opens a box", () => {
  const out = withoutSecrets({ email: "a@example.com", passwordHash: "h", totpSecret: "s", totpRecoveryCodes: "c", relayPassword: "p", relayUrl: "https://r.example" })!;
  assert.deepEqual(out, { email: "a@example.com", relayUrl: "https://r.example" });
  assert.equal(withoutSecrets(null), null);
});

test("only a few waiting sign-ins may name one user", () => {
  assert.equal(mayHintOwner(MAX_HINTED_CODES_PER_USER - 1), true);
  assert.equal(mayHintOwner(MAX_HINTED_CODES_PER_USER), false);
});

test("one account cannot fill the mesh", () => {
  assert.equal(mayAddMeshNode(MAX_MESH_NODES_PER_USER - 1), true);
  assert.equal(mayAddMeshNode(MAX_MESH_NODES_PER_USER), false);
});
