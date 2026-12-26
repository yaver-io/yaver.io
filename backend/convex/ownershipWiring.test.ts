// The rules in ownership.ts and boxPolicy.ts only help if the routes use
// them. This reads the sources and fails when a call site goes back to an
// ad-hoc check, or when a guard is taken out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

test("device functions give one answer for a missing and a foreign device", () => {
  const devices = src("devices.ts");
  assert.ok(!/if \(device\.userId !== session\.user\._id\) throw new Error\("Unauthorized"\);\n\s+(?!if \(device\.removed)/.test(
    devices.replace(/if \(!device\) throw new Error\("DEVICE_ID_STALE[^\n]*\n\s+if \(device\.userId !== session\.user\._id\) throw new Error\("Unauthorized"\);/, "")),
    "a device function tells 'not yours' apart from 'not found' again");
  assert.ok((devices.match(/!ownedRow\(device, session\.user\._id\)\) throw new Error\(DEVICE_NOT_FOUND\)/g) ?? []).length >= 12);
  assert.ok(!devices.includes("ownByCaller || devices[0]"), "owner-by-hardware must never fall back to a foreign row");
});

test("the relay password check goes through the one pure rule", () => {
  const settings = src("userSettings.ts");
  assert.ok(settings.includes("relayPasswordVerdict({"));
  assert.ok(!settings.includes("device.userId !== match.userId"), "an ad-hoc owner check came back");
});

test("box routes use the box rules", () => {
  const boxes = src("boxes.ts");
  for (const rule of ["ownsBox(", "guestMayOpen(", "ticketOpens(", "mayAcceptShare(", "mayEndShare("]) assert.ok(boxes.includes(rule), rule);
  assert.ok(!boxes.includes("box.userId !== me.id"), "an ad-hoc owner check came back");
  assert.ok(!/if \(!row\) return \{ ok: true as const \};/.test(boxes), "unshare must not tell a missing share from a foreign one");
});

test("sign-in routes keep their guards", () => {
  const http = src("http.ts");
  const approve = http.slice(http.indexOf('path: "/auth/device-code/authorize"'));
  assert.ok(approve.indexOf("mayApproveDeviceCode(user.scope)") > 0 && approve.indexOf("mayApproveDeviceCode(user.scope)") < approve.indexOf("authorizeDeviceCode"));
  const lan = http.slice(http.indexOf('path: "/auth/device-code/lan-approve"'), http.indexOf('path: "/auth/device-code/lan-confirm"'));
  assert.ok(lan.includes("mayApproveDeviceCode(user.scope)"));
  assert.ok(!lan.includes("body.email") && !lan.includes("body?.email"), "the address shown on the waiting screen must come from the session");
  const register = http.slice(http.indexOf('path: "/devices/register"'), http.indexOf('path: "/devices/owner-by-hardware"'));
  assert.ok(register.includes("inheritedScope(session.scope)"), "a device token must not get more than the token that registered it");
  const repo = http.slice(http.indexOf('path: "/tasks/relay-source-intents/github-app-token"'), http.indexOf('path: "/tasks/relay-source-intents/gitlab-token"'));
  assert.ok(repo.indexOf("mayMintRepoToken(caller)") > 0 && repo.indexOf("mayMintRepoToken(caller)") < repo.indexOf("requestGitHubInstallationTokenForRepo"));
  const byo = http.slice(http.indexOf('path: "/byo/provision-complete"'), http.indexOf('path: "/billing/yaver-cloud/provision"'));
  assert.ok(byo.indexOf("mayCompleteOwnMachine(machine, session.userDocId)") < byo.indexOf("setProvisioned") && byo.includes("mayCompleteOwnMachine("));
  assert.ok(!http.includes("api.auth.changePassword") && !http.includes("api.auth.setOwnPassword"));
});

test("password changes and OIDC adoption stay closed", () => {
  const auth = src("auth.ts");
  assert.ok(/export const changePassword = internalMutation\(/.test(auth));
  assert.ok(/export const setOwnPassword = internalMutation\(/.test(auth));
  assert.ok(auth.includes("mayJoinByEmail({"));
  const admin = src("admin.ts");
  assert.ok(admin.includes("oidcSignInTarget({"));
  assert.ok(!admin.includes('provider: "oidc",\n        providerId,\n        fullName: args.name || byEmail.fullName'), "OIDC must not adopt an account by address");
});

// ── Round two ────────────────────────────────────────────────────────
const fnBody = (file: string, name: string) => {
  const s = src(file);
  const from = s.indexOf(`export const ${name} = `);
  assert.ok(from >= 0, `${name} is gone from ${file}`);
  const next = s.indexOf("\nexport ", from + 10);
  return s.slice(from, next < 0 ? undefined : next);
};
const route = (path: string) => {
  const http = src("http.ts");
  const from = http.indexOf(`path: "${path}"`);
  assert.ok(from >= 0, `route ${path} is gone`);
  return http.slice(from, http.indexOf("\nhttp.route({", from));
};

test("server-to-server routes fail closed", () => {
  const http = src("http.ts");
  const gate = http.slice(http.indexOf("async function requireServerSecret("), http.indexOf("async function createSessionToken("));
  assert.ok(gate.includes("serverSecretGate({"));
  assert.ok(!/if \(!expected\) return null/.test(gate), "a missing secret lets every caller through again");
  assert.ok(gate.includes("503") && gate.includes("SERVER_SECRET_NOT_CONFIGURED"), "the refusal must name the missing setting");
  for (const p of ["/auth/upsert-user", "/auth/oauth-link/complete", "/auth/create-session", "/auth/totp/check-user", "/auth/totp/create-pending"]) {
    assert.ok(route(p).includes("requireServerSecret(request)"), `${p} lost its server secret check`);
  }
});

test("relay routes answer only a proven relay, before they read the request", () => {
  for (const p of ["/relay/validate", "/relay/resolve-sig"]) {
    const r = route(p);
    const at = r.indexOf(`relayCaller(ctx, request, "${p}")`);
    assert.ok(at > 0, `${p} answers anybody again`);
    assert.ok(at < r.indexOf("request.json()"), `${p} reads the request before it knows who asks`);
  }
  assert.ok(src("http.ts").includes("relayCallerGate({"));
});

test("short sign-in codes: guesses are counted and nothing is public", () => {
  const code = src("deviceCode.ts");
  assert.ok(!/export const \w+ = (mutation|query)\(/.test(code), "a device-code function is public again: it can be called with no limit");
  assert.ok(!src("http.ts").includes("api.deviceCode."));
  const approve = fnBody("deviceCode.ts", "authorizeDeviceCode");
  assert.ok(approve.indexOf("guessBlocked(userRow, now, CODE_GUESS_LIMIT)") > 0 && approve.indexOf("guessBlocked(") < approve.indexOf('query("deviceCodes")'), "the limit must be checked before the lookup");
  assert.ok(approve.includes("approveCodeVerdict(code, args.userId, now)") && approve.includes("countWrongGuess("));
  assert.ok(!approve.includes("throw new Error"), "a thrown refusal is rolled back, so the wrong guess would not be counted");
  const look = fnBody("deviceCode.ts", "lookUpDeviceCode");
  assert.ok(look.indexOf("guessBlocked(") > 0 && look.indexOf("guessBlocked(") < look.indexOf('query("deviceCodes")'));
  assert.ok(look.includes("codeIsVisible(code, now)") && look.includes("countWrongGuess("));
  const info = route("/auth/device-code/info");
  assert.ok(info.includes("internal.deviceCode.lookUpDeviceCode") && info.includes("clientIpFromRequest(request)"));
  const authorize = route("/auth/device-code/authorize");
  assert.ok(!authorize.includes("410") && !authorize.includes("409"), "expired and used must answer like unknown");
  assert.ok(fnBody("deviceCode.ts", "createDeviceCode").includes("if (mayHintOwner("), "a stranger can fill a chosen user's phone with approval requests again");
});

test("pre-made devices, tickets, removed boxes, machines, export and mesh use their rules", () => {
  const prov = src("provisioning.ts");
  assert.ok(prov.includes("mayRemintDevice(existing, session.user._id)") && prov.includes("mayRevokeProvisioned(row, session.user._id)"));
  assert.ok(prov.includes("mintedByUserId: session.user._id"), "a new row must record its maker");
  assert.ok(!prov.includes('if (existing.status !== "minted")'), "the ad-hoc re-mint check came back");
  const boxes = src("boxes.ts");
  assert.ok(boxes.includes("sessionId: me.sessionId"), "a new ticket must name the sign-in that asked for it");
  assert.ok(/ticketOpens\(\{[^}]*\bsession\b/.test(boxes), "the ticket check must be given the sign-in");
  assert.ok(src("boxPolicy.ts").includes("if (!ticketSessionLives(args.session, args.share, args.now)) return false;"));
  const register = fnBody("devices.ts", "registerDevice");
  assert.ok(register.indexOf("mayReviveRemovedDevice(existing, sessionRow?.createdAt)") > 0 && register.indexOf("mayReviveRemovedDevice(") < register.indexOf("removed: false"));
  assert.ok(route("/devices/register").includes('"device_removed"'), "the refusal must be named, not a server error");
  const http = src("http.ts");
  assert.ok(!http.includes('"Not your machine"') && !src("cloudMachines.ts").includes('"Not your machine"'), "a foreign machine is told apart from a missing one again");
  assert.ok((http.match(/if \(!machine \|\| !ownedRow\(machine, session\.userDocId\)\) return errorResponse\(MACHINE_NOT_FOUND, 404\);/g) ?? []).length >= 4);
  const pause = fnBody("cloudLifecycle.ts", "pauseMachine");
  assert.ok(pause.indexOf("isYaverManagedMachine(machine)") > 0 && pause.indexOf("isYaverManagedMachine(machine)") < pause.indexOf("HCLOUD_TOKEN"));
  const exp = fnBody("admin.ts", "exportUserBundleById");
  assert.ok(exp.includes("user: withoutSecrets(user)") && exp.includes("settings: withoutSecrets(settings)"));
  assert.ok(src("mesh.ts").includes("mayAddMeshNode(own.length)"));
});
