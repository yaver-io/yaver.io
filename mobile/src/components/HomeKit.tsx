// The few building blocks of the Yaver Box app. Big text, big buttons, one main action per screen.
import React from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "../context/ThemeContext";

export const BLUE = "#2a3fd0";

export function Page({ title, text, back, right, foot, children }: {
  title: string; text?: string; back?: () => void; right?: React.ReactNode; foot?: React.ReactNode; children?: React.ReactNode;
}) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      {back ? (
        <Pressable accessibilityRole="button" onPress={back} style={s.back} hitSlop={8}>
          <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>‹ Back</Text>
        </Pressable>
      ) : null}
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
        <View style={s.head}>
          <Text accessibilityRole="header" style={[s.title, { color: c.textPrimary }]}>{title}</Text>
          {right}
        </View>
        {text ? <Note>{text}</Note> : null}
        {children}
      </ScrollView>
      {foot ? <View style={[s.foot, { paddingBottom: insets.bottom + 14 }]}>{foot}</View> : null}
    </View>
  );
}

export function Note({ children }: { children: React.ReactNode }) {
  return <Text style={{ color: useColors().textMuted, fontSize: 17, lineHeight: 24 }}>{children}</Text>;
}

export function Problem({ children }: { children: React.ReactNode }) {
  return <View accessibilityRole="alert" style={s.problem}><Text style={{ color: "#8c1d18", fontSize: 16, lineHeight: 22, fontWeight: "600" }}>{children}</Text></View>;
}

export function Button({ label, onPress, kind = "main", busy = false, off = false }: {
  label: string; onPress: () => void; kind?: "main" | "plain" | "danger"; busy?: boolean; off?: boolean;
}) {
  const c = useColors();
  const main = kind === "main";
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off || busy, busy }} disabled={off || busy} onPress={onPress}
      style={[s.button, { backgroundColor: main ? BLUE : c.bgCard, opacity: off ? 0.45 : 1 }]}>
      {busy ? <ActivityIndicator color={main ? "#fff" : c.textPrimary} /> : (
        <Text style={{ fontSize: 17, fontWeight: "700", textAlign: "center", color: main ? "#fff" : kind === "danger" ? "#c62f26" : c.textPrimary }}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  const c = useColors();
  return (
    <View style={[s.field, { backgroundColor: c.bgCard }]}>
      <Text style={{ color: c.textMuted, fontSize: 14 }}>{label}</Text>
      <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} {...input}
        style={{ color: c.textPrimary, fontSize: 18, paddingVertical: 6 }} />
    </View>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return <View style={[s.card, { backgroundColor: useColors().bgCard }]}>{children}</View>;
}

export function Line({ title, text, end, onPress }: { title: string; text?: string; end?: string; onPress?: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole={onPress ? "button" : undefined} disabled={!onPress} onPress={onPress} style={s.line}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>{title}</Text>
        {text ? <Text style={{ color: c.textMuted, fontSize: 15 }}>{text}</Text> : null}
      </View>
      {end ? <Text style={{ color: c.textMuted, fontSize: 16 }}>{end}</Text> : null}
    </Pressable>
  );
}

/** The box itself, drawn. The ring shows its light. */
export function BoxPicture({ light = "#c9cad0" }: { light?: string }) {
  const c = useColors();
  return (
    <View accessible accessibilityLabel="Yaver Box" style={[s.picture, { backgroundColor: c.bgCard }]}>
      <View style={s.box}><View style={[s.ring, { borderColor: light }]} /></View>
    </View>
  );
}

const s = StyleSheet.create({
  back: { minHeight: 44, paddingHorizontal: 20, justifyContent: "center", alignSelf: "flex-start" },
  body: { padding: 20, gap: 14, flexGrow: 1 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700", flexShrink: 1 },
  foot: { paddingHorizontal: 20, paddingTop: 8, gap: 10 },
  problem: { backgroundColor: "#fdeceb", borderRadius: 14, padding: 14 },
  button: { minHeight: 54, borderRadius: 27, alignItems: "center", justifyContent: "center", paddingHorizontal: 18, paddingVertical: 12 },
  field: { borderRadius: 14, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 },
  card: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 4 },
  line: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  picture: { borderRadius: 22, height: 190, alignItems: "center", justifyContent: "center" },
  box: { width: 190, height: 100, borderRadius: 26, backgroundColor: "#fff", borderBottomWidth: 9, borderColor: "#b9bbc2", alignItems: "center", justifyContent: "center" },
  ring: { width: 46, height: 46, borderRadius: 23, borderWidth: 5 },
});
