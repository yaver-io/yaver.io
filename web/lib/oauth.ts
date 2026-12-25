import crypto from "crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { safeSitePath } from "./signInNext.ts";
import { provenEmail } from "./oauthEmail.ts";

export type OAuthProvider =
  | "google"
  | "microsoft"
  | "apple"
  | "github"
  | "gitlab";

type ProviderConfig = {
  authUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  emailUrl?: string;
  jwksUrl?: string;
  issuer?: string;
  clientId: string;
  clientSecret: string;
  scope: string;
};

function envOr(defaultValue: string, envName: string): string {
  const value = process.env[envName];
  return value && value.trim() ? value.trim() : defaultValue;
}

function getBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_BASE_URL) return process.env.NEXT_PUBLIC_BASE_URL;
  return "http://localhost:3000";
}

export function getCallbackUrl(provider: OAuthProvider): string {
  return `${getBaseUrl()}/api/auth/oauth/${provider}/callback`;
}

function getProviderConfig(provider: OAuthProvider): ProviderConfig {
  switch (provider) {
    case "google":
      return {
        authUrl: envOr("https://accounts.google.com/o/oauth2/v2/auth", "OAUTH_GOOGLE_AUTH_URL"),
        tokenUrl: envOr("https://oauth2.googleapis.com/token", "OAUTH_GOOGLE_TOKEN_URL"),
        userInfoUrl: envOr("https://www.googleapis.com/oauth2/v2/userinfo", "OAUTH_GOOGLE_USERINFO_URL"),
        clientId: process.env.OAUTH_GOOGLE_CLIENT_ID || "",
        clientSecret: process.env.OAUTH_GOOGLE_CLIENT_SECRET || "",
        scope: "openid email profile",
      };
    case "microsoft":
      return {
        authUrl: envOr(
          `https://login.microsoftonline.com/${process.env.OAUTH_MICROSOFT_TENANT_ID || "common"}/oauth2/v2.0/authorize`,
          "OAUTH_MICROSOFT_AUTH_URL",
        ),
        tokenUrl: envOr(
          `https://login.microsoftonline.com/${process.env.OAUTH_MICROSOFT_TENANT_ID || "common"}/oauth2/v2.0/token`,
          "OAUTH_MICROSOFT_TOKEN_URL",
        ),
        userInfoUrl: envOr("https://graph.microsoft.com/v1.0/me", "OAUTH_MICROSOFT_USERINFO_URL"),
        jwksUrl: envOr(
          `https://login.microsoftonline.com/${process.env.OAUTH_MICROSOFT_TENANT_ID || "common"}/discovery/v2.0/keys`,
          "OAUTH_MICROSOFT_JWKS_URL",
        ),
        issuer: process.env.OAUTH_MICROSOFT_ISSUER || undefined,
        clientId: process.env.OAUTH_MICROSOFT_CLIENT_ID || "",
        clientSecret: process.env.OAUTH_MICROSOFT_CLIENT_SECRET || "",
        scope: "openid email profile",
      };
    case "apple":
      return {
        authUrl: envOr("https://appleid.apple.com/auth/authorize", "OAUTH_APPLE_AUTH_URL"),
        tokenUrl: envOr("https://appleid.apple.com/auth/token", "OAUTH_APPLE_TOKEN_URL"),
        userInfoUrl: "",
        jwksUrl: envOr("https://appleid.apple.com/auth/keys", "OAUTH_APPLE_JWKS_URL"),
        issuer: "https://appleid.apple.com",
        clientId: process.env.OAUTH_APPLE_CLIENT_ID || "",
        clientSecret: process.env.OAUTH_APPLE_CLIENT_SECRET || "",
        scope: "name email",
      };
    case "github":
      return {
        authUrl: envOr("https://github.com/login/oauth/authorize", "OAUTH_GITHUB_AUTH_URL"),
        tokenUrl: envOr("https://github.com/login/oauth/access_token", "OAUTH_GITHUB_TOKEN_URL"),
        userInfoUrl: envOr("https://api.github.com/user", "OAUTH_GITHUB_USERINFO_URL"),
        emailUrl: envOr("https://api.github.com/user/emails", "OAUTH_GITHUB_EMAILS_URL"),
        clientId: process.env.OAUTH_GITHUB_CLIENT_ID || "",
        clientSecret: process.env.OAUTH_GITHUB_CLIENT_SECRET || "",
        scope: "read:user user:email",
      };
    case "gitlab":
      return {
        authUrl: envOr("https://gitlab.com/oauth/authorize", "OAUTH_GITLAB_AUTH_URL"),
        tokenUrl: envOr("https://gitlab.com/oauth/token", "OAUTH_GITLAB_TOKEN_URL"),
        userInfoUrl: envOr("https://gitlab.com/oauth/userinfo", "OAUTH_GITLAB_USERINFO_URL"),
        clientId: process.env.OAUTH_GITLAB_CLIENT_ID || "",
        clientSecret: process.env.OAUTH_GITLAB_CLIENT_SECRET || "",
        scope: "openid profile email",
      };
    default:
      throw new Error(`Unknown OAuth provider: ${provider}`);
  }
}

export function isProviderConfigured(provider: OAuthProvider): boolean {
  const config = getProviderConfig(provider);
  return !!(config.clientId && config.clientSecret);
}

type OAuthState = {
  client?: string;
  returnTo?: string;
  intent?: "signin" | "link";
  linkToken?: string;
  openerOrigin?: string;
  /** One-time code of Yaver waiting on this computer (lib/desktopHandoff.ts). */
  desktopState?: string;
  iat?: number;
};

const OAUTH_STATE_MAX_AGE_MS = 30 * 60 * 1000;

export function sanitizeReturnTo(value?: string | null): string | undefined {
  // Only a path on this site; the rules and their test live in signInNext.ts.
  return safeSitePath(value);
}

export function sanitizeOpenerOrigin(value?: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    const origin = url.origin;
    if (!isAllowedSdkOpenerOrigin(origin)) return undefined;
    return origin;
  } catch {
    return undefined;
  }
}

export function encodeOAuthState(state: OAuthState): string {
  const payload = Buffer.from(
    JSON.stringify({ ...state, iat: Date.now() })
  ).toString("base64url");
  return `${payload}.${signOAuthState(payload)}`;
}

export function decodeOAuthState(encoded: string): OAuthState {
  const parts = encoded.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Invalid OAuth state.");
  }
  const [payload, signature] = parts;
  const expected = signOAuthState(payload);
  const receivedBuf = Buffer.from(signature, "base64url");
  const expectedBuf = Buffer.from(expected, "base64url");
  if (
    receivedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(receivedBuf, expectedBuf)
  ) {
    throw new Error("Invalid OAuth state signature.");
  }

  const state = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as OAuthState;
  if (!state.iat || Date.now() - state.iat > OAUTH_STATE_MAX_AGE_MS || state.iat > Date.now() + 60_000) {
    throw new Error("OAuth state expired.");
  }
  return state;
}

function signOAuthState(payload: string): string {
  return crypto.createHmac("sha256", oauthStateSecret()).update(payload).digest("base64url");
}

function oauthStateSecret(): string {
  const explicit = process.env.OAUTH_STATE_SECRET?.trim();
  if (explicit) return explicit;
  const material = [
    process.env.OAUTH_GOOGLE_CLIENT_SECRET,
    process.env.OAUTH_MICROSOFT_CLIENT_SECRET,
    process.env.OAUTH_APPLE_CLIENT_SECRET,
    process.env.OAUTH_GITHUB_CLIENT_SECRET,
    process.env.OAUTH_GITLAB_CLIENT_SECRET,
    process.env.NEXT_PUBLIC_BASE_URL,
  ].filter((value): value is string => !!value && value.trim().length > 0).join("|");
  if (!material) throw new Error("OAUTH_STATE_SECRET is required for OAuth state signing.");
  return material;
}

function isAllowedSdkOpenerOrigin(origin: string): boolean {
  const allowed = [
    process.env.YAVER_SDK_ALLOWED_ORIGINS,
    process.env.NEXT_PUBLIC_YAVER_SDK_ALLOWED_ORIGINS,
  ]
    .flatMap((value) => (value || "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);

  try {
    allowed.push(new URL(getBaseUrl()).origin);
  } catch {
    // Ignore malformed deployment base URLs here; callback URL generation will fail separately.
  }

  if (allowed.some((pattern) => sdkOriginMatches(pattern, origin))) return true;
  if (process.env.NODE_ENV !== "production" && isLocalDevOrigin(origin)) return true;
  return false;
}

function sdkOriginMatches(pattern: string, origin: string): boolean {
  try {
    const target = new URL(origin);
    if (!pattern.includes("*")) {
      return new URL(pattern).origin === target.origin;
    }
    if (!pattern.startsWith("http://*.") && !pattern.startsWith("https://*.")) {
      return false;
    }
    const scheme = pattern.startsWith("https://*.") ? "https:" : "http:";
    const suffix = pattern.slice(pattern.indexOf("*.") + 1).replace(/\/.*$/, "").toLowerCase();
    return target.protocol === scheme && target.hostname.toLowerCase().endsWith(suffix);
  } catch {
    return false;
  }
}

function isLocalDevOrigin(origin: string): boolean {
  try {
    const { hostname, protocol } = new URL(origin);
    if (protocol !== "http:" && protocol !== "https:") return false;
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function buildAuthorizationUrl(provider: OAuthProvider, state: string): string {
  const config = getProviderConfig(provider);
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: getCallbackUrl(provider),
    response_type: "code",
    scope: config.scope,
    state,
  });

  if (provider === "google") {
    params.set("access_type", "offline");
    params.set("prompt", "select_account");
  }

  if (provider === "microsoft") {
    params.set("response_mode", "query");
    params.set("prompt", "select_account");
  }

  if (provider === "apple") {
    params.set("response_mode", "form_post");
  }

  return `${config.authUrl}?${params.toString()}`;
}

type OAuthTokens = {
  access_token: string;
  id_token?: string;
  token_type: string;
};

export async function exchangeCodeForTokens(
  provider: OAuthProvider,
  code: string
): Promise<OAuthTokens> {
  const config = getProviderConfig(provider);
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: getCallbackUrl(provider),
  });

  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Token exchange failed: ${text}`);
  }

  return await res.json();
}

export type OAuthUserInfo = {
  email: string;
  /** Always true: an address the provider did not prove is refused, never returned. */
  emailProven: true;
  name?: string;
  providerId: string;
  avatarUrl?: string;
  username?: string;
};

async function verifyProviderIdToken(
  provider: OAuthProvider,
  idToken: string,
): Promise<Record<string, unknown>> {
  const config = getProviderConfig(provider);
  if (!config.jwksUrl) throw new Error(`${provider} JWKS URL is not configured`);
  if (!config.clientId) throw new Error(`${provider} OAuth client ID is not configured`);

  const { payload } = await jwtVerify(
    idToken,
    createRemoteJWKSet(new URL(config.jwksUrl)),
    {
      audience: config.clientId,
      ...(config.issuer ? { issuer: config.issuer } : {}),
    },
  );
  return payload as Record<string, unknown>;
}

// Only an address the provider PROVED is ever returned (lib/oauthEmail.ts,
// audit item O9). An unproven address stops the sign-in with a plain sentence;
// it is never passed on. `emailProven` is therefore always true here: the
// backend has no field for it yet, so the refusal is the guard.
function requireProven(provider: OAuthProvider, claims: Record<string, unknown>, githubEmails?: unknown): string {
  const decided = provenEmail(provider, claims, githubEmails);
  if (!decided.proven) throw new Error(decided.reason);
  return decided.email;
}

const PROVIDER_TIMEOUT_MS = 15_000;

export async function getUserInfo(
  provider: OAuthProvider,
  tokens: OAuthTokens
): Promise<OAuthUserInfo> {
  if (provider === "apple") {
    if (!tokens.id_token) throw new Error("Apple did not return id_token");
    const payload = await verifyProviderIdToken(provider, tokens.id_token);
    return {
      email: requireProven(provider, payload),
      emailProven: true,
      name: undefined,
      providerId: payload.sub as string,
    };
  }

  if (provider === "microsoft") {
    if (!tokens.id_token) throw new Error("Microsoft did not return id_token");
    const payload = await verifyProviderIdToken(provider, tokens.id_token);
    return {
      email: requireProven(provider, payload),
      emailProven: true,
      name: payload.name as string | undefined,
      providerId: payload.sub as string,
    };
  }

  const config = getProviderConfig(provider);
  const res = await fetch(config.userInfoUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: "application/json",
      "User-Agent": "Yaver OAuth",
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`UserInfo request failed: ${await res.text()}`);
  }

  const data = await res.json();

  if (provider === "google") {
    return {
      email: requireProven(provider, data),
      emailProven: true,
      name: data.name,
      providerId: data.id,
      avatarUrl: data.picture,
    };
  }

  if (provider === "github") {
    // The profile's own address proves nothing; always ask the e-mail list.
    const emailsRes = await fetch(config.emailUrl || "https://api.github.com/user/emails", {
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        Accept: "application/json",
        "User-Agent": "Yaver OAuth",
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!emailsRes.ok) {
      throw new Error(`GitHub email request failed: ${await emailsRes.text()}`);
    }
    const emails = await emailsRes.json();
    return {
      email: requireProven(provider, data, emails),
      emailProven: true,
      name: data.name || data.login,
      providerId: String(data.id),
      avatarUrl: data.avatar_url,
      username: data.login,
    };
  }

  if (provider === "gitlab") {
    return {
      email: requireProven(provider, data),
      emailProven: true,
      name: data.name || data.nickname || data.preferred_username,
      providerId: String(data.sub),
      avatarUrl: data.picture,
      username: data.preferred_username || data.nickname,
    };
  }

  throw new Error(`Unknown provider: ${provider}`);
}
