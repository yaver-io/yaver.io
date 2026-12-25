// Me: account, look, help. Nothing else.
import React, { useState } from "react";
import { Alert, Platform, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "../src/context/AuthContext";
import { useTheme } from "../src/context/ThemeContext";
import { deleteAccount } from "../src/lib/auth";
import { getConvexSiteUrlSync } from "../src/lib/backendConfig";
import { PasskeyCancelled, isPasskeySupported, passkeyEnroll } from "../src/lib/passkey";
import { BLUE, Button, Card, Field, Line, Page, Problem } from "../src/components/HomeKit";

export default function MeScreen() {
  const router = useRouter();
  const { user, token, logout } = useAuth();
  const { colors, isDark, toggleTheme } = useTheme();
  const [removing, setRemoving] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [passkey, setPasskey] = useState<"" | "adding" | "added">("");

  // The phone's own sheet asks for Face ID or the fingerprint; closing it changes nothing.
  const addPasskey = async () => {
    if (!token) return;
    setProblem("");
    setPasskey("adding");
    try {
      await passkeyEnroll(getConvexSiteUrlSync(), token, Platform.OS === "ios" ? "iPhone" : "Android phone");
      setPasskey("added");
    } catch (e) {
      setPasskey("");
      if (!(e instanceof PasskeyCancelled)) setProblem(e instanceof Error && e.message ? `The passkey was not added. ${e.message}` : "The passkey was not added. Try again.");
    }
  };

  const remove = async () => {
    setBusy(true);
    setProblem("");
    const done = await deleteAccount().catch(() => false);
    setBusy(false);
    if (done) await logout(); else setProblem("The account was not deleted. Check your internet and try again.");
  };
  if (removing) {
    return (
      <Page title="Delete account" back={() => { setProblem(""); setRemoving(false); }} text="This removes your account and your boxes from it. It cannot be undone."
        foot={<Button kind="danger" label="Delete my account" busy={busy} off={typed.trim().toLowerCase() !== "delete my account"} onPress={() => { void remove(); }} />}>
        <Field label="Type: delete my account" value={typed} onChangeText={setTyped} />
        {problem ? <Problem>{problem}</Problem> : null}
      </Page>
    );
  }
  return (
    <Page title={user?.name || "Me"} text={user?.email} back={() => router.back()}>
      {problem ? <Problem>{problem}</Problem> : null}
      <Card>
        <Line title="Two-step sign-in" text="A code from an authenticator app at sign-in" end="›" onPress={() => router.push("/two-factor-setup")} />
        {isPasskeySupported() ? (
          <Line title="Passkey" text={passkey === "added" ? "Added. You can sign in with it now." : "Sign in with Face ID or your fingerprint"}
            end={passkey === "adding" ? "Waiting" : passkey === "added" ? "✓" : "Add ›"} onPress={passkey === "adding" ? undefined : () => { void addPasskey(); }} />
        ) : null}
      </Card>
      <Card>
        <View style={{ minHeight: 58, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: colors.textPrimary, fontSize: 17, fontWeight: "600" }}>Dark mode</Text>
          <Switch accessibilityLabel="Dark mode" value={isDark} onValueChange={toggleTheme} trackColor={{ true: BLUE }} />
        </View>
        <Line title="Privacy" end="›" onPress={() => router.push("/legal/privacy")} />
        <Line title="Terms" end="›" onPress={() => router.push("/legal/terms")} />
      </Card>
      <Button kind="plain" label="Sign out" onPress={() => Alert.alert("Sign out?", undefined, [
        { text: "Cancel", style: "cancel" }, { text: "Sign out", style: "destructive", onPress: () => { void logout(); } }])} />
      <Button kind="danger" label="Delete account" onPress={() => { setTyped(""); setProblem(""); setRemoving(true); }} />
    </Page>
  );
}
