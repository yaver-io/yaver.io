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
