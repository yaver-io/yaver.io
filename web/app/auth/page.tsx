"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { CONVEX_URL } from "@/lib/constants";
import { SIGNED_IN_HOME, signInDestination } from "@/lib/signInNext";
import { DESKTOP_OLD_PROGRAM, DESKTOP_STATE_PARAM, desktopState, sendDesktopHandoff } from "@/lib/desktopHandoff";
import {
  normalizePrivateVpsUrl,
  privateVpsUrlFromQr,
  PRIVATE_VPS_STORAGE_KEY,
  storedPrivateVpsUrl,
} from "@/lib/privateVps";

function PrivateVpsBeforeAuth() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const value = storedPrivateVpsUrl();
    setActive(value);
    setDraft(value || "");
  }, []);

  const save = (value: string | null) => {
    if (value) localStorage.setItem(PRIVATE_VPS_STORAGE_KEY, value);
    else localStorage.removeItem(PRIVATE_VPS_STORAGE_KEY);
    // CONVEX_URL is intentionally process-stable. Reloading prevents one auth
    // attempt from mixing hosted and private requests.
    window.location.reload();
  };

  const scanImage = async (file?: File) => {
    if (!file) return;
    setMessage(null);
    try {
      const Detector = (globalThis as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => { detect(source: ImageBitmap): Promise<Array<{ rawValue?: string }>> } }).BarcodeDetector;
      if (!Detector) throw new Error("QR scanning isn't available in this browser. Enter the URL manually.");
      const bitmap = await createImageBitmap(file);
      const rows = await new Detector({ formats: ["qr_code"] }).detect(bitmap);
      bitmap.close();
      const parsed = privateVpsUrlFromQr(rows[0]?.rawValue || "");
      if (!parsed) throw new Error("That image doesn't contain a valid private VPS URL.");
      setDraft(parsed);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Couldn't scan that QR image.");
    }
  };

  return (
    <div className="mb-5 rounded-xl border border-brand/40 bg-brand-soft p-3 text-left" data-testid="private-vps-before-auth">
      <button type="button" className="flex w-full items-center justify-between gap-3" onClick={() => setOpen((value) => !value)}>
        <span>
          <span className="block text-xs font-semibold uppercase tracking-wider text-brand-soft-fg">Server</span>
          <span className="mt-1 block max-w-[280px] truncate text-xs text-surface-400">{active || "Yaver hosted"}</span>
        </span>
        <span className="text-sm text-surface-500" aria-hidden>{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="mt-3 border-t border-brand/40 pt-3">
          <p className="text-xs leading-5 text-surface-400">
            Choose the control plane before passkey, SSO, OAuth, or email sign-in. The URL stays in this browser; account passwords are never stored with it or sent through Yaver&apos;s Cloudflare worker.
          </p>
          <div className="mt-3 flex gap-2">
            <label className="cursor-pointer rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand/90">
              Scan QR
              <input className="sr-only" type="file" accept="image/*" capture="environment" onChange={(event) => void scanImage(event.target.files?.[0])} />
            </label>
            <input
              aria-label="Private VPS URL before sign in"
              type="url"
              value={draft}
              onChange={(event) => { setDraft(event.target.value); setMessage(null); }}
              placeholder="https://vps.example.com"
              className="min-w-0 flex-1 rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-surface-100 placeholder-surface-600"
            />
          </div>
          {message && <p role="alert" className="mt-2 text-xs text-red-400">{message}</p>}
          <div className="mt-3 flex gap-3 text-xs font-semibold">
            <button type="button" className="text-brand-soft-fg disabled:opacity-40" disabled={!draft.trim()} onClick={() => {
              const normalized = normalizePrivateVpsUrl(draft);
              if (!normalized) { setMessage("Enter an HTTPS URL without credentials, query text, or a fragment."); return; }
              save(normalized);
            }}>Use this VPS</button>
            {active && <button type="button" className="text-red-400" onClick={() => save(null)}>Use hosted</button>}
          </div>
          <p className="mt-2 text-[10px] leading-4 text-surface-600">
            A self-hosted OAuth provider must be configured on that VPS. The browser goes directly to its OAuth route; Cloudflare does not proxy the password or private session.
          </p>
        </div>
      )}
    </div>
  );
}

// Server error bodies for these endpoints are sometimes a short plain-text
// message ("invalid challenge") and sometimes a full HTML 500 page or a JSON
// blob. Only surface the raw text when it's short and clearly a human-readable
// sentence; otherwise fall back to a friendly default so we never dump HTML or
// stack traces at the user.
function safeServerMessage(raw: string, fallback: string): string {
  const text = (raw || "").trim();
  if (!text) return fallback;
  if (text.length > 160) return fallback;
  if (/[<>{}]|<!doctype|<html/i.test(text)) return fallback;
  if (/\n/.test(text)) return fallback;
  return text;
}

// Map known OAuth/sign-in error codes (arriving as ?error=…) to friendly
// copy. Unknown values fall back to a generic message rather than echoing a
// raw code verbatim.
const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Sign-in was cancelled.",
  oauth_failed: "Sign-in failed. Please try again.",
  oauth_error: "Sign-in failed. Please try again.",
  invalid_state: "Your sign-in session expired. Please try again.",
  state_mismatch: "Your sign-in session expired. Please try again.",
  email_in_use: "That email is already linked to another account.",
  email_exists: "An account with that email already exists. Sign in with your existing method.",
  no_email: "We couldn't read an email from that provider. Try a different sign-in method.",
  server_error: "Something went wrong on our end. Please try again.",
  link_failed: "We couldn't link that account. Please try again.",
};

function friendlyOAuthError(code: string | null): string | null {
  if (!code) return null;
  return OAUTH_ERROR_MESSAGES[code.toLowerCase()] || "Sign-in failed. Please try again.";
}

function AuthContent() {
  const params = useSearchParams();
  const error = params.get("error");
  const client = params.get("client") || "web";
  const isSdkPopup = client === "sdk";
  // Yaver on this computer puts its own one-time code on this address; the
  // sign-in is handed back in a POST body with it (lib/desktopHandoff.ts).
  const dstate = desktopState(params.get(DESKTOP_STATE_PARAM));
  const desktopBlocked = client === "desktop" && !dstate;
  // Pages send their own path as `return`; older ones as `next`. Both are read,
  // and only a path on this site is accepted (lib/signInNext.ts).
  const returnUrl = signInDestination(params);
  const isDeviceAuth = !!returnUrl && returnUrl.startsWith("/auth/device");
  const pendingDeviceCode = isDeviceAuth ? new URLSearchParams(returnUrl.split("?")[1] || "").get("code") : null;

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rePassword, setRePassword] = useState("");
  // Optional means opt-in: new accounts are not diverted into enrollment
  // unless the user explicitly checks the box.
  const [setup2faAfterSignup, setSetup2faAfterSignup] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [emailPasswordEnabled, setEmailPasswordEnabled] = useState(false);
  // Hide the passkey button on browsers that don't speak WebAuthn (very
  // old / privacy-mode locked configs). Existing OAuth + email flows are
  // unaffected — passkey is purely additive.
  const [passkeySupported, setPasskeySupported] = useState(false);
  useEffect(() => {
    setPasskeySupported(browserSupportsWebAuthn());
  }, []);

  useEffect(() => {
    fetch(`${CONVEX_URL}/auth/config`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setEmailPasswordEnabled(json?.emailPasswordEnabled === true))
      .catch(() => setEmailPasswordEnabled(false));
  }, []);

  // OIDC: render the company-SSO button only when the deployment has
  // an OIDC config saved AND enabled. Solo-dev deployments see
  // {enabled:false} and the button never appears.
  const [oidcInfo, setOidcInfo] = useState<{ enabled: boolean; label?: string } | null>(null);
  useEffect(() => {
    fetch(`${CONVEX_URL}/auth/oidc/info`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setOidcInfo(json ?? { enabled: false }))
      .catch(() => setOidcInfo({ enabled: false }));
  }, []);
  const handleOidc = () => {
    const sp = new URLSearchParams();
    if (returnUrl) sp.set("return_to", returnUrl);
    const qs = sp.toString();
    window.location.href = `${CONVEX_URL}/auth/oidc/start${qs ? `?${qs}` : ""}`;
  };

  // OIDC callback consumer — when the IdP roundtrip lands back at
  // /auth#token=…&provider=oidc, persist the token and follow the
  // standard post-auth redirect. Hash-based so the token never hits
  // server logs / browser history.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash || "";
    if (!hash.startsWith("#")) return;
    const fragment = new URLSearchParams(hash.slice(1));
    const token = fragment.get("token");
    const provider = fragment.get("provider");
    if (!token || provider !== "oidc") return;
    // Wipe the hash so a refresh doesn't try to re-consume.
    history.replaceState(null, "", window.location.pathname + window.location.search);
    localStorage.setItem("yaver_auth_token", token);
    document.cookie = `yaver_auth_token=${token}; path=/; max-age=${60 * 60 * 24 * 30}; secure; samesite=lax`;
    redirectAfterAuth(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const redirectAfterAuth = async (token: string) => {
    if (client === "desktop") {
      const problem = sendDesktopHandoff(document, token, dstate);
      if (problem) setFormError(problem);
      return;
    }

    if (returnUrl) {
      window.location.href = returnUrl;
      return;
    }

    // Everybody lands on My PCs. With no box yet, that page says how to add one.
    window.location.href = SIGNED_IN_HOME;
  };

  const handlePasskeyLogin = async () => {
    setFormError(null);
    setPasskeyLoading(true);
    try {
      // 0. Preflight when the email field is filled — browsers fold
      //    "no credentials" into the same NotAllowedError as "user
      //    cancelled", so without this check the user sees the sheet
      //    auto-dismiss with no actionable feedback. Skip the preflight
      //    when no email was typed (true discoverable-credentials flow,
      //    user expects the picker to enumerate).
      if (email.trim()) {
        try {
          const probeRes = await fetch(
            `${CONVEX_URL}/auth/passkey/check?email=${encodeURIComponent(email.trim().toLowerCase())}`,
          );
          if (probeRes.ok) {
            const probe = (await probeRes.json()) as {
              hasPasskey: boolean;
              emailRegistered: boolean;
            };
            if (probe.emailRegistered && !probe.hasPasskey) {
              setFormError(
                "No passkey on this account yet. Sign in with an OAuth provider or email below, then add a passkey from Settings.",
              );
              setPasskeyLoading(false);
              return;
            }
            if (!probe.emailRegistered) {
              setFormError(
                "No account for that email. Sign up first with email/OAuth.",
              );
              setPasskeyLoading(false);
              return;
            }
          }
        } catch {
          // Network blip on the preflight — fall through to the live
          // sheet rather than block sign-in on a non-critical probe.
        }
      }

      // 1. Pull a fresh challenge from the backend.
      const startRes = await fetch(`${CONVEX_URL}/auth/passkey/login/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!startRes.ok) {
        const text = await startRes.text();
        setFormError(safeServerMessage(text, "Could not start passkey sign-in. Please try again."));
        setPasskeyLoading(false);
        return;
      }
      const { options } = await startRes.json();

      // 2. Have the browser sign the challenge with whichever passkey
      //    the user picks (or the auto-fill credential they already
      //    chose). Distinguish "user cancelled the sheet" (slow dismiss,
      //    > 800 ms) from "no credentials found / browser auto-dismissed"
      //    (fast dismiss, < 800 ms) — both surface as NotAllowedError.
      let asseResp;
      const sheetStartedAt = Date.now();
      try {
        asseResp = await startAuthentication({ optionsJSON: options });
      } catch (err: any) {
        const looksLikeCancel =
          err?.name === "NotAllowedError" || err?.name === "AbortError";
        const elapsed = Date.now() - sheetStartedAt;
        if (looksLikeCancel) {
          if (elapsed < 800) {
            setFormError(
              "No passkey found on this browser. Sign in with an OAuth provider or email below, then add a passkey from Settings.",
            );
          }
          setPasskeyLoading(false);
          return;
        }
        setFormError(err?.message || "Passkey sign-in failed.");
        setPasskeyLoading(false);
        return;
      }

      // 3. Verify the assertion server-side; on success a session token
      //    drops out, identical shape to /auth/login.
      const finishRes = await fetch(`${CONVEX_URL}/auth/passkey/login/finish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response: asseResp }),
      });
      if (!finishRes.ok) {
        const text = await finishRes.text();
        setFormError(safeServerMessage(text, "Passkey verification failed. Use email or OAuth instead."));
        setPasskeyLoading(false);
        return;
      }
      const data = await finishRes.json();
      if (data.requires2fa && data.pendingToken) {
        const totpUrl = `/auth/totp?pendingToken=${encodeURIComponent(data.pendingToken)}&client=${encodeURIComponent(client)}${dstate ? `&${DESKTOP_STATE_PARAM}=${dstate}` : ""}`;
        window.location.href = returnUrl
          ? `${totpUrl}&return=${encodeURIComponent(returnUrl)}`
          : totpUrl;
        return;
      }
      const token = data?.token;
      if (!token) {
        setFormError("No token received from server.");
        setPasskeyLoading(false);
        return;
      }
      localStorage.setItem("yaver_auth_token", token);
      document.cookie = `yaver_auth_token=${token}; path=/; max-age=${60 * 60 * 24 * 30}; secure; samesite=lax`;
      await redirectAfterAuth(token);
    } catch {
      setFormError("Network error. Please try again.");
      setPasskeyLoading(false);
    }
  };

  const handlePasskeySignup = async () => {
    setFormError(null);
    if (!email.trim() || !email.includes("@")) {
      setFormError("Enter your email first.");
      return;
    }
    setPasskeyLoading(true);
    try {
      // 1. Start signup — server checks email is unused, returns
      //    options. EMAIL_EXISTS branches into a helpful redirect to
      //    sign-in instead of silent failure mid-Touch-ID.
      const startRes = await fetch(`${CONVEX_URL}/auth/passkey/signup/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, fullName }),
      });
      if (!startRes.ok) {
        const text = await startRes.text();
        setFormError(safeServerMessage(text, "Could not start passkey sign-up. Please try again."));
        setPasskeyLoading(false);
        return;
      }
      const startData = await startRes.json();
      if (startData?.ok === false) {
        if (startData.error === "EMAIL_EXISTS") {
          // Mirror mobile: route the user to their existing sign-in
          // method when we have one. If the existing user has OAuth
          // providers, naming them explicitly turns this from a
          // dead-end into a one-tap link.
          const oauthProviders = Array.isArray(startData.providers)
            ? (startData.providers as string[]).filter((p) =>
                ["google", "microsoft", "apple", "github", "gitlab"].includes(p),
              )
            : [];
          if (startData.hasPasskey) {
            setFormError(
              "An account with that email already exists. Use 'Sign in with passkey' instead.",
            );
          } else if (oauthProviders.length > 0) {
            const labels = oauthProviders
              .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
              .join(" / ");
            setFormError(
              `An account with that email already exists. Sign in with ${labels} below — your passkey will be added to that account automatically.`,
            );
          } else {
            setFormError(
              "An account with that email already exists. Sign in with your existing method, then add a passkey from settings.",
            );
          }
        } else if (startData.error === "INVALID_EMAIL") {
          setFormError("Email looks invalid.");
        } else {
          setFormError("Could not start passkey sign-up.");
        }
        setPasskeyLoading(false);
        return;
      }

      // 2. Browser produces an attestation. Cancellation is the most
      //    common "error" — treat it silently.
      let attResp;
      try {
        attResp = await startRegistration({ optionsJSON: startData.options });
      } catch (err: any) {
        if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
          setPasskeyLoading(false);
          return;
        }
        setFormError(err?.message || "Passkey sign-up cancelled.");
        setPasskeyLoading(false);
        return;
      }

      // 3. Verify on the server; success creates the user atomically
      //    and mints a session token (same shape as login).
      const finishRes = await fetch(`${CONVEX_URL}/auth/passkey/signup/finish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, fullName, response: attResp }),
      });
      if (!finishRes.ok) {
        const text = await finishRes.text();
        setFormError(safeServerMessage(text, "Passkey sign-up failed. Please try again."));
        setPasskeyLoading(false);
        return;
      }
      const data = await finishRes.json();
      const token = data?.token;
      if (!token) {
        setFormError("No token received from server.");
        setPasskeyLoading(false);
        return;
      }
      localStorage.setItem("yaver_auth_token", token);
      document.cookie = `yaver_auth_token=${token}; path=/; max-age=${60 * 60 * 24 * 30}; secure; samesite=lax`;
      await redirectAfterAuth(token);
    } catch {
      setFormError("Network error. Please try again.");
      setPasskeyLoading(false);
    }
  };

  const handleOAuth = (provider: "google" | "microsoft" | "apple" | "github" | "gitlab") => {
    if (desktopBlocked) {
      setFormError(DESKTOP_OLD_PROGRAM);
      return;
    }
    const qs = new URLSearchParams({ client });
    if (dstate) qs.set(DESKTOP_STATE_PARAM, dstate);
    if (returnUrl) {
      qs.set("return", returnUrl);
    }
    const privateBase = storedPrivateVpsUrl();
    window.location.href = `${privateBase || ""}/api/auth/oauth/${provider}?${qs.toString()}`;
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!emailPasswordEnabled) {
      setFormError("Email/password sign-in is disabled on this deployment.");
      return;
    }

    if (mode === "signup" && password !== rePassword) {
      setFormError("Passwords do not match.");
      return;
    }

    if (password.length < 8) {
      setFormError("Password must be at least 8 characters.");
      return;
    }

    setLoading(true);

    try {
      const endpoint = mode === "signup" ? "/auth/signup" : "/auth/login";
      const body: Record<string, string> = { email, password };
      if (mode === "signup") {
        body.fullName = fullName;
      }

      const res = await fetch(`${CONVEX_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const text = await res.text();
        // EMAIL_EXISTS on signup → fetch the provider list and route the
        // user to "Continue with their existing OAuth" instead of dead-
        // ending. The backend auto-links the new identity by verified
        // email so they land on the same account.
        if (mode === "signup" && text.includes("EMAIL_EXISTS") && email.trim()) {
          try {
            const probeRes = await fetch(
              `${CONVEX_URL}/auth/email-providers?email=${encodeURIComponent(email.trim().toLowerCase())}`,
            );
            if (probeRes.ok) {
              const probe = (await probeRes.json()) as {
                exists: boolean;
                providers: string[];
                hasPasskey: boolean;
              };
              const oauthProviders = (probe.providers || []).filter((p) =>
                ["google", "microsoft", "apple", "github", "gitlab"].includes(p),
              );
              if (oauthProviders.length > 0) {
                const labels = oauthProviders
                  .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
                  .join(" / ");
                setFormError(
                  `An account with that email already exists. Sign in with ${labels} above — it'll be linked automatically.`,
                );
                setLoading(false);
                return;
              }
              if (probe.hasPasskey) {
                setFormError(
                  "An account with that email already exists. Use 'Sign in with passkey' above.",
                );
                setLoading(false);
                return;
              }
            }
          } catch {
            // ignore; fall through to generic error.
          }
        }
        setFormError(text || "Something went wrong. Please try again.");
        setLoading(false);
        return;
      }

      const data = await res.json();

      // 2FA required
      if (data.requires2fa && data.pendingToken) {
        const totpUrl = `/auth/totp?pendingToken=${data.pendingToken}&client=${client}${dstate ? `&${DESKTOP_STATE_PARAM}=${dstate}` : ""}`;
        window.location.href = returnUrl
          ? `${totpUrl}&return=${encodeURIComponent(returnUrl)}`
          : totpUrl;
        return;
      }

      const token = data.token;

      if (!token) {
        setFormError("No token received from server.");
        setLoading(false);
        return;
      }

      // Store token
      localStorage.setItem("yaver_auth_token", token);
      document.cookie = `yaver_auth_token=${token}; path=/; max-age=${60 * 60 * 24 * 30}; secure; samesite=lax`;

      if (mode === "signup" && setup2faAfterSignup && !returnUrl && client === "web") {
        window.location.href = "/dashboard?tab=security&setup2fa=1";
        return;
      }

      await redirectAfterAuth(token);
    } catch {
      setFormError("Network error. Please try again.");
      setLoading(false);
    }
  };

  const displayError = formError || (desktopBlocked ? DESKTOP_OLD_PROGRAM : null) || friendlyOAuthError(error);
  const containerClass = isSdkPopup
    ? "w-full max-w-[380px] rounded-3xl border border-surface-800 bg-surface-950/95 px-6 py-6 shadow-2xl shadow-black/40"
    : "w-full max-w-sm";
  const controlClass = isSdkPopup
    ? "rounded-xl px-4 py-3.5"
    : "rounded-lg px-4 py-3";

  return (
    <div className={`flex items-center justify-center px-6 ${isSdkPopup ? "min-h-screen py-8" : "min-h-screen py-12"}`}>
      <div className={containerClass}>
        <div className={`${isSdkPopup ? "mb-6" : "mb-8"} text-center`}>
          <img
            src="/icon-512.png"
            alt="Yaver Y"
            className={`mx-auto rounded-[22%] ${isSdkPopup ? "h-14 w-14" : "h-20 w-20"}`}
          />
          {isDeviceAuth && (
            <div className="mx-auto mt-6 max-w-sm rounded-2xl border border-brand/40 bg-brand-soft px-4 py-4 text-left">
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-soft-fg ">
                Remote Device Authorization
              </div>
              <p className="mt-2 text-sm text-surface-200">
                You are signing in to authorize a waiting Yaver machine. After login, Yaver returns to the device page and completes the remote sign-in automatically.
              </p>
              {pendingDeviceCode && (
                <div className="mt-4 rounded-xl border border-surface-700 bg-surface-950/70 px-4 py-3 text-center">
                  <div className="text-[11px] uppercase tracking-[0.18em] text-surface-500">Device Code</div>
                  <div className="mt-1 font-mono text-xl font-bold tracking-[0.24em] text-surface-50">
                    {pendingDeviceCode}
                  </div>
                </div>
              )}
            </div>
          )}
          <p className={`mt-3 ${isSdkPopup ? "text-[13px]" : "text-sm"} text-surface-500`}>
            {isSdkPopup
              ? mode === "signin"
                ? "Sign in to connect this browser app to your Yaver machine."
                : "Create a Yaver account for the SDK popup flow."
              : mode === "signin"
                ? isDeviceAuth
                  ? "Sign in to continue authorizing the remote machine"
                  : "Sign in to get started"
                : "Create an account with email"}
          </p>
        </div>

        {!isSdkPopup && <a href="/ssh" className="mb-4 block text-center text-sm text-brand-soft-fg">Use SSH without a Yaver account</a>}
        {displayError && (
          <div className="mb-6 rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
            {displayError}
          </div>
        )}

        <PrivateVpsBeforeAuth />

        <div className="space-y-3">
          {/* Passkey sign-in. Hidden when the browser doesn't support
              WebAuthn or the user is in signup mode (passkey enrollment
              happens after the first sign-in, see /dashboard prompt). */}
          {mode === "signin" && passkeySupported && (
            <button
              onClick={handlePasskeyLogin}
              disabled={passkeyLoading}
              className={`flex w-full items-center justify-center gap-3 border text-sm font-semibold transition-colors disabled:opacity-50 border-brand/40 bg-brand-soft text-brand-soft-fg hover:bg-surface-850      ${controlClass}`}
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                <circle cx="12" cy="16" r="1.5" />
              </svg>
              {passkeyLoading ? "Waiting for passkey..." : "Sign in with passkey"}
            </button>
          )}

          {/* Passkey sign-up. Requires email to be filled in; the form
              field below is the source. EMAIL_EXISTS routes the user
              back to sign-in via an inline hint instead of failing
              silently after Touch ID. */}
          {mode === "signup" && passkeySupported && (
            <button
              onClick={handlePasskeySignup}
              disabled={passkeyLoading || !email.trim()}
              className={`flex w-full items-center justify-center gap-3 border text-sm font-semibold transition-colors disabled:opacity-50 border-brand/40 bg-brand-soft text-brand-soft-fg hover:bg-surface-850      ${controlClass}`}
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                <circle cx="12" cy="16" r="1.5" />
              </svg>
              {passkeyLoading ? "Waiting for passkey..." : "Sign up with passkey"}
            </button>
          )}

          {oidcInfo?.enabled && (
            <button
              onClick={handleOidc}
              className={`flex w-full items-center justify-center gap-3 border border-warning/40 bg-warning-soft text-sm font-semibold text-warning-softFg transition-colors hover:opacity-95 ${controlClass}`}
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              Continue with {oidcInfo.label || "company SSO"}
            </button>
          )}

          <button
            onClick={() => handleOAuth("apple")}
            className={`flex w-full items-center justify-center gap-3 border border-surface-700 bg-surface-900 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:text-surface-50 ${controlClass}`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.48-3.24 0-1.44.62-2.2.44-3.06-.4C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
            </svg>
            Continue with Apple
          </button>

          <button
            onClick={() => handleOAuth("github")}
            className={`flex w-full items-center justify-center gap-3 border border-surface-700 bg-surface-900 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:text-surface-50 ${controlClass}`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 .5C5.65.5.5 5.7.5 12.12c0 5.14 3.3 9.5 7.88 11.03.58.11.79-.25.79-.57 0-.28-.01-1.02-.02-2-3.2.71-3.88-1.57-3.88-1.57-.52-1.35-1.28-1.71-1.28-1.71-1.04-.73.08-.72.08-.72 1.15.08 1.75 1.19 1.75 1.19 1.02 1.77 2.67 1.26 3.32.96.1-.76.4-1.27.73-1.56-2.56-.29-5.26-1.3-5.26-5.77 0-1.27.45-2.31 1.18-3.13-.12-.29-.51-1.47.11-3.06 0 0 .97-.32 3.18 1.2a10.9 10.9 0 0 1 5.8 0c2.2-1.52 3.17-1.2 3.17-1.2.63 1.59.24 2.77.12 3.06.73.82 1.18 1.86 1.18 3.13 0 4.48-2.7 5.48-5.28 5.77.41.36.78 1.08.78 2.18 0 1.58-.02 2.85-.02 3.24 0 .32.2.69.8.57A11.63 11.63 0 0 0 23.5 12.12C23.5 5.7 18.35.5 12 .5z" />
            </svg>
            Continue with GitHub
          </button>

          <button
            onClick={() => handleOAuth("gitlab")}
            className={`flex w-full items-center justify-center gap-3 border border-surface-700 bg-surface-900 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:text-surface-50 ${controlClass}`}
          >
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-orange-500/15 text-[10px] font-semibold text-orange-700 dark:text-orange-300">GL</span>
            Continue with GitLab
          </button>

          <button
            onClick={() => handleOAuth("google")}
            className={`flex w-full items-center justify-center gap-3 border border-surface-700 bg-surface-900 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:text-surface-50 ${controlClass}`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
            </svg>
            Continue with Google
          </button>

          <button
            onClick={() => handleOAuth("microsoft")}
            className={`flex w-full items-center justify-center gap-3 border border-surface-700 bg-surface-900 text-sm font-medium text-surface-200 transition-colors hover:border-surface-600 hover:text-surface-50 ${controlClass}`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24">
              <path fill="#F25022" d="M1 1h10v10H1z" />
              <path fill="#00A4EF" d="M1 13h10v10H1z" />
              <path fill="#7FBA00" d="M13 1h10v10H13z" />
              <path fill="#FFB900" d="M13 13h10v10H13z" />
            </svg>
            Continue with Microsoft
          </button>

        </div>

        {emailPasswordEnabled ? (
          <>
            {/* Divider */}
            <div className={`${isSdkPopup ? "my-5" : "my-6"} flex items-center gap-3`}>
              <div className="h-px flex-1 bg-surface-700" />
              <span className="text-xs text-surface-500">or</span>
              <div className="h-px flex-1 bg-surface-700" />
            </div>

            {/* Email/Password Form */}
            <form onSubmit={handleEmailSubmit} className="space-y-3">
              {mode === "signup" && (
                <input
                  type="text"
                  placeholder="Full name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                  className={`w-full border border-surface-700 bg-surface-900 px-4 py-3 text-sm text-surface-200 placeholder-surface-500 outline-none transition-colors focus:border-surface-500 ${isSdkPopup ? "rounded-xl" : "rounded-lg"}`}
                />
              )}
              <input
                type="email"
                placeholder="Email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className={`w-full border border-surface-700 bg-surface-900 px-4 py-3 text-sm text-surface-200 placeholder-surface-500 outline-none transition-colors focus:border-surface-500 ${isSdkPopup ? "rounded-xl" : "rounded-lg"}`}
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className={`w-full border border-surface-700 bg-surface-900 px-4 py-3 text-sm text-surface-200 placeholder-surface-500 outline-none transition-colors focus:border-surface-500 ${isSdkPopup ? "rounded-xl" : "rounded-lg"}`}
              />
              {mode === "signup" && (
                <input
                  type="password"
                  placeholder="Confirm password"
                  value={rePassword}
                  onChange={(e) => setRePassword(e.target.value)}
                  required
                  className={`w-full border border-surface-700 bg-surface-900 px-4 py-3 text-sm text-surface-200 placeholder-surface-500 outline-none transition-colors focus:border-surface-500 ${isSdkPopup ? "rounded-xl" : "rounded-lg"}`}
                />
              )}
              {mode === "signup" && (
                <label className={`flex items-start gap-3 border border-surface-800 bg-surface-900/70 text-left ${isSdkPopup ? "rounded-xl px-4 py-3" : "rounded-lg px-4 py-3"}`}>
                  <input
                    type="checkbox"
                    checked={setup2faAfterSignup}
                    onChange={(e) => setSetup2faAfterSignup(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-surface-700 bg-surface-950"
                  />
                  <span>
                    <span className="block text-sm font-medium text-surface-200">Set up authenticator 2FA after signup</span>
                    <span className="mt-1 block text-xs leading-5 text-surface-500">
                      Optional. Works with Microsoft Authenticator, Google Authenticator, 1Password, and other TOTP apps.
                    </span>
                  </span>
                </label>
              )}
              <button
                type="submit"
                disabled={loading}
                className={`w-full bg-surface-50 px-4 py-3 text-sm font-medium text-surface-950 transition-colors hover:bg-surface-200 disabled:opacity-50 ${isSdkPopup ? "rounded-xl" : "rounded-lg"}`}
              >
                {loading ? "Please wait..." : mode === "signin" ? "Sign In" : "Sign Up"}
              </button>
            </form>

            {/* Forgot password (sign-in mode only) */}
            {mode === "signin" && (
              <p className="mt-2 text-right text-sm">
                <Link
                  href="/auth/reset-password"
                  className="text-surface-500 hover:text-surface-300 transition-colors"
                >
                  Forgot password?
                </Link>
              </p>
            )}

            {/* Toggle mode */}
            <p className={`${isSdkPopup ? "mt-5" : "mt-4"} text-center text-sm text-surface-500`}>
              {mode === "signin" ? (
                <>
                  Don&apos;t have an account?{" "}
                  <button
                    onClick={() => { setMode("signup"); setFormError(null); }}
                    className="text-surface-300 hover:text-surface-50 transition-colors"
                  >
                    Sign Up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{" "}
                  <button
                    onClick={() => { setMode("signin"); setFormError(null); }}
                    className="text-surface-300 hover:text-surface-50 transition-colors"
                  >
                    Sign In
                  </button>
                </>
              )}
            </p>
          </>
        ) : null}

        <p className={`${isSdkPopup ? "mt-5" : "mt-6"} text-center text-xs text-surface-600`}>
          By continuing, you agree to our{" "}
          <Link href="/terms" className="text-surface-400 hover:text-surface-50">Terms</Link>{" "}
          and{" "}
          <Link href="/privacy" className="text-surface-400 hover:text-surface-50">Privacy Policy</Link>.
        </p>
      </div>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="flex min-h-[70vh] items-center justify-center"><span className="text-surface-500 text-sm">Loading...</span></div>}>
      <AuthContent />
    </Suspense>
  );
}
