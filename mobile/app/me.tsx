// Me: account, look, help. Nothing else.
import React, { useState } from "react";
import { Alert, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "../src/context/AuthContext";
import { useTheme } from "../src/context/ThemeContext";
import { deleteAccount } from "../src/lib/auth";
import { BLUE, Button, Card, Field, Line, Page, Problem } from "../src/components/HomeKit";

export default function MeScreen() {
  const router = useRouter();
  const { user, logout } = useAuth();
  const { colors, isDark, toggleTheme } = useTheme();
  const [removing, setRemoving] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const remove = async () => {
    setBusy(true);
    setProblem("");
    const done = await deleteAccount().catch(() => false);
    setBusy(false);
    if (done) await logout(); else setProblem("The account was not deleted. Check your internet and try again.");
  };
  if (removing) {
    return (
      <Page title="Delete account" back={() => setRemoving(false)} text="This removes your account and your boxes from it. It cannot be undone."
        foot={<Button kind="danger" label="Delete my account" busy={busy} off={typed.trim().toLowerCase() !== "delete my account"} onPress={() => { void remove(); }} />}>
        <Field label="Type: delete my account" value={typed} onChangeText={setTyped} />
        {problem ? <Problem>{problem}</Problem> : null}
      </Page>
    );
  }
  return (
    <Page title={user?.name || "Me"} text={user?.email} back={() => router.back()}>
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
      <Button kind="danger" label="Delete account" onPress={() => { setTyped(""); setRemoving(true); }} />
    </Page>
  );
}
