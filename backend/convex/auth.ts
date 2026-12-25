import { v } from "convex/values";
import { mutation, query, internalMutation, internalQuery, QueryCtx, MutationCtx } from "./_generated/server";
import { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { deleteInfraGrantArtifactsForUser } from "./access";
import { deleteBoxSharesForUser } from "./boxes";
import { isOwner } from "./ownerAllowlist";
import { mayJoinByEmail, providerProvesEmail } from "./ownership";
import {
  welcomeHtml,
  providerLinkedHtml,
  providerUnlinkedHtml,
  accountsMergedHtml,
  mergeStartedHtml,
  verifyEmailHtml,
} from "./email";
import { base32Decode, matchingTOTPStep } from "./totp";
import * as ed from "@noble/ed25519";
import {
  dogfoodActionAllowed,
  dogfoodControlActionMessage,
  dogfoodControlOnboardingSeenAt,
  dogfoodInstallationAuthorized,
  dogfoodTesterAssigned,
  dogfoodTesterBinding,
  normalizeDogfoodTesterEmail,
} from "./dogfoodEnrollmentPolicy";

ed.etc.sha512Async = async (...messages: Uint8Array[]) => {
  const joined = ed.etc.concatBytes(...messages);
  const copy = new Uint8Array(joined.length);
  copy.set(joined);
  return new Uint8Array(await crypto.subtle.digest("SHA-512", copy));
};

type OAuthProvider =
  | "google"
  | "microsoft"
  | "apple"
  | "github"
  | "gitlab"
  | "email"
  | "passkey"
  // "oidc" is org-configured SSO. PROVIDER_VERIFIES_EMAIL below treats
  // it as verified-by-construction (the IdP attested), same as the
  // hosted OAuth providers.
  | "oidc";

export type SessionScope = "full" | "machine" | "tv" | "watch" | "vision" | "spatial";

// ── Helpers ──────────────────────────────────────────────────────────

/** SHA-256 hex digest of a string. Works in Convex runtime (Web Crypto). */
export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Generate a random hex string of `bytes` length (default 32 = 256 bits). */
export function randomHex(bytes: number = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function ensureAuthIdentity(
  ctx: MutationCtx,
  userId: Id<"users">,
  provider: OAuthProvider,
  providerId: string,
  email?: string,
) {
  const existing = await ctx.db
    .query("authIdentities")
    .withIndex("by_provider", (q) => q.eq("provider", provider).eq("providerId", providerId))
    .unique();
  if (existing) {
    if (existing.userId !== userId) {
      throw new Error("IDENTITY_ALREADY_LINKED");
    }
    await ctx.db.patch(existing._id, {
      email: email || existing.email,
      lastUsedAt: Date.now(),
    });
    return existing._id;
  }
  return await ctx.db.insert("authIdentities", {
    userId,
    provider,
    providerId,
    email,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
  });
}

async function ensureUserSettings(ctx: MutationCtx, userId: Id<"users">) {
  const settings = await ctx.db
    .query("userSettings")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .first();
  if (!settings) {
    const defaultRelay = await getDefaultRelay(ctx);
    await ctx.db.insert("userSettings", {
      userId,
      forceRelay: false,
      moreOptionalTools: [],
      relayUrl: defaultRelay.relayUrl,
      relayPassword: randomHex(24),
    });
    return;
  }
  const patch: Record<string, unknown> = {};
  if (settings.moreOptionalTools === undefined) {
    patch.moreOptionalTools = [];
  }
  if (!settings.relayPassword) {
    const defaultRelay = await getDefaultRelay(ctx);
    if (defaultRelay.relayUrl) patch.relayUrl = defaultRelay.relayUrl;
    patch.relayPassword = randomHex(24);
  } else {
    const defaultRelay = await getDefaultRelay(ctx);
    if (defaultRelay.platformRelayPassword && settings.relayPassword === defaultRelay.platformRelayPassword) {
      if (defaultRelay.relayUrl) patch.relayUrl = defaultRelay.relayUrl;
      patch.relayPassword = randomHex(24);
    }
  }
  if (Object.keys(patch).length > 0) {
    await ctx.db.patch(settings._id, patch);
  }
}

async function findUserForOAuth(
  ctx: QueryCtx | MutationCtx,
  provider: OAuthProvider,
  providerId: string,
  _email: string,
) {
  // Resolution is strictly by linking, never by email. The email
  // fallback that used to live here auto-merged accounts whose
  // emails happened to match across providers — surprising semantics
  // when a user has different addresses per identity (Apple iCloud
  // vs Gmail vs work Microsoft) and a real risk if a verified email
  // collided across distinct humans. authIdentities is the source of
  // truth; users.by_provider is the legacy compatibility lookup for
  // accounts created before the authIdentities table existed.
  const identity = await ctx.db
    .query("authIdentities")
    .withIndex("by_provider", (q) => q.eq("provider", provider).eq("providerId", providerId))
    .unique();
  if (identity) {
    const linked = await ctx.db.get(identity.userId);
    if (linked) return linked;
  }

  const byProvider = await ctx.db
    .query("users")
    .withIndex("by_provider", (q) => q.eq("provider", provider).eq("providerId", providerId))
    .unique();
  return byProvider ?? null;
}

// ── Shared helpers for destructive auth flows ──────────────────────
// These live here so `unlinkAuthIdentity`, `createAccountMergeIntent`,
// and `completeAccountMerge` share one implementation for the common
// bits: TOTP re-verification, security event writing, notification
// email scheduling. Every destructive action goes through all three,
// so users can't be silently attacked via a stolen session.

/**
 * If the user has 2FA enabled, require a valid TOTP code or recovery
 * code on destructive auth actions. Throws with TOTP_REQUIRED when the
 * caller didn't supply a code, or INVALID_TOTP when the code is wrong.
 * Consumes the recovery code if one matched.
 */
async function requireFreshTotp(
  ctx: MutationCtx,
  user: {
    _id: Id<"users">;
    totpEnabled?: boolean;
    totpSecret?: string;
    totpRecoveryCodes?: string;
    totpLastUsedStep?: number;
  },
  providedCode: string | undefined,
) {
  if (!user.totpEnabled) return;
  const code = (providedCode ?? "").trim();
  if (!code) throw new Error("TOTP_REQUIRED");
  // SECURITY (audit 2026-07-13): fail CLOSED on a misconfigured 2FA account
  // (enabled but no seed). Failing open here silently bypassed the second factor
  // on exactly the destructive flows this guard protects (unlink, account merge).
  if (!user.totpSecret) throw new Error("TOTP_MISCONFIGURED");

  const secretBytes = base32Decode(user.totpSecret);
  const matchedStep = await matchingTOTPStep(secretBytes, code);
  if (
    matchedStep !== null &&
    (user.totpLastUsedStep === undefined || matchedStep > user.totpLastUsedStep)
  ) {
    await ctx.db.patch(user._id, { totpLastUsedStep: matchedStep });
    return;
  }

  if (user.totpRecoveryCodes) {
    const codeHash = await sha256Hex(code.toLowerCase());
    const hashes: string[] = JSON.parse(user.totpRecoveryCodes);
    const idx = hashes.indexOf(codeHash);
    if (idx !== -1) {
      hashes.splice(idx, 1);
      await ctx.db.patch(user._id, {
        totpRecoveryCodes: JSON.stringify(hashes),
      });
      return;
    }
  }
  throw new Error("INVALID_TOTP");
}

async function recordAuthSecurityEvent(
  ctx: MutationCtx,
  userId: Id<"users">,
  eventType:
    | "link_added"
    | "link_removed"
    | "merge_started"
    | "merge_completed"
    | "merge_cancelled"
    | "merge_received"
    | "password_set"
    | "password_replaced",
  detailObj: Record<string, unknown>,
) {
  await ctx.db.insert("securityEvents", {
    userId,
    eventType,
    details: JSON.stringify(detailObj),
    read: false,
    createdAt: Date.now(),
  });
}

function scheduleSecurityEmail(
  ctx: MutationCtx,
  to: string,
  subject: string,
  html: string,
) {
  if (!to) return;
  void ctx.scheduler.runAfter(0, internal.email.send, {
    from: "Yaver Security <kivanc@yaver.io>",
    to,
    subject,
    html,
    replyTo: "kivanc@yaver.io",
  });
}

async function mergeUserInto(
  ctx: MutationCtx,
  sourceUserId: Id<"users">,
  targetUserId: Id<"users">,
) {
  if (sourceUserId === targetUserId) return;

  const sourceUser = await ctx.db.get(sourceUserId);
  const targetUser = await ctx.db.get(targetUserId);
  if (!sourceUser || !targetUser) return;

  const sourceSettings = await ctx.db
    .query("userSettings")
    .withIndex("by_userId", (q) => q.eq("userId", sourceUserId))
    .first();
  const targetSettings = await ctx.db
    .query("userSettings")
    .withIndex("by_userId", (q) => q.eq("userId", targetUserId))
    .first();
  if (sourceSettings && !targetSettings) {
    await ctx.db.insert("userSettings", {
      userId: targetUserId,
      forceRelay: sourceSettings.forceRelay,
      runnerId: sourceSettings.runnerId,
      customRunnerCommand: sourceSettings.customRunnerCommand,
      relayUrl: sourceSettings.relayUrl,
      relayPassword: sourceSettings.relayPassword,
      tunnelUrl: sourceSettings.tunnelUrl,
      speechProvider: sourceSettings.speechProvider,
      ttsEnabled: sourceSettings.ttsEnabled,
      ttsProvider: sourceSettings.ttsProvider,
      keyStorage: sourceSettings.keyStorage,
      moreOptionalTools: sourceSettings.moreOptionalTools ?? [],
      publisherProfile: sourceSettings.publisherProfile,
    });
    await ctx.db.delete(sourceSettings._id);
  } else if (sourceSettings && targetSettings) {
    await ctx.db.patch(targetSettings._id, {
      forceRelay: targetSettings.forceRelay ?? sourceSettings.forceRelay,
      runnerId: targetSettings.runnerId ?? sourceSettings.runnerId,
      customRunnerCommand: targetSettings.customRunnerCommand ?? sourceSettings.customRunnerCommand,
      relayUrl: targetSettings.relayUrl ?? sourceSettings.relayUrl,
      relayPassword: targetSettings.relayPassword ?? sourceSettings.relayPassword,
      tunnelUrl: targetSettings.tunnelUrl ?? sourceSettings.tunnelUrl,
      speechProvider: targetSettings.speechProvider ?? sourceSettings.speechProvider,
      ttsEnabled: targetSettings.ttsEnabled ?? sourceSettings.ttsEnabled,
      ttsProvider: targetSettings.ttsProvider ?? sourceSettings.ttsProvider,
      keyStorage: targetSettings.keyStorage ?? sourceSettings.keyStorage,
      moreOptionalTools: targetSettings.moreOptionalTools ?? sourceSettings.moreOptionalTools ?? [],
      publisherProfile: targetSettings.publisherProfile ?? sourceSettings.publisherProfile,
    });
    await ctx.db.delete(sourceSettings._id);
  }

  const sessions = await ctx.db
    .query("sessions")
    .withIndex("by_userId", (q) => q.eq("userId", sourceUserId))
    .collect();
  for (const session of sessions) {
    await ctx.db.delete(session._id);
  }

  const devices = await ctx.db
    .query("devices")
    .withIndex("by_userId", (q) => q.eq("userId", sourceUserId))
    .collect();
  for (const device of devices) {
    const existingTargetDevice = await ctx.db
      .query("devices")
      .withIndex("by_deviceId", (q) => q.eq("deviceId", device.deviceId))
      .unique();
    if (existingTargetDevice && existingTargetDevice._id !== device._id && existingTargetDevice.userId === targetUserId) {
      await ctx.db.patch(existingTargetDevice._id, {
        name: device.name || existingTargetDevice.name,
        platform: device.platform,
        publicKey: device.publicKey || existingTargetDevice.publicKey,
        quicHost: undefined,
        quicPort: device.quicPort || existingTargetDevice.quicPort,
        isOnline: device.isOnline,
        runnerDown: device.runnerDown ?? existingTargetDevice.runnerDown,
        runners: device.runners ?? existingTargetDevice.runners,
        installedRunnerIds: device.installedRunnerIds ?? existingTargetDevice.installedRunnerIds,
        lastHeartbeat: Math.max(device.lastHeartbeat, existingTargetDevice.lastHeartbeat),
        hardwareId: device.hardwareId || existingTargetDevice.hardwareId,
      });
      await ctx.db.delete(device._id);
    } else {
      await ctx.db.patch(device._id, { userId: targetUserId });
    }
  }

  const identities = await ctx.db
    .query("authIdentities")
    .withIndex("by_userId", (q) => q.eq("userId", sourceUserId))
    .collect();
  for (const identity of identities) {
    const existing = await ctx.db
      .query("authIdentities")
      .withIndex("by_provider", (q) => q.eq("provider", identity.provider).eq("providerId", identity.providerId))
      .unique();
    if (existing && existing._id !== identity._id && existing.userId === targetUserId) {
      await ctx.db.delete(identity._id);
      continue;
    }
    await ctx.db.patch(identity._id, {
      userId: targetUserId,
      email: identity.email,
      lastUsedAt: Date.now(),
    });
  }

  const surveys = await ctx.db
    .query("developerSurveys")
    .withIndex("by_userId", (q) => q.eq("userId", sourceUserId))
    .collect();
  for (const survey of surveys) {
    await ctx.db.patch(survey._id, { userId: targetUserId });
  }

  // ---- Generic reassignments for every other user-keyed table -------
  //
  // Each entry names a table and the userId-like column. We iterate in
  // batches of source-owned rows and just patch the column to point at
  // target. For tables with multiple user columns (guest/host), we run
  // the helper once per column.
  //
  // This has to stay in sync with the schema: when a new user-keyed
  // table is added, add it here too or its rows will be orphaned on
  // every future merge. The unit tests in auth_linking_test.ts guard
  // against regressions by seeding a row in every listed table and
  // asserting ownership flips.

  const singleOwnerTables: Array<{
    table: any;
    index: string;
    field: string;
    sourceValue: Id<"users"> | string;
    targetValue: Id<"users"> | string;
  }> = [
    { table: "passkeys", index: "by_userId", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "subscriptions", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "managedRelays", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "cloudMachines", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "sdkTokens", index: "by_userId", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "securityEvents", index: "by_userId", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "userProjects", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "userServices", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "userDeployments", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "userActivity", index: "by_user", field: "userId", sourceValue: sourceUserId, targetValue: targetUserId },
    { table: "runnerUsage", index: "by_userId", field: "userId", sourceValue: sourceUser.userId, targetValue: targetUser.userId },
    { table: "dailyTaskCounts", index: "by_userId_date", field: "userId", sourceValue: sourceUser.userId, targetValue: targetUser.userId },
  ];
  for (const { table, index, field, sourceValue, targetValue } of singleOwnerTables) {
    const rows = await ctx.db
      .query(table as any)
      .withIndex(index as any, (q: any) => q.eq(field, sourceValue))
      .collect();
    for (const row of rows as any[]) {
      await ctx.db.patch(row._id, { [field]: targetValue } as any);
    }
  }

  // Teams: move ownership, then collapse team memberships so target
  // doesn't end up with two rows for the same team.
  const ownedTeams = await ctx.db
    .query("teams")
    .withIndex("by_owner", (q) => q.eq("ownerId", sourceUserId))
    .collect();
  for (const team of ownedTeams) {
    await ctx.db.patch(team._id, { ownerId: targetUserId });
  }
  const sourceMemberships = await ctx.db
    .query("teamMembers")
    .withIndex("by_user", (q) => q.eq("userId", sourceUserId))
    .collect();
  for (const member of sourceMemberships) {
    const existing = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_user", (q) => q.eq("teamId", member.teamId).eq("userId", targetUserId))
      .unique();
    if (existing) {
      // target already belongs — drop the source row; keep the stronger role
      const rankedRole = member.role === "admin" ? "admin" : existing.role;
      if (existing.role !== rankedRole) {
        await ctx.db.patch(existing._id, { role: rankedRole });
      }
      await ctx.db.delete(member._id);
    } else {
      await ctx.db.patch(member._id, { userId: targetUserId });
    }
  }
  // Reassign invitedBy references so audit history stays intact.
  const invitedByRows = await ctx.db
    .query("teamMembers")
    .collect();
  for (const row of invitedByRows) {
    if (row.invitedBy === sourceUserId) {
      await ctx.db.patch(row._id, { invitedBy: targetUserId });
    }
  }

  // Removed account-sharing tombstones still need reassignment during an
  // account merge so historical rows do not become orphaned.
  const legacyDelegationTables: Array<{ table: any; hostIndex: string; guestIndex: string }> = [
    { table: "guestInvitations", hostIndex: "by_hostUserId", guestIndex: "" },
    { table: "guestAccess", hostIndex: "by_hostUserId", guestIndex: "by_guestUserId" },
    { table: "guestUsage", hostIndex: "by_host_guest_date", guestIndex: "" },
    { table: "infraAccessGrants", hostIndex: "by_hostUserId", guestIndex: "by_guestUserId" },
    { table: "infraAccessGrantDevices", hostIndex: "by_hostUserId", guestIndex: "by_guestUserId" },
    { table: "infraAccessGrantMachines", hostIndex: "by_hostUserId", guestIndex: "by_guestUserId" },
    { table: "hostShareInvites", hostIndex: "by_hostUserId", guestIndex: "by_guestUserId" },
    { table: "hostShareSessions", hostIndex: "by_host_status", guestIndex: "by_guest_status" },
  ];
  for (const { table, hostIndex, guestIndex } of legacyDelegationTables) {
    if (hostIndex) {
      const rows = await ctx.db
        .query(table as any)
        .withIndex(hostIndex as any, (q: any) => q.eq("hostUserId", sourceUserId))
        .collect();
      for (const row of rows as any[]) {
        await ctx.db.patch(row._id, { hostUserId: targetUserId } as any);
      }
    }
    if (guestIndex) {
      const rows = await ctx.db
        .query(table as any)
        .withIndex(guestIndex as any, (q: any) => q.eq("guestUserId", sourceUserId))
        .collect();
      for (const row of rows as any[]) {
        await ctx.db.patch(row._id, { guestUserId: targetUserId } as any);
      }
    }
  }

  // Yaver Box sharing. A share with myself would be pointless, so it goes.
  for (const row of await ctx.db.query("boxShares").withIndex("by_owner", (q) => q.eq("ownerUserId", sourceUserId)).collect()) {
    await ctx.db.patch(row._id, { ownerUserId: targetUserId });
  }
  for (const row of await ctx.db.query("boxShares").withIndex("by_guest", (q) => q.eq("guestUserId", sourceUserId)).collect()) {
    if (row.ownerUserId === targetUserId || row.ownerUserId === sourceUserId) await ctx.db.delete(row._id);
    else await ctx.db.patch(row._id, { guestUserId: targetUserId });
  }

  // guestInvitations also stores guestUserId optionally.
  const invitedAsGuest = await ctx.db
    .query("guestInvitations")
    .collect();
  for (const row of invitedAsGuest) {
    if (row.guestUserId === sourceUserId) {
      await ctx.db.patch(row._id, { guestUserId: targetUserId });
    }
  }

  // Ephemeral tables — clear source-owned rows rather than reassign.
  // These are all short-lived state: an orphan password reset or pending
  // auth row buys nothing, and reassigning invite/merge intents would
  // be actively surprising (the user didn't consent to those on target).
  // deviceCodes has no userId column — they're looked up by opaque code
  // and expire on their own, so we leave them alone.
  const ephemeralTables: Array<{ table: any; index?: string }> = [
    { table: "passwordResets" },
    { table: "pendingAuth" },
    { table: "oauthLinkIntents", index: "by_userId" },
    { table: "passkeyChallenges" },
    { table: "emailVerifications", index: "by_userId" },
  ];
  for (const { table, index } of ephemeralTables) {
    const rows = index
      ? await ctx.db
          .query(table as any)
          .withIndex(index as any, (q: any) => q.eq("userId", sourceUserId))
          .collect()
      : await ctx.db
          .query(table as any)
          .collect();
    for (const row of rows as any[]) {
      if (row.userId === sourceUserId) {
        await ctx.db.delete(row._id);
      }
    }
  }

  // Source-owned merge intents are no longer meaningful.
  const srcMergeIntents = await ctx.db
    .query("accountMergeIntents")
    .withIndex("by_targetUserId", (q) => q.eq("targetUserId", sourceUserId))
    .collect();
  for (const intent of srcMergeIntents) {
    await ctx.db.delete(intent._id);
  }

  await ctx.db.patch(targetUserId, {
    email: targetUser.email || sourceUser.email,
    fullName: targetUser.fullName || sourceUser.fullName,
    avatarUrl: targetUser.avatarUrl || sourceUser.avatarUrl,
    surveyCompleted: targetUser.surveyCompleted ?? sourceUser.surveyCompleted,
  });

  await ctx.db.delete(sourceUserId);
}

/**
 * Fetch the first platform relay server and generate a unique per-user relay password.
 * Each user gets their own random password — the relay validates it via Convex backend.
 * Returns the platform free-relay URL. The platform/shared relay
 * password is deliberately not returned to user settings; public
 * clients receive per-user random relay credentials.
 */
async function getDefaultRelay(ctx: MutationCtx): Promise<{ relayUrl?: string; platformRelayPassword?: string }> {
  const config = await ctx.db
    .query("platformConfig")
    .withIndex("by_key", (q) => q.eq("key", "relay_servers"))
    .unique();
  if (!config?.value) return {};
  try {
    const relays = JSON.parse(config.value);
    if (!Array.isArray(relays) || relays.length === 0) return {};
    const first = relays[0];
    return {
      relayUrl: first.httpUrl || undefined,
      platformRelayPassword: first.password || undefined,
    };
  } catch {
    return {};
  }
}

/** Validate a session token hash and return the associated user, or null. */
export async function validateSessionInternal(
  ctx: QueryCtx,
  tokenHash: string
): Promise<{
  user: {
    _id: Id<"users">;
    userId: string;
    email: string;
    fullName: string;
    provider: "google" | "microsoft" | "apple" | "github" | "gitlab" | "email" | "passkey" | "oidc";
    providerId: string;
    passwordHash?: string;
    avatarUrl?: string;
    surveyCompleted?: boolean;
    totpSecret?: string;
    totpEnabled?: boolean;
    totpRecoveryCodes?: string;
    totpLastUsedStep?: number;
    emailVerified?: boolean;
    emailVerifiedAt?: number;
    createdAt: number;
    platformRole?: "admin";
  };
  sessionId: Id<"sessions">;
  /** Auth scope: "full" = a normal owner login; companion scopes are
   *  route-limited surface tokens. Undefined in the row means "full"
   *  (backward-compatible). */
  scope: SessionScope;
} | null> {
  let session = await ctx.db
    .query("sessions")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();

  // Rotation grace: the presented token may be the immediately-previous
  // one of a session that just rotated. Accept it until the grace
  // window lapses so a fire-and-forget rotation can't 401 a concurrent
  // / in-flight request before the new token propagates.
  if (!session) {
    const rotated = await ctx.db
      .query("sessions")
      .withIndex("by_prevTokenHash", (q) => q.eq("prevTokenHash", tokenHash))
      .unique();
    if (
      rotated &&
      rotated.prevTokenValidUntil !== undefined &&
      rotated.prevTokenValidUntil > Date.now()
    ) {
      session = rotated;
    }
  }

  if (!session) return null;
  if (session.expiresAt < Date.now()) return null;

  const user = await ctx.db.get(session.userId);
  if (!user) return null;

  return { user, sessionId: session._id, scope: session.scope ?? "full" };
}

/**
 * Resolve a live SDK credential, including the online Dogfood-installation
 * binding. Keep every backend consumer on this helper: reading sdkTokens
 * directly would make a revoked installation valid on whichever route forgot
 * to repeat the device-status check.
 */
export async function validateSdkTokenRowInternal(
  ctx: QueryCtx | MutationCtx,
  tokenHash: string,
) {
  const sdkToken = await ctx.db
    .query("sdkTokens")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  if (!sdkToken || sdkToken.expiresAt < Date.now() || sdkToken.delegatedGuestUserId) return null;

  if (sdkToken.dogfoodInstallationId) {
    const installation = await ctx.db
      .query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q
        .eq("appId", sdkToken.dogfoodAppId ?? "")
        .eq("installationId", sdkToken.dogfoodInstallationId!))
      .unique();
    if (!installation || installation.status !== "active") return null;
    if (installation.userId !== sdkToken.userId) return null;
    if (installation.sessionVersion !== sdkToken.dogfoodSessionVersion) return null;
  }

  if (sdkToken.replacedAt && Date.now() - sdkToken.replacedAt > 5 * 60 * 1000) return null;
  return sdkToken;
}

// ── Mutations ────────────────────────────────────────────────────────

// Verified-email auto-link gate. The set of providers we trust to
// have attested email ownership at sign-in. Email signup is
// excluded — it currently has no proof step. Passkey signup is
// excluded for the same reason (user types the email, no
// challenge). Both graduate to verified once they click the
// verify-email link, which flips users.emailVerified=true.
// The table lives in ownership.ts (providerProvesEmail) with its test. Only
// Google and Apple count: the sign-in code refuses an unproven address from
// them. Microsoft, GitHub, GitLab and custom OIDC report an address nobody
// checked, so they neither join an existing account by address nor make an
// address count as proven (box invitations go to proven addresses only).
const PROVIDER_VERIFIES_EMAIL: Record<OAuthProvider, boolean> = {
  google: providerProvesEmail("google"),
  microsoft: providerProvesEmail("microsoft"),
  apple: providerProvesEmail("apple"),
  github: providerProvesEmail("github"),
  gitlab: providerProvesEmail("gitlab"),
  email: providerProvesEmail("email"),
  passkey: providerProvesEmail("passkey"),
  oidc: providerProvesEmail("oidc"),
};

/**
 * Look for an existing user we can safely link this new OAuth identity
 * to, when the strict (provider, providerId) lookup misses. Returns the
 * existing user only when:
 *
 *   1. Email match is exact (lowercased, trimmed, non-empty).
 *   2. There is exactly ONE candidate row (no ambiguity).
 *   3. The candidate's email is verified — either via OAuth-by-construction
 *      (provider ∈ verified set) OR the user already clicked their
 *      verify-email link (users.emailVerified=true).
 *   4. The new incoming identity is itself an OAuth provider that
 *      attests email (otherwise we'd be linking an unverified passkey
 *      / email-signup to an existing OAuth account, the dangerous
 *      direction — covered separately by the verify-email-then-link
 *      flow).
 *
 * Returning a candidate here ≠ silent merge: the caller still records a
 * `link_added` security event and sends a notification email so the user
 * can see what happened.
 */
async function findExistingUserForAutoLink(
  ctx: QueryCtx | MutationCtx,
  newProvider: OAuthProvider,
  email: string,
): Promise<{ _id: Id<"users">; email: string } | null> {
  if (!PROVIDER_VERIFIES_EMAIL[newProvider]) return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) return null;

  const candidates = await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", normalized))
    .collect();
  if (candidates.length !== 1) return null;

  // One pure rule (ownership.ts): both sides proven, exactly one account.
  if (!mayJoinByEmail({ newProvider, email: normalized, candidates })) return null;
  return candidates[0];
}

/**
 * Upsert a user by provider + providerId.
 * Returns the user's _id.
 */
export const createOrUpdateUser = internalMutation({
  args: {
    email: v.string(),
    fullName: v.string(),
    provider: v.union(
      v.literal("google"),
      v.literal("microsoft"),
      v.literal("apple"),
      v.literal("github"),
      v.literal("gitlab"),
      v.literal("email"),
    ),
    providerId: v.string(),
    avatarUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Normalize email at the boundary so by_email lookups (used by the
    // auto-link path below + the new /auth/email-providers endpoint) are
    // case-insensitive. Most OAuth providers already return lowercase,
    // but Apple's RFC-2822 relay addresses + the Identity-token path can
    // surface mixed-case in rare cases.
    const email = args.email.trim().toLowerCase();
    const existing = await findUserForOAuth(ctx, args.provider, args.providerId, email);
    if (existing) {
      // Don't overwrite users.email on every sign-in. Each provider has
      // its own address (Apple relay vs Gmail vs work Microsoft), and
      // the per-identity email lives on authIdentities. Patching the
      // user-row email each time made the displayed account email
      // flip between providers depending on which surface signed in
      // most recently — confusing and made Apple Hide-My-Email relays
      // briefly mask the real Gmail. Only seed it the first time a
      // resolved user has no email yet, and let unlinkAuthIdentity
      // re-promote when the primary provider is removed.
      const patch: Record<string, string | undefined | boolean | number> = {
        avatarUrl: args.avatarUrl,
      };
      if (!existing.email && email) {
        patch.email = email;
      }
      if (args.fullName && (!existing.fullName || existing.fullName === existing.email)) {
        patch.fullName = args.fullName;
      }
      // OAuth identities are verified-by-IdP. Promote the user's
      // emailVerified to true the first time they sign in via OAuth
      // even if they originally signed up via email/passkey.
      if (existing.emailVerified !== true && PROVIDER_VERIFIES_EMAIL[args.provider]) {
        patch.emailVerified = true;
        patch.emailVerifiedAt = Date.now();
      }
      await ctx.db.patch(existing._id, patch);
      await ensureUserSettings(ctx, existing._id);
      await ensureAuthIdentity(ctx, existing._id, args.provider, args.providerId, email);
      return existing._id;
    }

    // Auto-link fallback: the strict (provider, providerId) lookup
    // missed, so this is the first time the IdP has seen this
    // user-on-Yaver pair. Before creating a brand-new users row,
    // check whether an existing account already owns this email with
    // a verified status — if so, link the new identity to it rather
    // than create a parallel account. See findExistingUserForAutoLink
    // for the safety gate.
    const linkTarget = await findExistingUserForAutoLink(ctx, args.provider, email);
    if (linkTarget) {
      await ensureAuthIdentity(ctx, linkTarget._id, args.provider, args.providerId, email);
      await ensureUserSettings(ctx, linkTarget._id);
      await recordAuthSecurityEvent(ctx, linkTarget._id, "link_added", {
        provider: args.provider,
        email,
        via: "auto_link_by_verified_email",
      });
      if (linkTarget.email) {
        scheduleSecurityEmail(
          ctx,
          linkTarget.email,
          `Sign-in method added: ${args.provider}`,
          providerLinkedHtml(args.fullName || linkTarget.email, args.provider),
        );
      }
      return linkTarget._id;
    }

    const userId = randomHex(16);
    const userDocId = await ctx.db.insert("users", {
      userId,
      email,
      fullName: args.fullName,
      provider: args.provider,
      providerId: args.providerId,
      avatarUrl: args.avatarUrl,
      // OAuth signup → email is attested by the IdP.
      emailVerified: PROVIDER_VERIFIES_EMAIL[args.provider],
      emailVerifiedAt: PROVIDER_VERIFIES_EMAIL[args.provider] ? Date.now() : undefined,
      createdAt: Date.now(),
    });
    await ensureUserSettings(ctx, userDocId);
    await ensureAuthIdentity(ctx, userDocId, args.provider, args.providerId, email);

    await ctx.scheduler.runAfter(0, internal.email.send, {
      from: "Kivanc from Yaver <kivanc@yaver.io>",
      to: email,
      subject: "Welcome to Yaver",
      html: welcomeHtml(args.fullName || email),
      replyTo: "kivanc@yaver.io",
    });

    return userDocId;
  },
});

export const listAuthIdentities = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) return null;
    const identities = await ctx.db
      .query("authIdentities")
      .withIndex("by_userId", (q) => q.eq("userId", result.user._id))
      .collect();
    const mapped = identities.map((identity) => ({
      provider: identity.provider,
      email: identity.email ?? null,
      createdAt: identity.createdAt,
      lastUsedAt: identity.lastUsedAt,
      isPrimary:
        identity.provider === result.user.provider &&
        identity.providerId === result.user.providerId,
    }));
    if (!mapped.some((identity) => identity.isPrimary)) {
      mapped.unshift({
        provider: result.user.provider,
        email: result.user.email,
        createdAt: result.user.createdAt,
        lastUsedAt: result.user.createdAt,
        isPrimary: true,
      });
    }
    return mapped;
  },
});

export const createOAuthLinkIntent = mutation({
  args: {
    tokenHash: v.string(),
    provider: v.union(
      v.literal("google"),
      v.literal("microsoft"),
      v.literal("apple"),
      v.literal("github"),
      v.literal("gitlab"),
    ),
    client: v.optional(v.string()),
    returnTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");
    const token = randomHex(24);
    await ctx.db.insert("oauthLinkIntents", {
      token,
      userId: result.user._id,
      provider: args.provider,
      client: args.client,
      returnTo: args.returnTo,
      expiresAt: Date.now() + 15 * 60 * 1000,
      createdAt: Date.now(),
    });
    return { token };
  },
});

export const completeOAuthLink = internalMutation({
  args: {
    linkToken: v.string(),
    provider: v.union(
      v.literal("google"),
      v.literal("microsoft"),
      v.literal("apple"),
      v.literal("github"),
      v.literal("gitlab"),
    ),
    providerId: v.string(),
    email: v.string(),
    fullName: v.string(),
    avatarUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db
      .query("oauthLinkIntents")
      .withIndex("by_token", (q) => q.eq("token", args.linkToken))
      .unique();
    if (!intent || intent.expiresAt < Date.now()) {
      throw new Error("INVALID_LINK_TOKEN");
    }

    const targetUser = await ctx.db.get(intent.userId);
    if (!targetUser) throw new Error("TARGET_USER_NOT_FOUND");

    const source = await findUserForOAuth(ctx, args.provider, args.providerId, args.email);
    if (source && source._id !== targetUser._id) {
      await mergeUserInto(ctx, source._id, targetUser._id);
    }

    await ensureAuthIdentity(ctx, targetUser._id, args.provider, args.providerId, args.email);
    await ensureAuthIdentity(ctx, targetUser._id, targetUser.provider, targetUser.providerId, targetUser.email);
    await ensureUserSettings(ctx, targetUser._id);
    await ctx.db.patch(targetUser._id, {
      email: targetUser.email || args.email,
      fullName: targetUser.fullName || args.fullName,
      avatarUrl: targetUser.avatarUrl || args.avatarUrl,
    });
    await ctx.db.delete(intent._id);

    await recordAuthSecurityEvent(ctx, targetUser._id, "link_added", {
      provider: args.provider,
      email: args.email,
    });

    const notifyTarget = targetUser.email || args.email;
    if (notifyTarget) {
      scheduleSecurityEmail(
        ctx,
        notifyTarget,
        `Sign-in method added: ${args.provider}`,
        providerLinkedHtml(targetUser.fullName || args.fullName || "", args.provider),
      );
    }

    return { ok: true, userId: targetUser._id };
  },
});

/**
 * Unlink an OAuth provider identity from the current account.
 *
 * Refuses when this would leave the user with no way to sign in:
 *   - If the identity doesn't exist, returns ok=false (idempotent-ish).
 *   - If it's the only identity on the account, throws ONLY_IDENTITY.
 *
 * If the unlinked identity was the primary one tracked on `users`, we
 * promote any remaining identity to primary by patching users.{provider,
 * providerId,email} so `findUserForOAuth` keeps working for the fallback
 * users-table lookup.
 */
export const unlinkAuthIdentity = mutation({
  args: {
    tokenHash: v.string(),
    provider: v.union(
      v.literal("google"),
      v.literal("microsoft"),
      v.literal("apple"),
      v.literal("github"),
      v.literal("gitlab"),
      v.literal("email"),
    ),
    totpCode: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");

    // Security envelope: TOTP re-verification when 2FA is on — stops a
    // stolen session from silently stripping the user's sign-in methods.
    await requireFreshTotp(ctx, result.user, args.totpCode);

    const identities = await ctx.db
      .query("authIdentities")
      .withIndex("by_userId", (q) => q.eq("userId", result.user._id))
      .collect();

    const target = identities.find((identity) => identity.provider === args.provider);
    if (!target) {
      return { ok: false, reason: "not_linked" as const };
    }
    if (identities.length <= 1) {
      throw new Error("ONLY_IDENTITY");
    }

    const wasPrimary =
      result.user.provider === target.provider &&
      result.user.providerId === target.providerId;

    await ctx.db.delete(target._id);

    // If we just removed the last email-provider identity, clear
    // passwordHash so email+password login is actually disabled. Without
    // this, unlinking "email" is cosmetic — the user can still sign in
    // with /auth/login.
    if (args.provider === "email") {
      const stillHasEmailIdentity = identities.some(
        (identity) => identity._id !== target._id && identity.provider === "email",
      );
      if (!stillHasEmailIdentity && result.user.passwordHash) {
        await ctx.db.patch(result.user._id, { passwordHash: undefined });
      }
    }

    if (wasPrimary) {
      const next = identities.find((identity) => identity._id !== target._id);
      if (next) {
        await ctx.db.patch(result.user._id, {
          provider: next.provider,
          providerId: next.providerId,
          email: next.email || result.user.email,
        });
      }
    }

    await recordAuthSecurityEvent(ctx, result.user._id, "link_removed", {
      provider: args.provider,
      remaining: identities.length - 1,
    });

    if (result.user.email) {
      scheduleSecurityEmail(
        ctx,
        result.user.email,
        `Sign-in method removed: ${args.provider}`,
        providerUnlinkedHtml(result.user.fullName || "", args.provider),
      );
    }

    return { ok: true, remaining: identities.length - 1 };
  },
});

/**
 * Manual account-merge: the currently signed-in user starts an intent. A
 * separate session (the SOURCE account) approves it by calling
 * completeAccountMerge with the same mergeToken. This lets a user who
 * accidentally created two Yaver accounts fold one into the other without
 * going through an OAuth provider collision.
 */
export const createAccountMergeIntent = mutation({
  args: {
    tokenHash: v.string(),
    client: v.optional(v.string()),
    totpCode: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");

    await requireFreshTotp(ctx, result.user, args.totpCode);

    // Rate limit: destructive op, so we cap both pending intents and
    // intents-per-hour. A stolen session can't mint unlimited merge
    // URLs that way — and the user sees a security email on the first
    // one they didn't trigger, which is the real defense.
    const existing = await ctx.db
      .query("accountMergeIntents")
      .withIndex("by_targetUserId", (q) => q.eq("targetUserId", result.user._id))
      .collect();
    const pending = existing.filter((i) => i.status === "pending" && i.expiresAt > Date.now());
    if (pending.length >= 3) {
      throw new Error("TOO_MANY_PENDING_MERGES");
    }
    const lastHour = Date.now() - 60 * 60 * 1000;
    const recent = existing.filter((i) => i.createdAt > lastHour);
    if (recent.length >= 10) {
      throw new Error("MERGE_RATE_LIMIT");
    }

    const token = randomHex(24);
    const expiresAt = Date.now() + 30 * 60 * 1000; // 30 minutes
    await ctx.db.insert("accountMergeIntents", {
      token,
      targetUserId: result.user._id,
      targetEmail: result.user.email,
      status: "pending",
      client: args.client,
      expiresAt,
      createdAt: Date.now(),
    });

    await recordAuthSecurityEvent(ctx, result.user._id, "merge_started", {
      expiresAt,
      client: args.client,
    });

    if (result.user.email) {
      scheduleSecurityEmail(
        ctx,
        result.user.email,
        "Yaver account-merge request started",
        mergeStartedHtml(result.user.fullName || "", result.user.email),
      );
    }

    return { mergeToken: token, expiresAt, targetEmail: result.user.email };
  },
});

/**
 * Public status of a merge intent. The approval page calls this with the
 * mergeToken from the URL so it can display the target email before asking
 * for confirmation. No auth required — the mergeToken itself is the secret.
 */
export const getAccountMergeIntentStatus = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const intent = await ctx.db
      .query("accountMergeIntents")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();
    if (!intent) return { status: "unknown" as const };
    if (intent.expiresAt < Date.now() && intent.status === "pending") {
      return { status: "expired" as const, targetEmail: intent.targetEmail };
    }
    return {
      status: intent.status,
      targetEmail: intent.targetEmail,
      expiresAt: intent.expiresAt,
      completedAt: intent.completedAt,
    };
  },
});

/**
 * Complete an account merge. The caller's session (sourceTokenHash) is the
 * account that will be merged AWAY (deleted). The mergeToken identifies
 * the target account to receive the data. Refuses to merge an account
 * into itself. After success, the source account's session is no longer
 * valid (its user row is deleted).
 */
export const completeAccountMerge = mutation({
  args: {
    mergeToken: v.string(),
    sourceTokenHash: v.string(),
    sourceTotpCode: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db
      .query("accountMergeIntents")
      .withIndex("by_token", (q) => q.eq("token", args.mergeToken))
      .unique();
    if (!intent) throw new Error("INVALID_MERGE_TOKEN");
    if (intent.status !== "pending") throw new Error("MERGE_ALREADY_RESOLVED");
    if (intent.expiresAt < Date.now()) throw new Error("MERGE_TOKEN_EXPIRED");

    const source = await validateSessionInternal(ctx, args.sourceTokenHash);
    if (!source) throw new Error("Unauthorized");

    if (source.user._id === intent.targetUserId) {
      throw new Error("CANNOT_MERGE_SELF");
    }

    // Require 2FA from the SOURCE user — they're the ones consenting to
    // have their account deleted. If source has no 2FA this is a no-op.
    await requireFreshTotp(ctx, source.user, args.sourceTotpCode);

    const target = await ctx.db.get(intent.targetUserId);
    if (!target) throw new Error("TARGET_USER_NOT_FOUND");

    const sourceEmailSnapshot = source.user.email;
    const sourceNameSnapshot = source.user.fullName || "";

    await mergeUserInto(ctx, source.user._id, intent.targetUserId);
    await ctx.db.patch(intent._id, {
      status: "completed",
      completedAt: Date.now(),
    });

    // Audit + email the surviving user. Source user row was deleted
    // inside mergeUserInto so we can't write a security event against
    // it — but the target should know their account just absorbed
    // another one.
    await recordAuthSecurityEvent(ctx, intent.targetUserId, "merge_completed", {
      mergedFromEmail: sourceEmailSnapshot,
    });

    if (target.email) {
      scheduleSecurityEmail(
        ctx,
        target.email,
        "Yaver accounts merged",
        accountsMergedHtml(target.fullName || "", sourceEmailSnapshot, target.email),
      );
    }
    // Courtesy email to the now-deleted source address so the human
    // behind it has a record — the row is gone but the mailbox isn't.
    if (sourceEmailSnapshot) {
      scheduleSecurityEmail(
        ctx,
        sourceEmailSnapshot,
        "Your Yaver account was merged",
        accountsMergedHtml(sourceNameSnapshot, sourceEmailSnapshot, target.email),
      );
    }

    return {
      ok: true,
      mergedFrom: sourceEmailSnapshot,
      mergedInto: target.email,
    };
  },
});

/**
 * Cancel a pending merge intent. Called by the target user if they change
 * their mind. No-op if the intent is already resolved or missing.
 */
export const cancelAccountMergeIntent = mutation({
  args: {
    tokenHash: v.string(),
    mergeToken: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");
    const intent = await ctx.db
      .query("accountMergeIntents")
      .withIndex("by_token", (q) => q.eq("token", args.mergeToken))
      .unique();
    if (!intent || intent.targetUserId !== result.user._id) return { ok: false };
    if (intent.status !== "pending") return { ok: false };
    await ctx.db.patch(intent._id, { status: "cancelled" });
    await recordAuthSecurityEvent(ctx, result.user._id, "merge_cancelled", {
      mergeToken: args.mergeToken,
    });
    return { ok: true };
  },
});

/**
 * Create a session for a user. Accepts a pre-hashed token (sha256).
 * Returns the session _id.
 */
export const createSession = internalMutation({
  args: {
    tokenHash: v.string(),
    userId: v.id("users"),
    deviceId: v.optional(v.string()),
    expiresAt: v.number(),
    // Set when the session is minted FOR a narrow token, so it stays narrow.
    scope: v.optional(v.union(
      v.literal("machine"),
      v.literal("tv"),
      v.literal("watch"),
      v.literal("vision"),
      v.literal("spatial"),
    )),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("sessions")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .collect();

    if (args.deviceId) {
      // Session hygiene (device-bound): a fresh login for a device that
      // already has sessions means the old ones are dead weight — the
      // agent now holds the new token. Without this, every `yaver auth` /
      // bootstrap / re-login appended a row that lived for a year. Retire
      // this device's prior sessions before inserting the new one. Scoped
      // to the SAME (userId, deviceId) so other live devices/surfaces are
      // never touched.
      for (const old of existing) {
        if (old.deviceId === args.deviceId) await ctx.db.delete(old._id);
      }
    } else {
      // Session hygiene (surface sessions: web / mobile, no deviceId).
      // The device-bound branch above never covered these, so every web
      // or mobile re-login appended a year-long row that nothing pruned —
      // one account accreted 362 sessions (184 still valid). Systematic
      // fix: drop expired surface sessions outright, then cap the
      // survivors to the newest N so the table can't grow without bound.
      // Device-bound sessions are untouched, and keeping the newest N
      // (not just one) preserves a user's several live browsers + phone.
      const liveSurface: typeof existing = [];
      for (const s of existing) {
        if (s.deviceId) continue; // device-bound — handled in the other branch
        if ((s.expiresAt ?? 0) <= now) {
          await ctx.db.delete(s._id);
        } else {
          liveSurface.push(s);
        }
      }
      liveSurface.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      const MAX_SURFACE_SESSIONS = 10;
      for (const stale of liveSurface.slice(MAX_SURFACE_SESSIONS)) {
        await ctx.db.delete(stale._id);
      }
    }

    return await ctx.db.insert("sessions", {
      tokenHash: args.tokenHash,
      userId: args.userId,
      deviceId: args.deviceId,
      expiresAt: args.expiresAt,
      createdAt: now,
      ...(args.scope ? { scope: args.scope } : {}),
    });
  },
});

/**
 * Validate a session by tokenHash. Returns the user if valid, null otherwise.
 */
export const validateSession = query({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) return null;
    return {
      userDocId: result.user._id,
      userId: result.user.userId,
      email: result.user.email,
      fullName: result.user.fullName,
      provider: result.user.provider,
      avatarUrl: result.user.avatarUrl,
      surveyCompleted: result.user.surveyCompleted ?? false,
      emailVerified: result.user.emailVerified === true,
      emailVerifiedAt: result.user.emailVerifiedAt,
      // Owner flag for owner-only experimental hardware cells (robot/arm/
      // circuit/printer/appletv). Computed server-side from the ownerAllowlist
      // env (CLOUD_PREVIEW_OWNER_EMAIL / *_USER_IDS) so no owner identity ships
      // in any client bundle. Clients read user.isOwner; the daemon reads it
      // from /auth/validate. See mcp_owner_gate.go, OwnerGate.tsx.
      isOwner: isOwner(result.user.email, result.user.userId),
      // Auth scope: "machine" = a managed-box token (restricted from
      // account-level/destructive ops); "full" = a normal owner login.
      scope: result.scope,
    };
  },
});

/**
 * Refresh a session — extends expiresAt by 1 year and OPTIONALLY
 * rotates the token hash. Returns the new expiresAt (and, when rotated,
 * acknowledges the rotation so the HTTP layer can return the fresh
 * raw token to the agent).
 *
 * Grace window is 1 year — matches the post-refresh lifetime, so a
 * headless Mac Mini that was off for up to a year comes back signed
 * in automatically. Past a year of total silence we refuse: that's
 * "this thing might be lost" territory and a re-auth is appropriate.
 *
 * Token rotation: when the agent generates a fresh raw token and
 * passes its hash as `newTokenHash`, we swap the stored hash in the
 * same mutation. This caps the blast radius of a leaked token to
 * ~24 h (the daily refresh cadence) without any user-visible churn —
 * the agent writes the rotated token back to ~/.yaver/config.json.
 */
export const refreshSession = mutation({
  args: {
    tokenHash: v.string(),
    // Optional: the agent-provided hash of a freshly-minted replacement
    // token. When present, we rotate; when absent, we just extend.
    // Callers on old clients that don't rotate continue to work.
    newTokenHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let session = await ctx.db
      .query("sessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();

    // Recover a lost rotation response using the same bounded grace as
    // ordinary validation; reboot must not strand a still-authorized device.
    if (!session) {
      const previous = await ctx.db.query("sessions")
        .withIndex("by_prevTokenHash", (q) => q.eq("prevTokenHash", args.tokenHash))
        .unique();
      if (previous && (previous.prevTokenValidUntil ?? 0) > Date.now()) session = previous;
    }

    if (!session) return null;

    // 1-year grace window. Was 90 days — too aggressive for a Mac
    // Mini in a closet. A year of contact silence is a reasonable
    // "forgotten device" threshold.
    const gracePeriod = 365 * 24 * 60 * 60 * 1000;
    if (session.expiresAt < Date.now() - gracePeriod) return null;

    const newExpiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
    // Grace window during which the JUST-ROTATED (old) token keeps validating.
    // This was 2 min, which assumed near-instant persistence of the new token —
    // true for the Go agent (atomic config.json write) but NOT for mobile, where
    // the new token rides the refresh RESPONSE and a phone loses that response
    // routinely (cellular blip / request abort / iOS suspend before the
    // fire-and-forget save). A client stranded on the old token then got a 401
    // on the next 30s device poll and was logged out of a session that never
    // expired. 7 days means such a client keeps working until it foregrounds and
    // re-learns the rotation on any successful refresh. Mobile itself no longer
    // opts into rotation (see mobile auth.ts::doRefreshToken); this covers
    // already-installed builds that still do. Root-caused 2026-07-15.
    const ROTATION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
    const patch: {
      expiresAt: number;
      tokenHash?: string;
      prevTokenHash?: string;
      prevTokenValidUntil?: number;
    } = {
      expiresAt: newExpiresAt,
    };
    if (args.newTokenHash && args.newTokenHash !== args.tokenHash) {
      // Guard against collision with another existing session — extremely
      // unlikely with 256-bit tokens but cheap to check.
      const collision = await ctx.db
        .query("sessions")
        .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.newTokenHash!))
        .unique();
      if (!collision) {
        patch.tokenHash = args.newTokenHash;
        // Keep the just-rotated token alive for the grace window.
        patch.prevTokenHash = session.tokenHash;
        patch.prevTokenValidUntil = Date.now() + ROTATION_GRACE_MS;
      }
    }
    await ctx.db.patch(session._id, patch);
    return {
      expiresAt: newExpiresAt,
      rotated: patch.tokenHash !== undefined,
    };
  },
});

/**
 * Delete a session (logout).
 */
export const deleteSession = mutation({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();

    if (session) {
      await ctx.db.delete(session._id);
    }
  },
});

/**
 * Delete ALL sessions for a user (logout everywhere).
 * Validates the token first, then deletes every session for that user.
 */
export const deleteAllSessions = mutation({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) return;

    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_userId", (q) => q.eq("userId", result.user._id))
      .collect();
    for (const session of sessions) {
      await ctx.db.delete(session._id);
    }
  },
});

export const deleteSessionsByDeviceId = internalMutation({
  args: {
    userId: v.id("users"),
    deviceId: v.string(),
  },
  handler: async (ctx, args) => {
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_deviceId", (q) => q.eq("deviceId", args.deviceId))
      .collect();
    for (const session of sessions) {
      if (session.userId === args.userId) {
        await ctx.db.delete(session._id);
      }
    }
  },
});

/**
 * Create a user with email/password.
 */
export const createEmailUser = internalMutation({
  args: {
    email: v.string(),
    fullName: v.string(),
    passwordHash: v.string(),
  },
  handler: async (ctx, args) => {
    // Check for duplicate email
    const existing = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .unique();

    if (existing) {
      throw new Error("EMAIL_EXISTS");
    }

    const userId = randomHex(16);
    const userDocId = await ctx.db.insert("users", {
      userId,
      email: args.email,
      fullName: args.fullName,
      provider: "email",
      providerId: args.email,
      passwordHash: args.passwordHash,
      emailVerified: false,
      createdAt: Date.now(),
    });
    // Create default settings for new user with platform relay as default
    const defaultRelay = await getDefaultRelay(ctx);
    await ctx.db.insert("userSettings", {
      userId: userDocId,
      forceRelay: false,
      moreOptionalTools: [],
      relayUrl: defaultRelay.relayUrl,
      relayPassword: randomHex(24),
    });
    await ensureAuthIdentity(ctx, userDocId, "email", args.email, args.email);

    // Send welcome email
    await ctx.scheduler.runAfter(0, internal.email.send, {
      from: "Kivanc from Yaver <kivanc@yaver.io>",
      to: args.email,
      subject: "Welcome to Yaver",
      html: welcomeHtml(args.fullName || args.email),
      replyTo: "kivanc@yaver.io",
    });

    // Verification email: enqueue a fresh token so the user can
    // later link OAuth providers to this account by proving they
    // own the inbox.
    await scheduleEmailVerification(ctx, userDocId, args.email, args.fullName);

    return userDocId;
  },
});

/**
 * Provider hints for an existing email — used when a fresh signup
 * collides with an account that's already in the system. Returned
 * inside EMAIL_EXISTS_USE_PROVIDER so the UI can route the user to
 * "Continue with Apple to link" instead of dead-ending at the error.
 *
 * Anonymous and rate-limited to (email-shaped strings only); the same
 * presence signal is already leakable via /auth/login wrong-password
 * vs unknown-user responses, so this isn't strictly new surface.
 */
export const lookupExistingProvidersByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    const normalized = args.email.trim().toLowerCase();
    if (!normalized || !normalized.includes("@")) {
      return { exists: false, providers: [] as string[], hasPasskey: false };
    }
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", normalized))
      .unique();
    if (!user) {
      return { exists: false, providers: [] as string[], hasPasskey: false };
    }
    const identities = await ctx.db
      .query("authIdentities")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .collect();
    const providers = Array.from(new Set(identities.map((row) => row.provider))).sort();
    if (providers.length === 0) providers.push(user.provider);
    const passkeys = await ctx.db
      .query("passkeys")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .take(1);
    return {
      exists: true,
      providers,
      hasPasskey: passkeys.length > 0,
      // Deliberately omitting emailVerified — that flag is internal
      // account-state and an anonymous caller doesn't need it for the
      // signup-collision UI. Leaking it would let an attacker probe
      // which accounts have unlocked auto-linking.
    };
  },
});

// ── Email verification ──────────────────────────────────────────────

/**
 * Schedule an email-verification email for an unverified user. Idempotent:
 * if there's already an unconsumed, unexpired token for this user we
 * re-use it rather than mint a new one (avoids flooding the inbox when
 * settings UI auto-resends). Token is 32 bytes hex; URL is built off the
 * canonical web origin so the link works regardless of where the email
 * client renders it.
 */
async function scheduleEmailVerification(
  ctx: MutationCtx,
  userId: Id<"users">,
  email: string,
  fullName: string,
) {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;

  const existing = await ctx.db
    .query("emailVerifications")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .collect();
  const now = Date.now();
  let token = "";
  for (const row of existing) {
    if (!row.consumedAt && row.expiresAt > now && row.email === normalized) {
      token = row.token;
      break;
    }
  }
  if (!token) {
    token = randomHex(32);
    await ctx.db.insert("emailVerifications", {
      token,
      userId,
      email: normalized,
      expiresAt: now + 24 * 60 * 60 * 1000,
      createdAt: now,
    });
  }

  await ctx.scheduler.runAfter(0, internal.email.send, {
    from: "Yaver <kivanc@yaver.io>",
    to: normalized,
    subject: "Verify your email for Yaver",
    html: verifyEmailHtml(fullName || normalized, token),
    replyTo: "kivanc@yaver.io",
  });
}

/**
 * Re-send a verification email for the currently signed-in user. Used
 * by Settings "Verify email" button and by the post-signup banner.
 */
export const requestEmailVerification = mutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");
    if (result.user.emailVerified === true) {
      return { ok: true, alreadyVerified: true };
    }
    if (!result.user.email) {
      return { ok: false, error: "NO_EMAIL_ON_ACCOUNT" };
    }
    await scheduleEmailVerification(ctx, result.user._id, result.user.email, result.user.fullName);
    return { ok: true, alreadyVerified: false };
  },
});

/**
 * Consume a verification token. Flips users.emailVerified=true and
 * unlocks email-keyed auto-linking for this account. Single-use:
 * subsequent attempts with the same token return alreadyConsumed=true
 * so the UI can render an idempotent success state.
 */
export const confirmEmailVerification = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("emailVerifications")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();
    if (!row) return { ok: false, error: "TOKEN_NOT_FOUND" };
    if (row.expiresAt < Date.now()) {
      return { ok: false, error: "TOKEN_EXPIRED" };
    }
    if (row.consumedAt) {
      return { ok: true, alreadyConsumed: true };
    }
    const user = await ctx.db.get(row.userId);
    if (!user) return { ok: false, error: "USER_NOT_FOUND" };
    if (user.email !== row.email) {
      // The user changed their email after the token was issued.
      // Don't auto-flip emailVerified for a stale address.
      return { ok: false, error: "EMAIL_CHANGED" };
    }
    await ctx.db.patch(row.userId, {
      emailVerified: true,
      emailVerifiedAt: Date.now(),
    });
    await ctx.db.patch(row._id, { consumedAt: Date.now() });
    return { ok: true, alreadyConsumed: false };
  },
});

/**
 * Look up an email user for login. Returns user with passwordHash.
 */
export const lookupEmailUser = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", args.email))
      .unique();

    // Gate on a password being set, not on the primary `provider` field.
    // An account created via OAuth (provider="apple"/"google"/…) can ALSO
    // have an email/password credential linked (passwordHash + an "email"
    // authIdentity); requiring provider==="email" locked those users out
    // of password login entirely. Login still verifies the password, so
    // returning any password-bearing user by email is safe.
    if (!user || !user.passwordHash) return null;

    return {
      _id: user._id,
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
      passwordHash: user.passwordHash,
    };
  },
});

/**
 * Check if a user has TOTP enabled. Used by login to decide if 2FA is required.
 */
export const getUserWithTotp = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) return null;
    return { totpEnabled: user.totpEnabled ?? false };
  },
});

/**
 * Get the user document _id from a session token hash.
 * Used by device code authorization to pass a typed Id<"users"> to mutations.
 */
export const getUserDocId = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) return null;
    return result.user._id;
  },
});

/**
 * Resolve a userDocId to the public user profile (for signup/login to surface
 * the stable, shareable userId string instead of the internal doc id).
 */
export const getUserPublicProfile = internalQuery({
  args: { userDocId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userDocId);
    if (!user) return null;
    return {
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
    };
  },
});

/**
 * Resolve a userDocId to the fields the admin gate cares about:
 * platformRole, totpEnabled, email. Used by requireAdminRequest in
 * http.ts. Kept separate from getUserPublicProfile so the public
 * profile shape stays minimal.
 */
export const getUserByDocId = internalQuery({
  args: { userDocId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userDocId);
    if (!user) return null;
    return {
      email: user.email,
      totpEnabled: !!user.totpEnabled,
      platformRole: (user as any).platformRole ?? null,
    };
  },
});

/**
 * Update user profile fields (e.g. fullName).
 */
export const updateProfile = mutation({
  args: {
    tokenHash: v.string(),
    fullName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");

    const patch: Record<string, string> = {};
    if (args.fullName !== undefined) patch.fullName = args.fullName;

    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(result.user._id, patch);
    }
  },
});

/**
 * Delete a user account and all associated data (sessions, devices).
 * Requires a valid session token.
 */
export const deleteAccount = mutation({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) {
      throw new Error("Unauthorized");
    }

    const userId = result.user._id;

    // Delete all sessions for this user
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const session of sessions) {
      await ctx.db.delete(session._id);
    }

    // Delete all devices for this user
    const devices = await ctx.db
      .query("devices")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const device of devices) {
      await ctx.db.delete(device._id);
    }

    await deleteBoxSharesForUser(ctx, userId);
    await deleteInfraGrantArtifactsForUser(ctx, userId);

    // Delete the user
    await ctx.db.delete(userId);
  },
});

// ── SDK Tokens ──────────────────────────────────────────────────────

/** Default scopes for SDK tokens — feedback-related only, no task execution. */
const DEFAULT_SDK_SCOPES = ["feedback", "blackbox", "voice", "builds"];
const DOGFOOD_DEFAULT_SCOPES = ["feedback", "blackbox"];
const DOGFOOD_ALLOWED_SCOPES = new Set(["feedback", "blackbox", "voice", "builds", "spatial", "browser-shortcut"]);
const DOGFOOD_CHALLENGE_MS = 10 * 60 * 1000;

function dogfoodBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function verifyDogfoodSignature(publicKey: string, signature: string, message: string): Promise<boolean> {
  try {
    return await ed.verifyAsync(dogfoodBytes(signature), new TextEncoder().encode(message), dogfoodBytes(publicKey));
  } catch {
    return false;
  }
}

function dogfoodEnrollmentMessage(appId: string, installationId: string, challenge: string): string {
  return `yaver-dogfood-enroll-v1\n${appId}\n${installationId}\n${challenge}`;
}

function dogfoodSessionMessage(appId: string, installationId: string, challenge: string): string {
  return `yaver-dogfood-session-v1\n${appId}\n${installationId}\n${challenge}`;
}

/**
 * Create an SDK token for the Feedback SDK.
 * Requires a valid CLI session token. The SDK token is independent —
 * CLI reauth does not invalidate it.
 */
export const createSdkToken = mutation({
  args: {
    tokenHash: v.string(),
    sessionTokenHash: v.string(),
    label: v.optional(v.string()),
    scopes: v.optional(v.array(v.string())),
    allowedCIDRs: v.optional(v.array(v.string())),
    allowedProjects: v.optional(v.array(v.string())),
    expiresInMs: v.optional(v.number()), // custom expiry (default 1 year)
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session) throw new Error("Unauthorized");
    if (session.scope && session.scope !== "full") throw new Error("Full session required");

    const existing = await ctx.db
      .query("sdkTokens")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    if (existing) throw new Error("SDK token already exists");

    const expiresIn = args.expiresInMs ?? 365 * 24 * 60 * 60 * 1000;
    const expiresAt = Date.now() + expiresIn;
    await ctx.db.insert("sdkTokens", {
      tokenHash: args.tokenHash,
      userId: session.user._id,
      label: args.label,
      scopes: args.scopes ?? DEFAULT_SDK_SCOPES,
      allowedCIDRs: args.allowedCIDRs,
      allowedProjects: args.allowedProjects,
      expiresAt,
      createdAt: Date.now(),
    });
    return { expiresAt };
  },
});

/**
 * Validate an SDK token. Returns user info, scopes, and allowedCIDRs.
 * Handles rotation grace period: a replaced token is valid for 5 minutes.
 */
export const validateSdkToken = query({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const sdkToken = await validateSdkTokenRowInternal(ctx, args.tokenHash);
    if (!sdkToken) return null;

    const user = await ctx.db.get(sdkToken.userId);
    if (!user) return null;

    return {
      userId: user.userId,
      email: user.email,
      fullName: user.fullName,
      provider: user.provider,
      scopes: sdkToken.scopes ?? DEFAULT_SDK_SCOPES,
      allowedCIDRs: sdkToken.allowedCIDRs ?? [],
      sourceSurface: sdkToken.sourceSurface,
      targetDeviceId: sdkToken.targetDeviceId,
      allowedProjects: sdkToken.allowedProjects ?? [],
      dogfoodAppId: sdkToken.dogfoodAppId,
      dogfoodInstallationId: sdkToken.dogfoodInstallationId,
    };
  },
});

/**
 * Rotate an SDK token: create a new one, mark old as replaced (5min grace).
 * Called with the current SDK token hash (for auth) and a new token hash.
 */
export const rotateSdkToken = mutation({
  args: {
    currentTokenHash: v.string(),
    newTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const current = await ctx.db
      .query("sdkTokens")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.currentTokenHash))
      .unique();
    if (!current) throw new Error("Invalid token");
    if (current.expiresAt < Date.now()) throw new Error("Token expired");
    if (current.replacedAt) throw new Error("Token already rotated");
    if (current.delegatedGuestUserId) throw new Error("Legacy delegated SDK tokens are invalid; create an owner SDK token");
    if (current.dogfoodInstallationId) {
      throw new Error("Dogfood session tokens cannot be rotated; exchange a fresh device session");
    }

    // Create new token inheriting scopes and allowedCIDRs
    const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
    await ctx.db.insert("sdkTokens", {
      tokenHash: args.newTokenHash,
      userId: current.userId,
      label: current.label,
      scopes: current.scopes,
      allowedCIDRs: current.allowedCIDRs,
      sourceSurface: current.sourceSurface,
      targetDeviceId: current.targetDeviceId,
      allowedProjects: current.allowedProjects,
      expiresAt,
      createdAt: Date.now(),
    });

    // Mark old token as replaced (5min grace period)
    await ctx.db.patch(current._id, {
      replacedBy: args.newTokenHash,
      replacedAt: Date.now(),
    });

    return { expiresAt };
  },
});

/**
 * List all SDK tokens for the authenticated user.
 */
export const listSdkTokens = query({
  args: {
    sessionTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session) return [];

    const tokens = await ctx.db
      .query("sdkTokens")
      .withIndex("by_userId", (q) => q.eq("userId", session.user._id))
      .collect();

    return tokens.map((t) => ({
      label: t.label,
      scopes: t.scopes,
      allowedCIDRs: t.allowedCIDRs,
      createdAt: t.createdAt,
      expiresAt: t.expiresAt,
      expired: t.expiresAt < Date.now(),
      rotated: !!t.replacedAt,
    }));
  },
});

/**
 * Revoke (delete) an SDK token.
 */
export const revokeSdkToken = mutation({
  args: {
    sessionTokenHash: v.string(),
    sdkTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session) throw new Error("Unauthorized");

    const sdkToken = await ctx.db
      .query("sdkTokens")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.sdkTokenHash))
      .unique();

    if (!sdkToken) return;
    if (sdkToken.userId !== session.user._id) {
      throw new Error("Unauthorized");
    }
    await ctx.db.delete(sdkToken._id);
  },
});

// ── Third-party Dogfood enrollment ──────────────────────────────────

async function dogfoodAssignmentsForTester(ctx: any, appId: string, tester: any) {
  const email = normalizeDogfoodTesterEmail(tester.email || "");
  const byEmail = email
    ? await ctx.db.query("dogfoodAppTesters").withIndex("by_app_email", (q: any) => q.eq("appId", appId).eq("testerEmail", email)).collect()
    : [];
  const byUser = await ctx.db.query("dogfoodAppTesters").withIndex("by_tester", (q: any) => q.eq("testerUserId", tester._id)).collect();
  const rows = [...byEmail, ...byUser.filter((row: any) => row.appId === appId)];
  return rows.filter((row, index) => rows.findIndex((candidate) => candidate._id === row._id) === index);
}

async function dogfoodTesterCanUseApp(ctx: any, app: any, tester: any) {
  const assignments = await dogfoodAssignmentsForTester(ctx, app.appId, tester);
  return {
    assignments,
    allowed: dogfoodTesterAssigned({
      appOwnerUserId: String(app.userId),
      sessionUserId: String(tester._id),
      sessionEmail: tester.email || "",
      assignments: assignments.map((row: any) => ({
        status: row.status,
        testerEmail: row.testerEmail,
        testerUserId: row.testerUserId ? String(row.testerUserId) : undefined,
      })),
    }),
  };
}

export const registerDogfoodControlDevice = mutation({
  args: {
    sessionTokenHash: v.string(), deviceId: v.string(), publicKey: v.string(),
    platform: v.string(), label: v.optional(v.string()), signedAt: v.number(), signature: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) throw new Error("Unauthorized");
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(args.deviceId)) throw new Error("Invalid control device id");
    if (dogfoodBytes(args.publicKey).length !== 32) throw new Error("Invalid Ed25519 public key");
    if (Math.abs(Date.now() - args.signedAt) > DOGFOOD_CHALLENGE_MS) throw new Error("Control device proof expired");
    const proofMessage = `yaver-dogfood-control-v1\n${args.deviceId}\n${args.publicKey}\n${args.signedAt}`;
    if (!(await verifyDogfoodSignature(args.publicKey, args.signature, proofMessage))) throw new Error("Invalid control device proof");
    const rows = await ctx.db.query("dogfoodControlDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", session.user._id).eq("deviceId", args.deviceId)).collect();
    const active = rows.find((row) => row.status === "active");
    if (active?.publicKey === args.publicKey) return { id: active._id, generation: active.generation, status: "active" };
    const now = Date.now();
    for (const row of rows) {
      if (row.status === "active") await ctx.db.patch(row._id, { status: "superseded", supersededAt: now, updatedAt: now });
    }
    const generation = Math.max(0, ...rows.map((row) => row.generation)) + 1;
    const id = await ctx.db.insert("dogfoodControlDevices", {
      userId: session.user._id, deviceId: args.deviceId, publicKey: args.publicKey,
      platform: args.platform.slice(0, 32), label: args.label?.trim().slice(0, 80),
      generation, status: "active", createdAt: now, updatedAt: now,
    });
    return { id, generation, status: "active" };
  },
});

export const listDogfoodControlDevices = query({
  args: { sessionTokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) return [];
    return await ctx.db.query("dogfoodControlDevices").withIndex("by_user", (q) => q.eq("userId", session.user._id)).collect();
  },
});

export const upsertDogfoodApp = mutation({
  args: {
    sessionTokenHash: v.string(),
    appId: v.string(),
    label: v.string(),
    projectSlug: v.optional(v.string()),
    targetDeviceId: v.optional(v.string()),
    activationUrl: v.optional(v.string()),
    allowedScopes: v.optional(v.array(v.string())),
    enabled: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) throw new Error("Unauthorized");
    const appId = args.appId.trim();
    const label = args.label.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,127}$/.test(appId)) throw new Error("Invalid appId");
    const expectedActivationUrl = `yaver-dogfood-${appId.toLowerCase().replace(/[^a-z0-9.-]/g, "-")}://activate`;
    if (args.activationUrl && args.activationUrl.trim() !== expectedActivationUrl) {
      throw new Error(`activationUrl must be ${expectedActivationUrl}`);
    }
    if (!label || label.length > 80) throw new Error("Invalid label");
    const requestedScopes = args.allowedScopes ?? DOGFOOD_DEFAULT_SCOPES;
    const scopes = requestedScopes
      .map((scope) => scope.trim())
      .filter((scope, index, all) => DOGFOOD_ALLOWED_SCOPES.has(scope) && all.indexOf(scope) === index);
    if (scopes.length === 0) throw new Error("At least one valid scope is required");
    const existing = await ctx.db.query("dogfoodApps")
      .withIndex("by_user_app", (q) => q.eq("userId", session.user._id).eq("appId", appId)).unique();
    const now = Date.now();
    const values = {
      label,
      projectSlug: args.projectSlug !== undefined
        ? args.projectSlug.trim() || undefined
        : existing?.projectSlug,
      targetDeviceId: args.targetDeviceId !== undefined
        ? args.targetDeviceId.trim() || undefined
        : existing?.targetDeviceId,
      activationUrl: expectedActivationUrl,
      allowedScopes: args.allowedScopes === undefined && existing ? existing.allowedScopes : scopes,
      enabled: args.enabled ?? existing?.enabled ?? true,
      updatedAt: now,
    };
    if (existing) {
      await ctx.db.patch(existing._id, values);
      return { id: existing._id, appId, ...values };
    }
    // appId is the public tenant routing identifier. Refuse an ambiguous
    // duplicate rather than enrolling a tester into the wrong owner account.
    const claimed = await ctx.db.query("dogfoodApps").withIndex("by_app", (q) => q.eq("appId", appId)).first();
    if (claimed) throw new Error("appId is already registered");
    const id = await ctx.db.insert("dogfoodApps", { userId: session.user._id, appId, createdAt: now, ...values });
    return { id, appId, ...values };
  },
});

export const listDogfoodApps = query({
  args: { sessionTokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) return [];
    return await ctx.db.query("dogfoodApps").withIndex("by_user", (q) => q.eq("userId", session.user._id)).collect();
  },
});

export const listDogfoodAppTesters = query({
  args: { sessionTokenHash: v.string(), appId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) return [];
    const rows = args.appId
      ? await ctx.db.query("dogfoodAppTesters").withIndex("by_owner_app", (q) => q.eq("ownerUserId", session.user._id).eq("appId", args.appId!)).collect()
      : await ctx.db.query("dogfoodAppTesters").withIndex("by_owner", (q) => q.eq("ownerUserId", session.user._id)).collect();
    return await Promise.all(rows.map(async (row) => {
      const tester = row.testerUserId ? await ctx.db.get(row.testerUserId) : null;
      return {
        ...row,
        tester: tester ? { name: tester.fullName, email: tester.email } : { email: row.testerEmail },
      };
    }));
  },
});

export const setDogfoodAppTester = mutation({
  args: {
    sessionTokenHash: v.string(), appId: v.string(), testerEmail: v.string(), enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) throw new Error("Unauthorized");
    const appId = args.appId.trim();
    const app = await ctx.db.query("dogfoodApps")
      .withIndex("by_user_app", (q) => q.eq("userId", session.user._id).eq("appId", appId)).unique();
    if (!app) throw new Error("Dogfood app not found");
    const testerEmail = normalizeDogfoodTesterEmail(args.testerEmail);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testerEmail) || testerEmail.length > 254) throw new Error("Valid tester email required");
    const tester = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", testerEmail)).first();
    const existing = await ctx.db.query("dogfoodAppTesters")
      .withIndex("by_app_email", (q) => q.eq("appId", appId).eq("testerEmail", testerEmail)).first();
    const now = Date.now();
    if (args.enabled) {
      // Once an email assignment has resolved to an account id, restoring it
      // must not silently rebind it to a later account that happens to own the
      // same email. The owner can create a fresh assignment only after the old
      // identity is deliberately removed through a future audited workflow.
      const boundTesterUserId = dogfoodTesterBinding(
        existing?.testerUserId ? String(existing.testerUserId) : undefined,
        tester?._id ? String(tester._id) : undefined,
      );
      const values = {
        testerUserId: boundTesterUserId ? boundTesterUserId as Id<"users"> : undefined,
        status: "active" as const,
        updatedAt: now,
      };
      if (existing) {
        if (existing.ownerUserId !== session.user._id) throw new Error("Tester assignment belongs to another app owner");
        await ctx.db.patch(existing._id, values);
        return { id: existing._id, appId, testerEmail, ...values };
      }
      const id = await ctx.db.insert("dogfoodAppTesters", {
        ownerUserId: session.user._id, appId, testerEmail, ...values, createdAt: now,
      });
      return { id, appId, testerEmail, ...values };
    }
    if (!existing || existing.ownerUserId !== session.user._id) throw new Error("Tester assignment not found");
    await ctx.db.patch(existing._id, { status: "revoked", updatedAt: now });
    const testerUserId = existing.testerUserId ?? tester?._id;
    let revokedInstallations = 0;
    if (testerUserId) {
      const installations = await ctx.db.query("dogfoodInstallations")
        .withIndex("by_user_app", (q) => q.eq("userId", session.user._id).eq("appId", appId)).collect();
      for (const installation of installations) {
        if (installation.testerUserId !== testerUserId) continue;
        if (installation.status === "pending") {
          await ctx.db.patch(installation._id, { status: "cancelled", revokedAt: now, updatedAt: now });
          revokedInstallations += 1;
        } else if (installation.status === "active") {
          await ctx.db.patch(installation._id, { status: "revoked", revokedAt: now, updatedAt: now });
          revokedInstallations += 1;
        }
      }
    }
    return { id: existing._id, appId, testerEmail, status: "revoked", revokedInstallations };
  },
});

export const listDogfoodCatalog = query({
  args: { sessionTokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) return [];
    const owned = await ctx.db.query("dogfoodApps").withIndex("by_user", (q) => q.eq("userId", session.user._id)).collect();
    const assignedByUser = await ctx.db.query("dogfoodAppTesters").withIndex("by_tester", (q) => q.eq("testerUserId", session.user._id)).collect();
    const email = normalizeDogfoodTesterEmail(session.user.email || "");
    const assignedByEmail = email
      ? await ctx.db.query("dogfoodAppTesters").withIndex("by_email", (q) => q.eq("testerEmail", email)).collect()
      : [];
    const appIds = new Set([
      ...owned.map((row) => row.appId),
      ...assignedByUser.filter((row) => row.status === "active").map((row) => row.appId),
      ...assignedByEmail.filter((row) => row.status === "active" && (!row.testerUserId || row.testerUserId === session.user._id)).map((row) => row.appId),
    ]);
    const rows = await Promise.all([...appIds].map((appId) => ctx.db.query("dogfoodApps").withIndex("by_app", (q) => q.eq("appId", appId)).unique()));
    return rows.filter((row) => !!row?.enabled && !!row.activationUrl).map((row) => ({
      appId: row!.appId,
      label: row!.label,
      activationUrl: row!.activationUrl!,
    }));
  },
});

/** App + tester + installation ACL for third-party SDK presentation. A valid
 * Yaver login is intentionally insufficient: the same full account must have
 * enrolled this exact active phone key for this enabled app. App ownership is
 * returned for management UI but does not replace phone enrollment. */
export const getDogfoodAppAccess = query({
  args: { sessionTokenHash: v.string(), appId: v.string(), installationId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) {
      return { authenticated: false, ownerAuthorized: false, installationAuthorized: false };
    }
    const app = await ctx.db.query("dogfoodApps")
      .withIndex("by_app", (q) => q.eq("appId", args.appId.trim()))
      .unique();
    const installation = args.installationId
      ? await ctx.db.query("dogfoodInstallations")
          .withIndex("by_app_installation", (q) => q.eq("appId", args.appId.trim()).eq("installationId", args.installationId!))
          .unique()
      : null;
    const testerAccess = app
      ? await dogfoodTesterCanUseApp(ctx, app, session.user)
      : { allowed: false, assignments: [] };
    const installationAuthorized = !!app && dogfoodInstallationAuthorized({
      appEnabled: app.enabled,
      appOwnerUserId: String(app.userId),
      sessionUserId: String(session.user._id),
      installationStatus: installation?.status,
      testerUserId: installation?.testerUserId ? String(installation.testerUserId) : undefined,
      testerAssigned: testerAccess.allowed,
    });
    return {
      authenticated: true,
      ownerAuthorized: !!app?.enabled && app.userId === session.user._id,
      accountAuthorized: !!app?.enabled && testerAccess.allowed,
      installationAuthorized,
      label: app?.label,
      controlPresentation: installation?.testerUserId === session.user._id
        ? installation.controlPresentation
        : undefined,
      gestureSupported: installation?.testerUserId === session.user._id
        ? installation.gestureSupported
        : undefined,
      gestureCapabilityReason: installation?.testerUserId === session.user._id
        ? installation.gestureCapabilityReason
        : undefined,
      controlOnboardingSeen: installation?.testerUserId === session.user._id
        ? !!installation.controlOnboardingSeenAt
        : false,
    };
  },
});

/** Persist presentation/capability against this exact tester installation.
 * Capability is advisory inventory for Settings; ACL decisions never read it. */
export const setDogfoodControlPreference = mutation({
  args: {
    sessionTokenHash: v.string(),
    appId: v.string(),
    installationId: v.string(),
    presentation: v.union(v.literal("auto"), v.literal("minimized-y")),
    gestureSupported: v.boolean(),
    gestureCapabilityReason: v.string(),
    gesturePlatform: v.string(),
    controlOnboardingSeen: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) throw new Error("Unauthorized");
    const row = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId.trim()).eq("installationId", args.installationId.trim()))
      .unique();
    if (!row || row.testerUserId !== session.user._id) throw new Error("Installation not found");
    if (row.status !== "active") throw new Error(`Installation is ${row.status}`);
    const now = Date.now();
    await ctx.db.patch(row._id, {
      controlPresentation: args.presentation,
      gestureSupported: args.gestureSupported,
      gestureCapabilityReason: args.gestureCapabilityReason.trim().slice(0, 80),
      gesturePlatform: args.gesturePlatform.trim().slice(0, 32),
      gestureCheckedAt: now,
      controlOnboardingSeenAt: dogfoodControlOnboardingSeenAt(
        row.controlOnboardingSeenAt,
        args.controlOnboardingSeen === true,
        now,
      ),
      updatedAt: now,
    });
    return { ok: true, presentation: args.presentation };
  },
});

export const startDogfoodEnrollment = mutation({
  args: {
    sessionTokenHash: v.string(),
    appId: v.string(), installationId: v.string(), registrationSlot: v.string(),
    publicKey: v.string(), platform: v.string(), label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const tester = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!tester || (tester.scope && tester.scope !== "full")) throw new Error("A full Yaver account is required");
    const app = await ctx.db.query("dogfoodApps").withIndex("by_app", (q) => q.eq("appId", args.appId)).unique();
    if (!app || !app.enabled) throw new Error("Dogfood is not enabled for this app");
    const testerAccess = await dogfoodTesterCanUseApp(ctx, app, tester.user);
    if (!testerAccess.allowed) throw new Error("The app owner has not enabled Dogfood for this Yaver account");
    for (const assignment of testerAccess.assignments) {
      if (assignment.status === "active" && !assignment.testerUserId) {
        await ctx.db.patch(assignment._id, { testerUserId: tester.user._id, updatedAt: Date.now() });
      }
    }
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(args.installationId)) throw new Error("Invalid installationId");
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(args.registrationSlot)) throw new Error("Invalid registrationSlot");
    if (dogfoodBytes(args.publicKey).length !== 32) throw new Error("Invalid Ed25519 public key");
    const existing = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId).eq("installationId", args.installationId)).unique();
    const now = Date.now();
    const challenge = randomHex(32);
    if (existing) {
      if (existing.publicKey !== args.publicKey || existing.registrationSlot !== args.registrationSlot) {
        throw new Error("Installation identity conflict; re-register with a new installationId");
      }
      if (existing.testerUserId && existing.testerUserId !== tester.user._id) {
        throw new Error("This installation is registered to another Yaver account; re-register it");
      }
      if (!existing.testerUserId) await ctx.db.patch(existing._id, { testerUserId: tester.user._id, updatedAt: Date.now() });
      if (existing.status === "active") return { status: "active", installationId: existing.installationId };
      if (existing.status !== "pending") throw new Error(`Installation is ${existing.status}; re-register with a new installationId`);
      await ctx.db.patch(existing._id, { proofChallenge: challenge, proofChallengeExpiresAt: now + DOGFOOD_CHALLENGE_MS, updatedAt: now });
      return { status: "pending", installationId: existing.installationId, challenge };
    }
    await ctx.db.insert("dogfoodInstallations", {
      userId: app.userId, testerUserId: tester.user._id, appId: args.appId, installationId: args.installationId,
      registrationSlot: args.registrationSlot, publicKey: args.publicKey,
      platform: args.platform.slice(0, 32), label: args.label?.trim().slice(0, 80),
      status: "pending", proofChallenge: challenge,
      proofChallengeExpiresAt: now + DOGFOOD_CHALLENGE_MS,
      sessionVersion: 0, createdAt: now, updatedAt: now,
    });
    return { status: "pending", installationId: args.installationId, challenge };
  },
});

export const proveDogfoodEnrollment = mutation({
  args: { appId: v.string(), installationId: v.string(), signature: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId).eq("installationId", args.installationId)).unique();
    if (!row || row.status !== "pending") throw new Error("Pending installation not found");
    if (row.proofChallengeExpiresAt < Date.now()) throw new Error("Enrollment challenge expired");
    const valid = await verifyDogfoodSignature(row.publicKey, args.signature,
      dogfoodEnrollmentMessage(row.appId, row.installationId, row.proofChallenge));
    if (!valid) throw new Error("Invalid installation proof");
    const now = Date.now();
    await ctx.db.patch(row._id, { proofVerifiedAt: now, updatedAt: now });
    return { status: "pending", proofVerified: true };
  },
});

export const dogfoodInstallationStatus = query({
  args: { appId: v.string(), installationId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId).eq("installationId", args.installationId)).unique();
    if (!row) return null;
    return { status: row.status, proofVerified: !!row.proofVerifiedAt, approvedAt: row.approvedAt };
  },
});

export const listDogfoodInstallations = query({
  args: { sessionTokenHash: v.string(), appId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) return [];
    const rows = args.appId
      ? await ctx.db.query("dogfoodInstallations").withIndex("by_user_app", (q) => q.eq("userId", session.user._id).eq("appId", args.appId!)).collect()
      : await ctx.db.query("dogfoodInstallations").withIndex("by_user", (q) => q.eq("userId", session.user._id)).collect();
    return await Promise.all(rows.map(async ({ proofChallenge: _proof, sessionChallenge: _session, ...row }) => {
      const tester = row.testerUserId ? await ctx.db.get(row.testerUserId) : null;
      return {
        ...row,
        tester: tester ? { name: tester.fullName, email: tester.email } : undefined,
      };
    }));
  },
});

export const setDogfoodInstallationStatus = mutation({
  args: {
    sessionTokenHash: v.string(), installationDocId: v.id("dogfoodInstallations"),
    action: v.union(v.literal("approve"), v.literal("cancel"), v.literal("revoke")),
    controlDeviceId: v.optional(v.string()), signedAt: v.optional(v.number()), signature: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.sessionTokenHash);
    if (!session || (session.scope && session.scope !== "full")) throw new Error("Unauthorized");
    const row = await ctx.db.get(args.installationDocId);
    if (!row || row.userId !== session.user._id) throw new Error("Installation not found");
    const now = Date.now();
    let controlDeviceId: string | undefined;
    if (args.controlDeviceId || args.signedAt || args.signature) {
      if (!args.controlDeviceId || !args.signedAt || !args.signature) throw new Error("Complete control device proof is required");
      if (Math.abs(now - args.signedAt) > DOGFOOD_CHALLENGE_MS) throw new Error("Control device action proof expired");
      const devices = await ctx.db.query("dogfoodControlDevices")
        .withIndex("by_user_device", (q) => q.eq("userId", session.user._id).eq("deviceId", args.controlDeviceId!)).collect();
      const device = devices.find((candidate) => candidate.status === "active");
      if (!device) throw new Error("Register this Yaver device before approving Dogfood installations");
      const message = dogfoodControlActionMessage({
        deviceId: args.controlDeviceId,
        installationDocId: String(args.installationDocId),
        action: args.action,
        signedAt: args.signedAt,
      });
      if (!(await verifyDogfoodSignature(device.publicKey, args.signature, message))) throw new Error("Invalid control device action proof");
      controlDeviceId = device.deviceId;
    }
    if (args.action === "approve") {
      if (!dogfoodActionAllowed(row.status, "approve", !!row.proofVerifiedAt)) throw new Error("A verified pending installation is required");
      const app = await ctx.db.query("dogfoodApps").withIndex("by_app", (q) => q.eq("appId", row.appId)).unique();
      const tester = row.testerUserId ? await ctx.db.get(row.testerUserId) : null;
      if (!app || !tester || !(await dogfoodTesterCanUseApp(ctx, app, tester)).allowed) {
        throw new Error("Enable this tester for the app before approving the installation");
      }
      const prior = await ctx.db.query("dogfoodInstallations")
        .withIndex("by_user_app_slot", (q) => q.eq("userId", row.userId).eq("appId", row.appId).eq("registrationSlot", row.registrationSlot)).collect();
      for (const candidate of prior) {
        if (candidate._id !== row._id && candidate.status === "active") {
          await ctx.db.patch(candidate._id, { status: "superseded", supersededBy: row.installationId, revokedAt: now, updatedAt: now });
        }
      }
      await ctx.db.patch(row._id, { status: "active", approvedAt: now, approvedByControlDeviceId: controlDeviceId, updatedAt: now });
      return { status: "active", superseded: prior.filter((item) => item._id !== row._id && item.status === "active").length };
    }
    if (args.action === "cancel") {
      if (!dogfoodActionAllowed(row.status, "cancel", !!row.proofVerifiedAt)) throw new Error("Only pending enrollment can be cancelled");
      await ctx.db.patch(row._id, { status: "cancelled", revokedAt: now, revokedByControlDeviceId: controlDeviceId, updatedAt: now });
      return { status: "cancelled" };
    }
    if (row.status === "revoked" || row.status === "superseded") return { status: row.status };
    if (!dogfoodActionAllowed(row.status, "revoke", !!row.proofVerifiedAt)) throw new Error("Only an active installation can be revoked");
    await ctx.db.patch(row._id, { status: "revoked", revokedAt: now, revokedByControlDeviceId: controlDeviceId, updatedAt: now });
    return { status: "revoked" };
  },
});

export const startDogfoodSessionChallenge = mutation({
  args: { appId: v.string(), installationId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId).eq("installationId", args.installationId)).unique();
    if (!row || row.status !== "active") throw new Error("Installation is not active");
    const app = await ctx.db.query("dogfoodApps").withIndex("by_app", (q) => q.eq("appId", row.appId)).unique();
    const tester = row.testerUserId ? await ctx.db.get(row.testerUserId) : null;
    if (!app || !app.enabled || !tester || !(await dogfoodTesterCanUseApp(ctx, app, tester)).allowed) {
      throw new Error("Dogfood access is no longer enabled for this account");
    }
    const challenge = randomHex(32);
    await ctx.db.patch(row._id, { sessionChallenge: challenge, sessionChallengeExpiresAt: Date.now() + DOGFOOD_CHALLENGE_MS });
    return { challenge };
  },
});

export const activateDogfoodSession = mutation({
  args: { appId: v.string(), installationId: v.string(), signature: v.string(), tokenHash: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("dogfoodInstallations")
      .withIndex("by_app_installation", (q) => q.eq("appId", args.appId).eq("installationId", args.installationId)).unique();
    if (!row || row.status !== "active" || !row.sessionChallenge || !row.sessionChallengeExpiresAt) throw new Error("Session challenge required");
    if (row.sessionChallengeExpiresAt < Date.now()) throw new Error("Session challenge expired");
    const valid = await verifyDogfoodSignature(row.publicKey, args.signature,
      dogfoodSessionMessage(row.appId, row.installationId, row.sessionChallenge));
    if (!valid) throw new Error("Invalid installation proof");
    const app = await ctx.db.query("dogfoodApps").withIndex("by_user_app", (q) => q.eq("userId", row.userId).eq("appId", row.appId)).unique();
    if (!app || !app.enabled) throw new Error("Dogfood is disabled for this app");
    const tester = row.testerUserId ? await ctx.db.get(row.testerUserId) : null;
    if (!tester || !(await dogfoodTesterCanUseApp(ctx, app, tester)).allowed) {
      throw new Error("Dogfood access is no longer enabled for this account");
    }
    const now = Date.now();
    const sessionVersion = row.sessionVersion + 1;
    const expiresAt = now + 24 * 60 * 60 * 1000;
    await ctx.db.insert("sdkTokens", {
      tokenHash: args.tokenHash, userId: row.userId, label: `${app.label} · ${row.label || row.platform}`,
      scopes: app.allowedScopes, sourceSurface: "dogfood-installation",
      targetDeviceId: app.targetDeviceId, allowedProjects: app.projectSlug ? [app.projectSlug] : [],
      dogfoodAppId: row.appId, dogfoodInstallationId: row.installationId,
      dogfoodSessionVersion: sessionVersion, expiresAt, createdAt: now,
    });
    await ctx.db.patch(row._id, {
      sessionVersion, sessionChallenge: undefined, sessionChallengeExpiresAt: undefined,
      lastSeenAt: now, updatedAt: now,
    });
    return { expiresAt, scopes: app.allowedScopes, projectSlug: app.projectSlug, targetDeviceId: app.targetDeviceId };
  },
});

// ── Security Events ─────────────────────────────────────────────────

/**
 * Report a security event (new IP, token rotation, etc.).
 */
export const reportSecurityEvent = mutation({
  args: {
    tokenHash: v.string(), // for auth — can be session or SDK token
    eventType: v.string(),
    details: v.string(),   // JSON blob
  },
  handler: async (ctx, args) => {
    // Validate via session first
    let userId: Id<"users"> | null = null;
    const session = await validateSessionInternal(ctx, args.tokenHash);
    if (session) {
      userId = session.user._id;
    } else {
      // Try SDK token
      const sdkToken = await validateSdkTokenRowInternal(ctx, args.tokenHash);
      if (sdkToken) {
        userId = sdkToken.userId;
      }
    }
    if (!userId) throw new Error("Unauthorized");

    await ctx.db.insert("securityEvents", {
      userId,
      eventType: args.eventType,
      details: args.details,
      read: false,
      createdAt: Date.now(),
    });
  },
});

/**
 * List unread security events for the authenticated user.
 */
export const listSecurityEvents = query({
  args: {
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await validateSessionInternal(ctx, args.tokenHash);
    if (!session) return [];

    return await ctx.db
      .query("securityEvents")
      .withIndex("by_userId", (q) => q.eq("userId", session.user._id))
      .order("desc")
      .take(50);
  },
});

/** Look up a user by email (internal only — used by webhook handlers). */
export const getUserByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    return await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
  },
});

/**
 * Change password for an authenticated email user.
 */
// internal: the check of the CURRENT password lives in the HTTP route. As a
// public function, a token hash alone was enough to set a new password.
export const changePassword = internalMutation({
  args: {
    tokenHash: v.string(),
    newPasswordHash: v.string(),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");

    if (!result.user.passwordHash) {
      throw new Error("This account has no email/password credential");
    }

    await ctx.db.patch(result.user._id, { passwordHash: args.newPasswordHash });
    return { ok: true };
  },
});

/**
 * Add the first email/password credential to the authenticated user's existing
 * account. Used for OAuth-primary users who want a test-friendly password login
 * on the SAME email/account, not a duplicate user row.
 */
// internal for the same reason as changePassword: the length and allowlist
// checks live in the HTTP route.
export const setOwnPassword = internalMutation({
  args: {
    tokenHash: v.string(),
    passwordHash: v.string(),
    // TOTP code, required only when the account has 2FA enabled AND this call
    // REPLACES an existing password (see the step-up reasoning below).
    totp: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await validateSessionInternal(ctx, args.tokenHash);
    if (!result) throw new Error("Unauthorized");
    const email = result.user.email?.trim().toLowerCase();
    if (!email) throw new Error("This account has no email address");

    // ── Why a REPLACE is allowed at all ──────────────────────────────────────
    //
    // This used to throw "already has an email/password credential", which
    // closed a loop with no exit: an account created through Apple/Microsoft/
    // Google OAuth never knew a password, /auth/change-password demands the old
    // one, and so the ONLY route left was a reset email. A signed-in user could
    // not change their own password from inside the product.
    //
    // Requiring the old password only makes sense when the SESSION is weak
    // evidence of identity. It is not: this caller completed a full OAuth
    // handshake with Apple/Microsoft/Google, or already proved the current
    // password. That is equal-or-stronger proof than retyping a secret.
    //
    // ── What replaces it as the security gate ────────────────────────────────
    //
    // Second factor, not prior knowledge. If the account has TOTP enabled, a
    // replace demands a fresh code through the SAME requireFreshTotp used by
    // unlink and account-merge — it fails CLOSED on a misconfigured 2FA account
    // (enabled but seedless) per the 2026-07-13 audit, and consumes a recovery
    // code when one is used.
    //
    // A first-time SET keeps no TOTP requirement: it grants no capability the
    // session does not already have, and gating it would lock 2FA users out of
    // ever adding a password. A REPLACE is different — it can dispossess
    // whoever knew the old one — so it is treated as the destructive action it
    // is, and audited either way.
    const isReplace = !!result.user.passwordHash;
    if (isReplace) {
      await requireFreshTotp(ctx, result.user, args.totp);
    }

    await ctx.db.patch(result.user._id, { passwordHash: args.passwordHash });
    await ensureAuthIdentity(ctx, result.user._id, "email", email, email);
    // Audited on BOTH paths: a silent credential change is indistinguishable
    // from a stolen session doing the same thing.
    await recordAuthSecurityEvent(
      ctx,
      result.user._id,
      isReplace ? "password_replaced" : "password_set",
      { email, viaSession: true, totpChecked: isReplace && !!result.user.totpEnabled },
    );
    return { ok: true, replaced: isReplace };
  },
});

// ── Password Reset ──────────────────────────────────────────────────

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;        // 1 hour
const RESET_DAILY_LIMIT = 5;                       // max resets per email per day
const RESET_COOLDOWN_MS = 60 * 1000;               // 1 min between requests

/**
 * Create a password reset record. Returns tokenHash so the HTTP action
 * can build the reset link with the raw token.
 *
 * Rate-limiting:
 *  - Max 5 requests per email per 24h
 *  - 60s cooldown between consecutive requests
 */
// SECURITY (audit 2026-07-28): internalMutation, NOT mutation. This takes the
// reset `tokenHash` as a CALLER ARGUMENT and binds it to the victim's userId
// with no proof of mailbox control, and resetPassword below then overwrites the
// password and deletes every session that user has. As a public mutation both
// were callable directly against the deployment URL — an anonymous, repeatable,
// permanent account lockout for any email-provider account, and a takeover the
// moment YAVER_EMAIL_PASSWORD_AUTH_ENABLED is turned on (the KDF is in this
// public repo, so a valid newPasswordHash is computed offline).
//
// The three guards in http.ts (requireEmailPasswordAuthEnabled,
// lookupPasswordResetTarget, requireEmailPasswordEmailAllowed) did NOT protect
// this: a direct Convex call never passes through http.ts. That is the general
// lesson — http.ts is one of TWO front doors, and a guard that lives only in a
// route handler is bypassable by function name. Keep the guards there, but the
// function itself must not be reachable from outside.
export const createPasswordReset = internalMutation({
  args: {
    email: v.string(),
    tokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.toLowerCase().trim();

    // Look up user — must be an email provider user
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();

    if (!user || user.provider !== "email") {
      // Return silently — don't reveal whether account exists
      return { ok: true, sent: false };
    }

    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;

    // Fetch recent resets for this email
    const recentResets = await ctx.db
      .query("passwordResets")
      .withIndex("by_email", (q) => q.eq("email", email))
      .collect();

    const resetsToday = recentResets.filter((r) => r.createdAt > dayAgo);

    // Daily limit
    if (resetsToday.length >= RESET_DAILY_LIMIT) {
      return { ok: true, sent: false, rateLimited: true };
    }

    // Cooldown — check the most recent request
    const latest = resetsToday.sort((a, b) => b.createdAt - a.createdAt)[0];
    if (latest && now - latest.createdAt < RESET_COOLDOWN_MS) {
      return { ok: true, sent: false, rateLimited: true };
    }

    // Create the reset record
    await ctx.db.insert("passwordResets", {
      tokenHash: args.tokenHash,
      email,
      userId: user._id,
      expiresAt: now + RESET_TOKEN_TTL_MS,
      createdAt: now,
    });

    return { ok: true, sent: true, userId: user._id, fullName: user.fullName };
  },
});

/**
 * Read the target email for a password reset token before the HTTP action
 * accepts a new password. This lets deployment-level email/password gates
 * apply to reset-token consumption as well as token creation.
 */
export const lookupPasswordResetTarget = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const reset = await ctx.db
      .query("passwordResets")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    if (!reset) return null;
    return {
      email: reset.email,
      usedAt: reset.usedAt,
      expiresAt: reset.expiresAt,
    };
  },
});

/**
 * Validate a password reset token and apply the new password.
 * The token can only be used once.
 */
// SECURITY (audit 2026-07-28): internalMutation — see createPasswordReset above.
// Reachable publicly, this pair was an anonymous account-destruction primitive.
export const resetPassword = internalMutation({
  args: {
    tokenHash: v.string(),
    newPasswordHash: v.string(),
  },
  handler: async (ctx, args) => {
    const reset = await ctx.db
      .query("passwordResets")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();

    if (!reset) {
      throw new Error("INVALID_TOKEN");
    }

    if (reset.usedAt) {
      throw new Error("TOKEN_USED");
    }

    if (reset.expiresAt < Date.now()) {
      throw new Error("TOKEN_EXPIRED");
    }

    // Mark token as used
    await ctx.db.patch(reset._id, { usedAt: Date.now() });

    // Update the user's password
    await ctx.db.patch(reset.userId, { passwordHash: args.newPasswordHash });

    // Invalidate all existing sessions for this user (force re-login)
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_userId", (q) => q.eq("userId", reset.userId))
      .collect();

    for (const session of sessions) {
      await ctx.db.delete(session._id);
    }

    return { ok: true };
  },
});
