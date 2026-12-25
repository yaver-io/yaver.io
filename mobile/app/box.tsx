// One box: who may use it, how it turns the PC on, its internet, its hotspot,
// and the phones that may use it without internet. Owner only.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform, Switch, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useAuth } from "../src/context/AuthContext";
import { useColors } from "../src/context/ThemeContext";
import { useDevice } from "../src/context/DeviceContext";
import { getConvexSiteUrlSync } from "../src/lib/backendConfig";
import { askBoxServer, type Allowance, type BoxPerson, type PowerState } from "../src/lib/boxAccess";
import type { DirectBoxWay } from "../src/lib/boxDirect";
import { directWay, phoneKey } from "../src/lib/boxDirectPhone";
import { connectBox, findBoxes } from "../src/lib/boxLink";
import { boxNetwork, networkLines, type BoxNetworkView } from "../src/lib/boxNetwork";
import { NO_ANSWER, parsePhones, phoneLine, removeAnswer, removePath, removeQuestion, type BoxPhone } from "../src/lib/boxPhones";
import { BoxError, BoxSetup, boxKeyName, type BoxHotspot, type BoxNetwork, type HotspotMode, type NetworkStep } from "../src/lib/boxSetup";
import { withDeadline } from "../src/lib/connectGuard";
import { POWER_SETUP_ROW, controlProblem } from "../src/lib/pcRescue";
import { quicClient } from "../src/lib/quic";
import { BLUE, Button, Card, Field, Line, Note, Page, Problem } from "../src/components/HomeKit";

type Part = "" | "network" | "people" | "power" | "hotspot" | "name" | "phones";
const MODES: { id: HotspotMode; title: string; text: string }[] = [
  { id: "auto", title: "When there is no Wi-Fi", text: "Best for most people" },
  { id: "on", title: "Always", text: "The box keeps its own Wi-Fi on" },
  { id: "off", title: "Never", text: "" },
];
const USING = { cable: "Home cable", wifi: "Home Wi-Fi", sim: "SIM", none: "Nothing" };
const words = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

/** A yes/no question. A browser has no Alert with buttons, so it gets its own (same as pc-running.tsx). */
function askYes(title: string, text: string, yes: string): Promise<boolean> {
  if (Platform.OS === "web") {
    const page = globalThis as unknown as { confirm?: (message: string) => boolean };
    return Promise.resolve(page.confirm ? page.confirm(`${title}\n\n${text}`) : false);
  }
  return new Promise<boolean>((done) => Alert.alert(title, text, [
    { text: "Cancel", style: "cancel", onPress: () => done(false) },
    { text: yes, style: "destructive", onPress: () => done(true) },
  ], { cancelable: true, onDismiss: () => done(false) }));
}

/** Hotspot settings travel by Bluetooth, so they work when the box has no internet. */
async function besideBox<T>(name: string, work: (box: BoxSetup) => Promise<T>): Promise<T> {
  const key = await SecureStore.getItemAsync(boxKeyName(name)).catch(() => null);
  if (!key) throw new BoxError("NO_KEY", "Use the phone that set up this box, or set the box up again.");
  const id = await new Promise<string>((resolve, reject) => {
    let stop = () => {};
    const end = (go: () => void) => { clearTimeout(timer); setTimeout(() => stop(), 0); go(); };
    const timer = setTimeout(() => end(() => reject(new BoxError("FAR", "Stand next to the box and try again."))), 12000);
    stop = findBoxes((b) => { if (b.name === name) end(() => resolve(b.id)); }, (e) => end(() => reject(e)));
  });
  const link = await connectBox(id);
  try { return await work(await BoxSetup.open(link, { key })); } finally { link.close(); }
}

export default function BoxScreen() {
  const router = useRouter();
  const c = useColors();
  const { token, user } = useAuth();
  const { devices, activeDevice, connectionStatus, selectDevice, setDeviceAlias, refreshDevices } = useDevice();
  const { id } = useLocalSearchParams<{ id: string }>();
  const box = devices.find((d) => d.id === id);
  const [part, setPart] = useState<Part>("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [people, setPeople] = useState<BoxPerson[] | null>(null);
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [power, setPower] = useState<PowerState | null>(null);
  const [cable, setCable] = useState(false);
  const [mac, setMac] = useState("");
  const [hotspot, setHotspot] = useState<BoxHotspot | null>(null);

  const [network, setNetwork] = useState<BoxNetwork | null>(null);
  const [steps, setSteps] = useState<NetworkStep[] | null>(null);
  const [net, setNet] = useState<BoxNetworkView | null>(null); // what the box itself reports, no Bluetooth needed
  const [phones, setPhones] = useState<BoxPhone[] | null>(null);
  const [phoneNote, setPhoneNote] = useState(""); // what the box said after a phone was removed
  const directBox = useRef<DirectBoxWay | null>(null);
  useEffect(() => () => { directBox.current?.close(); directBox.current = null; }, [id]);

  const ask = useCallback(<T,>(body: object) => askBoxServer<T>(getConvexSiteUrlSync(), token, { deviceId: id, ...body }), [id, token]);
  const run = useCallback(async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    setProblem("");
    try { await work(); } catch (e) { setProblem(words(e)); }
    setBusy("");
  }, []);
  const loadPeople = useCallback(async () => setPeople((await ask<{ people: BoxPerson[] }>({ do: "people" })).people), [ask]);

  useEffect(() => {
    if (!box) return;
    void loadPeople().catch(() => {});
    void ask<Allowance>({ do: "allowance" }).then(setAllowance).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box?.id, ask, loadPeople]);

  if (!box) return <Page title="Box not found" back={() => router.back()}><Note>It may have been removed from your account.</Note></Page>;
  const title = box.alias || box.name;
  const show = (p: Part) => { setProblem(""); setPart(p); };
  const back = () => show("");

  const power_ = async (path: string, body?: object): Promise<PowerState> => {
    if (activeDevice?.id !== box.id || connectionStatus !== "connected") await selectDevice(box);
    const res = await quicClient.agentRequest(box.id, path, body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined).catch(() => null);
    const reply = await res?.json().catch(() => null);
    if (!res?.ok) throw new Error(controlProblem(reply).message);
    return reply;
  };
  // One request to the box itself, with a time limit. With internet it goes the
  // signed-in way; a box our server does not see is asked directly when this
  // phone may use it without internet.
  const reach = async (path: string, init: RequestInit = {}, timeoutMs = 10000): Promise<Response> => {
    if (box.online) {
      if (activeDevice?.id !== box.id || connectionStatus !== "connected") {
        await withDeadline(selectDevice(box).then(() => true).catch(() => false), 20000, false);
      }
      return quicClient.agentRequest(box.id, path, init, timeoutMs);
    }
    if (!directBox.current && user?.id) directBox.current = await directWay(user.id, box.id);
    if (!directBox.current) throw new Error("The box is offline. Check that it has power.");
    return directBox.current.request(path, init, timeoutMs);
  };
  // With internet the box does not say which phone is asking; the phone knows its own id.
  const myPhoneId = async () => (user?.id ? (await phoneKey(user.id).catch(() => null))?.id ?? "" : "");
  const loadPhones = async () => {
    const res = await reach("/box/direct/phones").catch((e) => { throw new Error(e instanceof Error && /^(The|This) box /.test(e.message) ? e.message : NO_ANSWER); });
    const list = res.ok ? parsePhones(await res.json().catch(() => null), await myPhoneId()) : null;
    if (!list) throw new Error(res.status === 404 ? "Update the box to see its phones." : NO_ANSWER);
    setPhones(list);
  };
  const openPhones = () => { setPhoneNote(""); show("phones"); void run("phones", loadPhones); };
  // The last phone goes only after a yes to the box's own sentence about it.
  const removePhone = async (p: BoxPhone) => {
    const first = removeQuestion(p, phones?.length ?? 0);
    if (first && !(await askYes(first.title, first.text, "Remove"))) return;
    setPhoneNote("");
    setProblem("");
    for (let last = false; ;) {
      setBusy(p.id);
      let res: Response | null = null;
      let body: unknown = null;
      try {
        res = await reach(removePath(p.id, last), { method: "DELETE" });
        body = await res.json().catch(() => null);
      } catch { /* no answer: said below */ }
      const a = removeAnswer(res?.status ?? 0, body, await myPhoneId());
      setBusy("");
      if (a.kind === "removed") { setPhones(a.phones); setPhoneNote(a.what); return; }
      if (a.kind === "last" && !last) {
        if (!(await askYes("Remove the only phone?", a.question, "Remove"))) return;
        last = true;
        continue;
      }
      setProblem(a.kind === "last" ? NO_ANSWER : a.message);
      if (a.kind === "unknown") void loadPhones().catch(() => {}); // show the list as the box has it now
      return;
    }
  };

  // The count on the first page may fail quietly; the People page itself never does.
  const openPeople = () => { show("people"); void run("people", loadPeople); };
  const openPower = () => { show("power"); void run("power", async () => { const p = await power_("/kvm/power"); setPower(p); setCable(p.cable); setMac(p.mac ?? ""); }); };
  const openHotspot = () => { show("hotspot"); void run("hotspot", async () => setHotspot(await besideBox(box.name, (b) => b.hotspot()))); };

  const openNetwork = () => {
    setSteps(null);
    show("network");
    // The box's own report needs no Bluetooth. When it does not come, the Bluetooth answer below still shows.
    void boxNetwork({ request: reach, frameUrl: () => "" }).then(setNet).catch(() => setNet(null));
    void run("network", async () => setNetwork(await besideBox(box.name, (b) => b.network())));
  };
  const changeNetwork = (what: string, change: { forPc?: boolean; simForPc?: boolean }) => {
    void run(what, async () => setNetwork(await besideBox(box.name, (b) => b.setNetwork(change))));
  };

  if (part === "network") {
    const pcText = !network ? "" : !network.pcPort ? "Add a second network port to the box"
      : network.swapped ? "The cables are swapped: put the home cable in the other port, then switch this on again"
      : network.pcConnected ? "The PC is connected" : "Connect a cable from the box to the PC";
    return (
      <Page title="Internet" text="Home internet goes into the box and on to the PC. With a SIM, both stay online when home internet stops." back={back}
        foot={network || problem ? <Button label={network ? "Check the connection" : "Try again"} busy={busy === "check" || busy === "network"} onPress={network
          ? () => { void run("check", async () => setSteps(await besideBox(box.name, (b) => b.networkCheck()))); } : openNetwork} /> : undefined}>
        {net ? <Card>{networkLines(net).map((l) => <Line key={l.title} title={l.title} text={l.text} end={l.end} />)}</Card> : null}
        {problem ? <Problem>{problem}</Problem> : null}
        {network ? (
          <>
            {net ? null : (
              <Card>
                <Line title="Using now" end={USING[network.using]} />
                <Line title="Internet" end={network.online ? "Works" : "No internet"} />
                <Line title="SIM" text={network.sim ? undefined : "Optional: plug in a USB SIM stick"} end={network.sim ? "Ready" : "None"} />
              </Card>
            )}
            <Card>
              {([["forPc", "Internet for the PC", pcText], ["simForPc", "PC may use the SIM", "Its downloads and updates use your SIM data too"]] as const).map(([what, title, text]) => (
                <View key={what} style={{ minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>{title}</Text>
                    <Text style={{ color: c.textMuted, fontSize: 15 }}>{busy === what ? "Saving" : text}</Text>
                  </View>
                  <Switch accessibilityLabel={title} value={what === "forPc" ? network.forPc && !network.swapped : network.simForPc} disabled={busy !== ""}
                    onValueChange={(on) => changeNetwork(what, { [what]: on })} trackColor={{ true: BLUE }} />
                </View>
              ))}
            </Card>
          </>
        ) : busy ? <Note>{net ? "Connecting by Bluetooth to show the settings. Stay next to the box." : "Connecting by Bluetooth. Stay next to the box."}</Note> : null}
        {steps ? <Card>{steps.map((s) => <Line key={s.name} title={s.name} text={s.help || undefined} end={s.ok ? s.value : `✕ ${s.value}`} />)}</Card> : null}
      </Page>
    );
  }
  if (part === "people") {
    return (
      <Page title="People" text={`They can see and control the PC on ${title}, and turn it on or off. They can't change the box.`} back={back}>
        {problem ? <Problem>{problem}</Problem> : null}
        {!people && busy === "people" ? <Note>Loading who has access…</Note> : null}
        {!people && busy !== "people" ? <Button kind="plain" label="Try again" onPress={openPeople} /> : null}
        {people?.length ? (
          <Card>{people.map((p) => (
            <Line key={p.id} title={p.email} text={p.joined ? "Has access" : "Invited"} end={busy === p.id ? "Removing" : "Remove"}
              onPress={() => Alert.alert(`Remove ${p.email}?`, "Their access ends at once.", [
                { text: "Cancel", style: "cancel" },
                { text: "Remove", style: "destructive", onPress: () => { void run(p.id, async () => { await ask({ do: "unshare", id: p.id }); await loadPeople(); }); } },
              ])} />))}</Card>
        ) : people ? <Note>Only you, so far.</Note> : null}
        <Field label="Their e-mail address" value={email} onChangeText={setEmail} keyboardType="email-address" />
        <Button label="Give access" busy={busy === "share"} off={!email.includes("@")} onPress={() => { void run("share", async () => {
          await ask({ do: "share", email });
          setEmail("");
          await loadPeople();
        }); }} />
        <Note>They sign in to the Yaver app with this address and accept there.</Note>
      </Page>
    );
  }
  if (part === "phones") {
    return (
      <Page title="Phones" text="These phones can use the box without internet, for example on the box's own Wi-Fi." back={back}
        foot={problem && !phones ? <Button label="Try again" busy={busy === "phones"} onPress={openPhones} /> : undefined}>
        {problem ? <Problem>{problem}</Problem> : null}
        {phoneNote ? <Note>{phoneNote}</Note> : null}
        {!phones && busy === "phones" ? <Note>Asking the box…</Note> : null}
        {phones?.length ? (
          <Card>{phones.map((p) => (
            <Line key={p.id} title={p.name} text={phoneLine(p) || undefined} end={busy === p.id ? "Removing" : "Remove"}
              onPress={busy ? undefined : () => { void removePhone(p); }} />))}</Card>
        ) : phones ? <Note>No phone yet.</Note> : null}
        {phones ? <Note>A phone is added by itself when it opens the PC while the phone and the box have internet.</Note> : null}
      </Page>
    );
  }
  if (part === "name") {
    return (
      <Page title="Name" back={back} foot={<Button label="Save" busy={busy === "name"} off={!name.trim()} onPress={() => { void run("name", async () => {
        const r = await setDeviceAlias(box, name.trim());
        if (!r.ok) throw new Error(r.error);
        back();
      }); }} />}>
        {problem ? <Problem>{problem}</Problem> : null}
        <Field label="Name of this PC" value={name} onChangeText={setName} autoFocus />
      </Page>
    );
  }
  if (part === "power") {
    return (
      <Page title={POWER_SETUP_ROW} text="The box can turn a running PC off by itself. To turn it on, it needs one of these." back={back}
        foot={<Button label="Save" busy={busy === "save"} off={!power} onPress={() => { void run("save", async () => {
          setPower(await power_("/kvm/power/setup", { cable, mac: mac.trim() }));
          back();
        }); }} />}>
        {problem ? <Problem>{problem}</Problem> : null}
        <Card>
          <View style={{ minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>Power cable is connected</Text>
              <Text style={{ color: c.textMuted, fontSize: 15 }}>From the box to the PC's own power button. Works even when the PC is frozen.</Text>
            </View>
            <Switch accessibilityLabel="Power cable is connected" value={cable} onValueChange={setCable} trackColor={{ true: BLUE }} />
          </View>
        </Card>
        <Field label="Or: the PC's network address (MAC)" value={mac} onChangeText={setMac} placeholder="01:23:45:67:89:ab" placeholderTextColor={c.textMuted} />
        <Note>For a PC on the same network, with "Wake on LAN" switched on in its BIOS settings.</Note>
      </Page>
    );
  }
  if (part === "hotspot") {
    return (
      <Page title="Box hotspot" text="The box makes its own Wi-Fi, so you can use it where there is none." back={back}
        foot={problem ? <Button label="Try again" busy={busy === "hotspot"} onPress={openHotspot} /> : undefined}>
        {problem ? <Problem>{problem}</Problem> : null}
        {hotspot ? (
          <>
            <Card>{MODES.map((m) => (
              <Line key={m.id} title={m.title} text={m.text || undefined} end={busy === m.id ? "Saving" : hotspot.mode === m.id ? "✓" : ""}
                onPress={() => { void run(m.id, async () => setHotspot(await besideBox(box.name, (b) => b.setHotspot(m.id)))); }} />))}</Card>
            {hotspot.mode === "off" ? null : (
              <>
                <Card>
                  <Line title={hotspot.active ? "The box's Wi-Fi is on" : "The box's Wi-Fi is off now"}
                    text={hotspot.active ? "Join it in the phone's Wi-Fi settings" : hotspot.mode === "auto" ? "It comes on when the box has no Wi-Fi" : undefined} />
                  <Line title="Wi-Fi name" end={hotspot.ssid} />
                  <Line title="Password" end={hotspot.password} />
                </Card>
                <Note>The picture is not encrypted on the box's own Wi-Fi. Only people who know this password can join it.</Note>
              </>
            )}
          </>
        ) : busy ? <Note>Connecting by Bluetooth. Stay next to the box.</Note> : null}
      </Page>
    );
  }
  return (
    <Page title={title} text={box.online ? "Box online" : "Box offline"} back={() => router.back()}>
      {problem ? <Problem>{problem}</Problem> : null}
      <Card>
        <Line title="People" text="Give others access to this PC" end={people ? `${people.length || "Only you"}  ›` : "›"} onPress={openPeople} />
        <Line title={POWER_SETUP_ROW} text="Power cable or network" end="›" onPress={openPower} />
        <Line title="Keep it running" text="Turn it back on, start AI tools" end="›" onPress={() => router.push({ pathname: "/pc-keep", params: { id: box.id } })} />
        <Line title="Internet" text="How the box is online, SIM and the PC's cable" end="›" onPress={openNetwork} />
        <Line title="Box hotspot" text="For places without Wi-Fi" end="›" onPress={openHotspot} />
        <Line title="Phones" text="That can use the box without internet" end="›" onPress={openPhones} />
        <Line title="Name" end={`${title}  ›`} onPress={() => { setName(title); show("name"); }} />
        <Line title="Change Wi-Fi" end="›" onPress={() => router.push("/add-box")} />
      </Card>
      {allowance ? (
        <Card><Line title="Video through our servers" text="Only counts when phone and box can't connect directly" end={`${allowance.leftGb} GB left`} /></Card>
      ) : null}
      <Button kind="danger" label="Remove this box" busy={busy === "remove"} onPress={() => Alert.alert(`Remove ${title}?`, "You and everyone you gave access can't reach this PC any more.", [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => { void run("remove", async () => {
          // Only from the account: the box keeps its software, so it can be set up again.
          const stop = new AbortController();
          const timer = setTimeout(() => stop.abort(), 15000); // a fetch has no time limit of its own
          const res = await fetch(`${getConvexSiteUrlSync()}/devices/remove`, {
            method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: box.id }), signal: stop.signal,
          }).catch(() => null).finally(() => clearTimeout(timer));
          if (!res?.ok) throw new Error("The box was not removed. Check the phone's internet and try again.");
          await refreshDevices();
          router.replace("/pcs");
        }); } },
      ])} />
    </Page>
  );
}
