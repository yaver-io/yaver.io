// Home: every PC with a Yaver Box. One PC gets a big card, several get a grid.
import React, { useCallback, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useColors } from "../src/context/ThemeContext";
import { useDevice, type Device } from "../src/context/DeviceContext";
import { BLUE, BoxPicture, Button, Note, Page } from "../src/components/HomeKit";

export default function PcsScreen() {
  const c = useColors();
  const router = useRouter();
  const { devices, selectDevice, refreshDevices, isLoadingDevices } = useDevice();
  const [opening, setOpening] = useState("");

  const open = useCallback(async (d: Device) => {
    if (!d.online) {
      Alert.alert(`${d.alias || d.name} is offline`, "Check that the box has power. If the Wi-Fi changed, set the box up again.", [
        { text: "Close", style: "cancel" }, { text: "Set up again", onPress: () => router.push("/add-box") },
      ]);
      return;
    }
    setOpening(d.id);
    try { await selectDevice(d); } catch { /* the next screen shows the connection problem */ }
    setOpening("");
    router.push("/pc-rescue");
  }, [router, selectDevice]);

  const round = (label: string, name: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={onPress} style={[s.round, { backgroundColor: c.bgCard }]}>
      <Text style={{ color: c.textPrimary, fontSize: label === "+" ? 28 : 16, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
  const top = <View style={{ flexDirection: "row", gap: 8 }}>{round("Me", "Me", () => router.push("/me"))}{round("+", "Add a box", () => router.push("/add-box"))}</View>;

  if (!devices.length) {
    return (
      <Page title="Home" right={top} foot={<Button label="Add a box" onPress={() => router.push("/add-box")} />}>
        <BoxPicture />
        <Text style={{ color: c.textPrimary, fontSize: 22, fontWeight: "700" }}>{isLoadingDevices ? "Looking for your boxes" : "Add your first box"}</Text>
        <Note>Have the box and its power cable ready.</Note>
        {isLoadingDevices ? null : <Button kind="plain" label="Check again" onPress={() => { void refreshDevices(); }} />}
      </Page>
    );
  }
  const one = devices.length === 1;
  return (
    <Page title="Home" right={top}>
      <View style={s.grid}>
        {devices.map((d) => (
          <Pressable key={d.id} accessibilityRole="button" accessibilityState={{ busy: opening === d.id }} onPress={() => { void open(d); }}
            style={[s.tile, { width: one ? "100%" : "47.5%", backgroundColor: c.bgCard }]}>
            <View style={[s.screen, { height: one ? 190 : 92, backgroundColor: d.online ? BLUE : "#55555e" }]}>
              <Text style={s.state}>{opening === d.id ? "Opening" : d.online ? "Open" : "Offline"}</Text>
            </View>
            <Text style={{ color: c.textPrimary, fontSize: one ? 22 : 17, fontWeight: "700" }}>{d.alias || d.name}</Text>
            <Text style={{ color: c.textMuted, fontSize: 15 }}>{d.online ? "Box online" : "Box offline"}</Text>
          </Pressable>
        ))}
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  round: { minWidth: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  tile: { borderRadius: 20, padding: 12, gap: 3 },
  screen: { borderRadius: 13, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  state: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
