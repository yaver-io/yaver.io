import { NextResponse } from "next/server";
import {
  type OAuthProvider,
  isProviderConfigured,
  encodeOAuthState,
  sanitizeOpenerOrigin,
  buildAuthorizationUrl,
  sanitizeReturnTo,
} from "@/lib/oauth";
import { DESKTOP_OLD_PROGRAM, DESKTOP_STATE_PARAM, desktopState as readDesktopState } from "@/lib/desktopHandoff";

const VALID_PROVIDERS = new Set<OAuthProvider>([
  "google",
  "microsoft",
  "apple",
  "github",
  "gitlab",
]);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider: rawProvider } = await params;
  const provider = rawProvider as OAuthProvider;

  if (!VALID_PROVIDERS.has(provider)) {
    return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
  }

  if (!isProviderConfigured(provider)) {
    return NextResponse.json(
      { error: `${provider} OAuth is not configured` },
      { status: 501 }
    );
  }

  const url = new URL(request.url);
  const requestedClient = url.searchParams.get("client") || "web";
  const client = ["web", "mobile", "desktop", "sdk"].includes(requestedClient)
    ? requestedClient
    : "web";
  const returnTo = sanitizeReturnTo(url.searchParams.get("return"));
  const openerOrigin = client === "sdk"
    ? sanitizeOpenerOrigin(url.searchParams.get("origin"))
    : undefined;
  if (client === "sdk" && !openerOrigin) {
    return NextResponse.json(
      { error: "SDK origin is not allowed. Configure YAVER_SDK_ALLOWED_ORIGINS." },
      { status: 400 }
    );
  }
  // Yaver on a computer is answered in a POST body tied to its own one-time
  // code. Without the code there is nothing safe to answer with: say so now,
  // before anyone signs in.
  const desktopState = client === "desktop" ? readDesktopState(url.searchParams.get(DESKTOP_STATE_PARAM)) : "";
  if (client === "desktop" && !desktopState) {
    return NextResponse.json({ error: DESKTOP_OLD_PROGRAM }, { status: 400 });
  }
  const intent = url.searchParams.get("intent") === "link" ? "link" : "signin";
  const linkToken = url.searchParams.get("linkToken") || undefined;

  const state = encodeOAuthState({ client, returnTo, intent, linkToken, openerOrigin, ...(desktopState ? { desktopState } : {}) });
  const authUrl = buildAuthorizationUrl(provider, state);

  return NextResponse.redirect(authUrl);
}
