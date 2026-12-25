// Home: every PC with a Yaver Box. One PC gets a big card, several get a grid.
// With no internet it shows the boxes this phone remembers, and opens the one
// the phone can reach directly (for example on the box's own Wi-Fi).
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useColors } from "../src/context/ThemeContext";
import { useAuth } from "../src/context/AuthContext";
import { useDevice, type Device } from "../src/context/DeviceContext";
import { getConvexSiteUrlSync } from "../src/lib/backendConfig";
import { askBoxServer, boxesForMe, listProblem, proofLine, sendProofLink, type Invitation, type SharedBox } from "../src/lib/boxAccess";
import { homeTiles, type KnownBox } from "../src/lib/boxDirect";
import { boxesNearby, forgetBox, syncBoxes } from "../src/lib/boxDirectPhone";
import { BOX_LOCKED_SHORT, BOX_LOCKED_TEXT, boxSaysLocked } from "../src/lib/pcRescue";
import { quicClient } from "../src/lib/quic";
import { BLUE, BoxPicture, Button, Card, Line, Note, Page, Problem } from "../src/components/HomeKit";

export default function PcsScreen() {
  const c = useColors();
  const router = useRouter();
  const { devices, activeDevice, connectionStatus, selectDevice, refreshDevices, isLoadingDevices, deviceListError } = useDevice();
  const { token, user } = useAuth();
  const [known, setKnown] = useState<KnownBox[]>([]);
  const [nearby, setNearby] = useState<ReadonlySet<string>>(new Set());
  const [lockedNearby, setLockedNearby] = useState<ReadonlySet<string>>(new Set());
  const [lockedOnline, setLockedOnline] = useState("");
  const [opening, setOpening] = useState("");
  const [shared, setShared] = useState<SharedBox[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [problem, setProblem] = useState("");
  const [needsProof, setNeedsProof] = useState(false);
  const [proof, setProof] = useState<"" | "sending" | "sent">("");

  const loadShared = useCallback(async () => {
    const mine = await boxesForMe(getConvexSiteUrlSync(), token);
    setShared(mine.boxes);
    setInvitations(mine.invitations);
    setNeedsProof(mine.needsProof === true);
  }, [token]);
  // Home never waits for this: own boxes show at once.
  useFocusEffect(useCallback(() => {
    void loadShared().catch(() => {});
    const again = setInterval(() => { void loadShared().catch(() => {}); }, 60_000);
    return () => clearInterval(again);
  }, [loadShared]));

  // Remembered boxes. A device list that did not come (no internet) changes nothing.
  useEffect(() => {
    if (!user?.id) return;
    let gone = false;
    void syncBoxes(user.id, devices.length ? devices : null).then((list) => { if (!gone) setKnown(list); }).catch(() => {});
    return () => { gone = true; };
  }, [user?.id, devices]);
  // Which of them answer directly while our server does not see them.
  useFocusEffect(useCallback(() => {
    if (!user?.id) return;
    let gone = false;
    const look = () => {
      const away = known.filter((k) => !devices.some((d) => d.id === k.id && d.online));
      const locked = new Set<string>();
      void boxesNearby(user.id, away, locked).then((found) => { if (!gone) { setNearby(found); setLockedNearby(locked); } }).catch(() => {});
    };
    look();
    const again = setInterval(look, 20_000);
    return () => { gone = true; clearInterval(again); };
  }, [user?.id, known, devices]));
  const tiles = useMemo(() => homeTiles(devices, known, nearby), [devices, known, nearby]);

  // Locked with the button on the box: say that, not "offline" or a connection
  // problem. Only a box the phone has a connection to can be asked; any other
  // box says it on the PC's screen when it is opened.
  const connectedId = connectionStatus === "connected" ? activeDevice?.id ?? "" : "";
  useFocusEffect(useCallback(() => {
    if (!connectedId) { setLockedOnline(""); return; }
    let gone = false;
    const look = () => {
      void quicClient.agentRequest(connectedId, "/kvm/status", {}, 6000).then((res) => res.json())
        .then((said) => { if (!gone) setLockedOnline(boxSaysLocked(said) ? connectedId : ""); }).catch(() => {});
    };
    look();
    const again = setInterval(look, 20_000);
    return () => { gone = true; clearInterval(again); };
  }, [connectedId]));
  const isLocked = (id: string) => id === lockedOnline || lockedNearby.has(id);

  const change = useCallback(async (body: object) => {
    setProblem("");
    try { await askBoxServer(getConvexSiteUrlSync(), token, body); await loadShared(); } catch (e) { setProblem((e as Error).message); }
  }, [loadShared, token]);
  const answer = (i: Invitation) => Alert.alert(`${i.owner} invites you`, `You can see and control ${i.name}.`, [
    { text: "Later", style: "cancel" },
    { text: "Decline", style: "destructive", onPress: () => { void change({ do: "unshare", id: i.id }); } },
    { text: "Accept", onPress: () => { void change({ do: "accept", id: i.id }); } },
  ]);
  const openShared = (b: SharedBox) => {
    if (b.online) { router.push({ pathname: "/pc-rescue", params: { shared: b.deviceId, name: b.name } }); return; }
    Alert.alert(`${b.name} is offline`, `Ask ${b.owner} to check the box.`);
  };
  const leave = (b: SharedBox) => Alert.alert(b.name, `Shared by ${b.owner}`, [
    { text: "Close", style: "cancel" },
    { text: "Stop using this PC", style: "destructive", onPress: () => { void change({ do: "unshare", id: b.shareId }); } },
  ]);

  const openDirect = (id: string, name: string) => router.push({ pathname: "/pc-rescue", params: { direct: id, name } });
  const remembered = (id: string, name: string) => Alert.alert(`${name} is offline`,
    "Check that the box has power. With no internet, join the box's own Wi-Fi in the phone's Wi-Fi settings, then come back.", [
      { text: "Close", style: "cancel" },
      { text: "Forget this box", style: "destructive", onPress: () => { if (user?.id) void forgetBox(user.id, id).then(setKnown).catch(() => {}); } },
    ]);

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

  // The device list failed: say so. Never show "Add your first box" for it.
  const notLoaded = isLoadingDevices ? "" : listProblem(deviceListError);
  const sendProof = async () => {
    setProblem("");
    setProof("sending");
    try {
      const how = await sendProofLink(getConvexSiteUrlSync(), token);
      if (how === "already") { setProof(""); await loadShared(); } else setProof("sent");
    } catch (e) { setProof(""); setProblem((e as Error).message); }
  };
  const proofWords = proofLine(user?.email);
  const waiting = invitations.length || needsProof ? (
    <Card>
      {invitations.map((i) => <Line key={i.id} title={i.name} text={`${i.owner} invites you`} end="Answer ›" onPress={() => answer(i)} />)}
      {needsProof ? (
        <Line title={proofWords.title} text={proof === "sent" ? "We sent the link. Open it, then come back here." : proofWords.text}
          end={proof === "sending" ? "Sending" : proof === "sent" ? "Send again ›" : "Send the link ›"} onPress={proof === "sending" ? undefined : () => { void sendProof(); }} />
      ) : null}
    </Card>
  ) : null;

  if (!tiles.length && !shared.length && notLoaded) {
    return (
      <Page title="Home" right={top} foot={<Button label="Check again" onPress={() => { void refreshDevices(); void loadShared().catch(() => {}); }} />}>
        <Problem>{notLoaded}</Problem>
        {problem ? <Problem>{problem}</Problem> : null}
        {waiting}
        <Note>Boxes you already added are still in your account.</Note>
      </Page>
    );
  }
  if (!tiles.length && !shared.length) {
    return (
      <Page title="Home" right={top} foot={<Button label="Add a box" onPress={() => router.push("/add-box")} />}>
        {problem ? <Problem>{problem}</Problem> : null}
        {waiting}
        <BoxPicture />
        <Text style={{ color: c.textPrimary, fontSize: 22, fontWeight: "700" }}>{isLoadingDevices ? "Looking for your boxes" : "Add your first box"}</Text>
        <Note>Have the box and its power cable ready.</Note>
        {isLoadingDevices ? null : <Button kind="plain" label="Check again" onPress={() => { void refreshDevices(); }} />}
      </Page>
    );
  }
  const one = tiles.length + shared.length === 1;
  const tile = (key: string, name: string, online: boolean, text: string, press: () => void, more: () => void) => {
    const locked = online && isLocked(key);
    const below = locked ? (one ? BOX_LOCKED_TEXT : BOX_LOCKED_SHORT) : text;
    return (
    <View key={key} style={[s.tile, { width: one ? "100%" : "47.5%", backgroundColor: c.bgCard }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${locked ? "locked" : online ? "open" : "offline"}`} accessibilityState={{ busy: opening === key }} onPress={press}
        style={[s.screen, { height: one ? 190 : 92, backgroundColor: online && !locked ? BLUE : "#55555e" }]}>
        <Text style={s.state}>{opening === key ? "Opening" : locked ? "Locked" : online ? "Open" : "Offline"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`${name} settings`} onPress={more} style={s.name}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.textPrimary, fontSize: one ? 22 : 17, fontWeight: "700" }}>{name}</Text>
          <Text style={{ color: c.textMuted, fontSize: 15 }}>{below}</Text>
        </View>
        <Text style={{ color: c.textMuted, fontSize: 24 }}>›</Text>
      </Pressable>
    </View>
    );
  };
  const anyLocked = !one && tiles.some((t) => t.state !== "offline" && isLocked(t.id));
  return (
    <Page title="Home" right={top}>
      {notLoaded ? <Problem>{notLoaded}</Problem> : null}
      {problem ? <Problem>{problem}</Problem> : null}
      {notLoaded ? <Button kind="plain" label="Check again" onPress={() => { void refreshDevices(); }} /> : null}
      {waiting}
      {anyLocked ? <Note>{BOX_LOCKED_TEXT}</Note> : null}
      <View style={s.grid}>
        {tiles.map((t) => {
          const d = devices.find((x) => x.id === t.id);
          return tile(t.id, t.name, t.state !== "offline", t.text,
            () => { if (t.state === "direct") openDirect(t.id, t.name); else if (d) void open(d); else remembered(t.id, t.name); },
            () => { if (d) router.push({ pathname: "/box", params: { id: d.id } }); else remembered(t.id, t.name); });
        })}
        {shared.map((b) => tile(b.deviceId, b.name, b.online, `From ${b.owner}`, () => openShared(b), () => leave(b)))}
      </View>
    </Page>
  );
}

const s = StyleSheet.create({
  round: { minWidth: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  tile: { borderRadius: 20, padding: 12, gap: 3 },
  screen: { borderRadius: 13, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  name: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 4 },
  state: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
