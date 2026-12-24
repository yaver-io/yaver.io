// Add a box: power, find by Bluetooth, Wi-Fi, done. The QR label is the backup.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import * as SecureStore from "expo-secure-store";
import ProvisionScanner from "../src/components/ProvisionScanner";
import { useAuth } from "../src/context/AuthContext";
import { useDevice } from "../src/context/DeviceContext";
import { connectBox, findBoxes, type FoundBox } from "../src/lib/boxLink";
import { BoxError, BoxSetup, type BoxWifi } from "../src/lib/boxSetup";
import { encryptTokenForDevice } from "../src/lib/encryptedPair";
import { claimProvisionedDevice, type ProvisionClaim } from "../src/lib/provisionClaim";
import { BLUE, BoxPicture, Button, Card, Field, Line, Note, Page, Problem } from "../src/components/HomeKit";

type Step = "power" | "scan" | "find" | "wifi" | "join" | "owner" | "done";
const words = (e: unknown) => (e instanceof BoxError ? e.message : "Something went wrong. Try again.");
const keyName = (box: string) => `yaver-box-${box.replace(/[^A-Za-z0-9]/g, "-")}`;
const country = () => /[-_]([A-Z]{2})\b/.exec(Intl.DateTimeFormat().resolvedOptions().locale)?.[1];

export default function AddBoxScreen() {
  const router = useRouter();
  const { token } = useAuth();
  const { refreshDevices } = useDevice();
  const [step, setStep] = useState<Step>("power");
  const [found, setFound] = useState<FoundBox[]>([]);
  const [slow, setSlow] = useState(false);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [networks, setNetworks] = useState<BoxWifi[]>([]);
  const [chosen, setChosen] = useState<BoxWifi | null>(null);
  const [password, setPassword] = useState("");
  const box = useRef<BoxSetup | null>(null);
  const label = useRef<ProvisionClaim | null>(null);
  const alive = useRef(true);

  useEffect(() => { alive.current = true; return () => { alive.current = false; box.current?.close(); }; }, []);

  useEffect(() => {
    if (step !== "find" || busy) return;
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), 15000);
    const stop = findBoxes(
      (b) => setFound((all) => [...all.filter((x) => x.id !== b.id), b].sort((x, y) => Number(y.near) - Number(x.near) || x.name.localeCompare(y.name))),
      (e) => setProblem(e.message));
    return () => { clearTimeout(timer); stop(); };
  }, [step, busy]);

  const run = useCallback(async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem("");
    try { await work(); } catch (e) { if (alive.current) setProblem(words(e)); }
    if (alive.current) setBusy("");
  }, []);

  const loadWifi = useCallback(async () => {
    const list = await box.current!.wifiList();
    setNetworks(list);
  }, []);

  const connect = (b: FoundBox) => run(b.id, async () => {
    box.current?.close();
    const link = await connectBox(b.id);
    try {
      const key = await SecureStore.getItemAsync(keyName(b.name)).catch(() => null);
      box.current = await BoxSetup.open(link, {
        key: label.current?.claimSecret || key || undefined,
        labelKey: label.current?.publicKeyB64Url, labelDeviceId: label.current?.deviceId,
      });
      await loadWifi();
    } catch (e) { link.close(); box.current = null; throw e; }
    setChosen(null);
    setStep("wifi");
  });

  const finish = async () => {
    const b = box.current!;
    if (b.hello.state === "owned") { setStep("done"); void refreshDevices(); return; }
    setStep("owner");
    if (!token) throw new BoxError("SIGNED_OUT", "Sign in again, then add the box.");
    const owner = await b.owner();
    await SecureStore.setItemAsync(keyName(b.hello.name), owner.setupKey);
    if (owner.way === "claim") {
      // Only this app's own server is used. An address offered by the box is ignored,
      // so a false box nearby can never collect the sign-in.
      const done = await claimProvisionedDevice(token, { deviceId: owner.deviceId!, claimSecret: owner.claimSecret! }, owner.name);
      if (!done.ok) throw new BoxError("CLAIM", "The box was not added to your account. Check the phone's internet and try again.");
    } else {
      await b.pair(encryptTokenForDevice(token, owner.publicKey!));
    }
    void refreshDevices();
    setStep("done");
  };
  const join = () => run("join", async () => {
    setStep("join");
    try {
      const got = await box.current!.wifiJoin(chosen!.ssid, chosen!.locked ? password : "", country());
      if (!got.online) throw new BoxError("NO_INTERNET", "The box joined the Wi-Fi, but this Wi-Fi has no internet.");
    } catch (e) { setStep("wifi"); throw e; }
    setPassword("");
    await finish();
  });
  const cable = () => run("cable", async () => {
    if (!(await box.current!.online()).online) throw new BoxError("NO_CABLE", "The box has no internet by cable. Check the network cable.");
    await finish();
  });
  const leave = () => router.back();
  const scanned = (claim: ProvisionClaim) => { label.current = claim; setProblem(""); setStep("find"); };

  if (step === "scan") return <ProvisionScanner onScanned={scanned} onClose={() => setStep("power")} />;
  if (step === "power") {
    return (
      <Page title="Plug in the box" text="Use the cable from the package. Wait about a minute until the light blinks blue." back={leave}
        foot={<><Button label="The light is blinking" onPress={() => setStep("find")} />
          <Button kind="plain" label="Scan the QR code instead" onPress={() => setStep("scan")} /></>}>
        <BoxPicture light={BLUE} />
      </Page>
    );
  }
  if (step === "find") {
    return (
      <Page title={found.length ? "Choose your box" : "Looking for your box"} text="Keep the phone within 2 metres." back={() => { setProblem(""); setStep("power"); }}
        foot={slow && !found.length ? <Button kind="plain" label="Scan the QR code instead" onPress={() => setStep("scan")} /> : undefined}>
        <BoxPicture light={BLUE} />
        {problem ? <Problem>{problem}</Problem> : null}
        {found.length ? <Card>{found.map((b) => (
          <Line key={b.id} title={b.name} text={busy === b.id ? "Connecting" : b.near ? "Very close" : "Nearby"} end="›" onPress={busy ? undefined : () => { void connect(b); }} />))}</Card>
          : slow ? <Note>No box found. Is the light blinking? If the box was set up before, unplug it and plug it in again.</Note>
            : <ActivityIndicator size="large" color={BLUE} />}
      </Page>
    );
  }
  if (step === "wifi") {
    return (
      <Page title="Choose your Wi-Fi" text="The password goes straight from the phone to the box." back={() => { box.current?.close(); setProblem(""); setStep("find"); }}
        foot={<><Button label="Connect" busy={busy === "join"} off={!chosen || Boolean(busy) || (chosen.locked && password.length < 8)} onPress={() => { void join(); }} />
          <Button kind="plain" label="Use a network cable" busy={busy === "cable"} off={Boolean(busy)} onPress={() => { void cable(); }} /></>}>
        {problem ? <Problem>{problem}</Problem> : null}
        {chosen ? (
          <><Card><Line title={chosen.ssid} text={chosen.locked ? undefined : "Open, no password"} end="Change" onPress={() => { setChosen(null); setPassword(""); setProblem(""); }} /></Card>
            {chosen.locked ? <Field label={`Password for ${chosen.ssid}`} value={password} onChangeText={setPassword} secureTextEntry autoFocus onSubmitEditing={() => { if (password.length >= 8) void join(); }} /> : null}</>
        ) : (
          <><Card>{networks.map((n) => (
            <Line key={n.ssid} title={n.ssid} text={n.company ? "Needs a user name, not possible" : undefined}
              end={n.signal > 65 ? "Strong" : n.signal > 35 ? "Good" : "Weak"} onPress={n.company ? undefined : () => { setChosen(n); setProblem(""); }} />))}</Card>
            {networks.length ? null : <Note>The box sees no Wi-Fi here.</Note>}
            <Button kind="plain" label="Search again" busy={busy === "again"} off={Boolean(busy)} onPress={() => { void run("again", loadWifi); }} /></>
        )}
      </Page>
    );
  }
  if (step === "done") {
    return (
      <Page title="The box is ready" text="Now connect it to the PC. It shows on Home in about a minute."
        foot={<Button label="Go to Home" onPress={() => router.replace("/pcs")} />}>
        <BoxPicture light="#0b7a43" />
        <Card>
          <Line title="1. HDMI cable" text="From the PC's screen output to the box" />
          <Line title="2. USB stick" text="Into any USB port of the PC" />
          <Line title="3. Hold the stick's button for 3 seconds" text="Always allows this box to control the PC" />
        </Card>
      </Page>
    );
  }
  return (
    <Page title="Almost there" text={step === "join" ? "The box joins the Wi-Fi. Up to a minute." : "Adding the box to your account."}
      foot={problem ? <Button label="Try again" busy={Boolean(busy)} onPress={() => { void run("owner", finish); }} /> : undefined}>
      <BoxPicture light={BLUE} />
      {problem ? <Problem>{problem}</Problem> : <View style={{ paddingTop: 20 }}><ActivityIndicator size="large" color={BLUE} /></View>}
    </Page>
  );
}
