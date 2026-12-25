import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import * as Linking from "expo-linking";
import { useAuth } from "../src/context/AuthContext";
import { resumePendingDeviceApproval } from "../src/lib/pendingDeviceApproval";
import { useRouteParamsCompat } from "../src/lib/useRouteParamsCompat";
import { YaverAppIcon } from "../src/components/YaverAppIcon";
import { useColors } from "../src/context/ThemeContext";
import { BLUE } from "../src/components/HomeKit";

// OAuth deep-link landing page.
//
// When the OAuth callback redirects to `yaver://oauth-callback?…`,
// expo-router claims the URL and mounts THIS screen, which unmounts
// whichever screen previously held a `Linking.addEventListener`
// (LoginScreen for sign-in, Settings for link). That used to drop
// the token on the floor for fresh-tablet sign-ins because the
// listener never fired. So this screen now does the work itself:
//
//   • If `?token=…` is present → call login(token) and go to "/".
//   • If `?linked=1&linkedProvider=…` is present → forward to
//     Settings so the existing focus-effect can re-fetch identities.
//
// Either form gets handled here, regardless of whether other
// screens are mounted. This is the canonical handler.
//
// Failure handling: when `login(token)` throws (network error,
// invalid token, missing token in deep link), we render the
// reason inline and offer a "Back to login" button instead of
// silently bouncing back. The silent path made it impossible to
// tell whether OAuth had actually succeeded — every Android-side
// failure looked identical to the user (and to the developer).

export default function OAuthCallbackScreen() {
  const params = useRouteParamsCompat<{
    token?: string;
    linkedProvider?: string;
    intent?: string;
  }>();
  const { login } = useAuth();
  const c = useColors();
  const navigated = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (navigated.current) return;
    navigated.current = true;

    (async () => {
      let token = typeof params.token === "string" ? params.token : undefined;
      const linkedProvider =
        typeof params.linkedProvider === "string" ? params.linkedProvider : undefined;
      const intent = typeof params.intent === "string" ? params.intent : undefined;

      // Android fallback: when expo-router cold-mounts this screen via
      // a deep link, useLocalSearchParams sometimes lags by a tick.
      // Re-derive from the initial URL so we don't drop a valid token
      // on the floor.
      if (!token && !linkedProvider) {
        try {
          const initial = await Linking.getInitialURL();
          if (initial) {
            const parsed = Linking.parse(initial);
            const t = parsed.queryParams?.token;
            if (typeof t === "string" && t.length > 0) {
              token = t;
            }
          }
        } catch {
          // ignore — we'll fall through to the no-token error path
        }
      }

      if (token) {
        try {
          await login(token);
          // A device code stashed before sign-in (Apple TV / remote-box QR
          // scanned while signed out) MUST be resumed here too. This screen —
          // not login.tsx — is where a browser OAuth sign-in lands on iOS, and
          // going straight home silently threw the code away: the phone ended up
          // signed in while the TV waited on "Waiting for approval…" forever
          // (2026-07-25, Convex showed the code row still `pending`).
          if (await resumePendingDeviceApproval()) return;
          router.replace("/");
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          setError(msg || "Sign-in did not work. Go back and try again.");
        }
        return;
      }

      if (intent === "link" || linkedProvider) {
        const target = {
          pathname: "/(tabs)/settings",
          params: { linkedProvider: linkedProvider || "" },
        };
        setTimeout(() => {
          try {
            router.replace(target as any);
          } catch {
            router.replace("/(tabs)/settings");
          }
        }, 200);
        return;
      }

      setError("The sign-in page came back without your sign-in. Go back and try again.");
    })();
  }, [params, login]);

  if (error) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.bg, paddingHorizontal: 24 }}>
        <YaverAppIcon size={72} style={{ marginBottom: 20 }} />
        <Text style={{ color: c.textPrimary, fontSize: 22, fontWeight: "700", marginBottom: 12 }}>
          Sign-in did not work
        </Text>
        <Text style={{ color: c.textMuted, fontSize: 16, lineHeight: 22, textAlign: "center", marginBottom: 24 }} selectable>
          {error}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.replace("/login")}
          style={{ backgroundColor: BLUE, minHeight: 54, borderRadius: 27, paddingHorizontal: 24, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: "#fff", fontSize: 17, fontWeight: "700" }}>Back to sign-in</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: c.bg }}>
      <YaverAppIcon size={72} style={{ marginBottom: 20 }} />
      <ActivityIndicator size="small" color={BLUE} />
      <Text style={{ color: c.textMuted, marginTop: 12, fontSize: 16 }}>Returning to Yaver…</Text>
    </View>
  );
}
