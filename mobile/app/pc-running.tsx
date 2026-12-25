// What is running on the PC: the box opens a terminal there, types one command
// and reads the list back from the picture. Stopping a program is typed by the
// box too, and only after a yes that shows exactly what it will type.
// Works for my own box, a box shared with me, and my box with no internet.
// The words and the sorting live in src/lib/pcRunning.ts (tested with node --test).
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, Switch, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useAuth } from "../src/context/AuthContext";
import { useColors } from "../src/context/ThemeContext";
import { useDevice } from "../src/context/DeviceContext";
import { getConvexSiteUrlSync } from "../src/lib/backendConfig";
import { AccessError, SharedBoxWay } from "../src/lib/boxAccess";
import type { DirectBoxWay } from "../src/lib/boxDirect";
import { directWay } from "../src/lib/boxDirectPhone";
import { withDeadline } from "../src/lib/connectGuard";
import { controlProblem } from "../src/lib/pcRescue";
import { quicClient } from "../src/lib/quic";
import { activityLabel, boxRecipes, type BoxAsk, type BoxProcessList, type BoxRun, type BoxScreen } from "../src/lib/boxRecipes";
import {
  RUNNING_SORTS, commandIsFor, nextSort, readingLines, runningRows, stopQuestion, stoppedNote,
  type RunningRow, type RunningSort,
} from "../src/lib/pcRunning";
import { BLUE, Button, Card, Line, Note, Page, Problem } from "../src/components/HomeKit";

const words = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

/** A yes/no question. A browser has no Alert with buttons, so it gets its own. */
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

export default function PcRunningScreen() {
  const router = useRouter();
  const c = useColors();
  const { token, user } = useAuth();
  const { devices, activeDevice, connectionStatus, selectDevice } = useDevice();
  const { id, shared, direct, name } = useLocalSearchParams<{ id?: string; shared?: string; direct?: string; name?: string }>();
  const box = id ? devices.find((d) => d.id === id) : undefined;
  const pcName = shared || direct ? name || "the PC" : box ? box.alias || box.name : "the PC";

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const guest = useMemo(() => (shared ? new SharedBoxWay(shared, getConvexSiteUrlSync(), () => tokenRef.current,
    () => quicClient.relayServersSnapshot.map((r) => r.httpUrl)) : null), [shared]);
  const directBox = useRef<DirectBoxWay | null>(null);
  useEffect(() => () => { directBox.current?.close(); directBox.current = null; }, [direct]);

  // One request to the box. Every way has its own time limit; none waits for ever.
  const ask: BoxAsk = useCallback(async (path, init, timeoutMs = 15000) => {
    const req: RequestInit = {
      method: init.method,
      ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
    };
    let res: Response;
    try {
      if (guest) {
        res = await guest.request(path, req, timeoutMs);
      } else if (direct) {
        if (!directBox.current && user?.id) directBox.current = await directWay(user.id, direct);
        if (!directBox.current) throw new Error("This phone has not used this box before. Open the PC once while the phone and the box have internet.");
        res = await directBox.current.request(path, req, timeoutMs);
      } else {
        if (!box) throw new Error("Box not found.");
        if (activeDevice?.id !== box.id || connectionStatus !== "connected") {
          await withDeadline(selectDevice(box).then(() => true).catch(() => false), 20000, false);
        }
        res = await quicClient.agentRequest(box.id, path, req, timeoutMs);
      }
    } catch (e) {
      if (e instanceof AccessError && e.code === "NO_ACCESS") throw new Error(controlProblem({ code: "KVM_ACCESS_ENDED" }).message);
      if (e instanceof Error && /^(This phone|Box not found)/.test(e.message)) throw e;
      throw new Error(controlProblem(null).message);
    }
    const reply = await res.json().catch(() => null);
    // An older box does not know this address at all.
    if (!res.ok) throw new Error(controlProblem(res.status === 404 ? { code: "KVM_RECIPE_UNKNOWN" } : reply).message);
    return reply;
  }, [guest, direct, user?.id, box, activeDevice?.id, connectionStatus, selectDevice]);

  const [list, setList] = useState<BoxProcessList | null>(null);
  const [readAt, setReadAt] = useState(0);
  const [sort, setSort] = useState<RunningSort>("cpu");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const [screen, setScreen] = useState<BoxScreen | null>(null);
  const [reading, setReading] = useState(0); // when the read began, 0 = not reading
  const [now, setNow] = useState(0);
  const [run, setRun] = useState<BoxRun | null>(null);
  const waiting = useRef<{ stop: () => void } | null>(null);
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; waiting.current?.stop(); }; }, []);

  // "Still for 12 min": whether the PC's picture moves. Asked now and then, never in the way.
  const looking = useRef(false);
  const lookAtScreen = useCallback(async () => {
    if (looking.current) return;
    looking.current = true;
    try { const s = await boxRecipes.screen(ask); if (!gone.current) setScreen(s); } catch { /* the list says what is wrong */ }
    looking.current = false;
  }, [ask]);
  const reachable = Boolean(guest || direct || box);
  useEffect(() => {
    if (!reachable || reading) return;
    void lookAtScreen();
    const again = setInterval(() => { void lookAtScreen(); }, 15000);
    return () => clearInterval(again);
  }, [reachable, reading, lookAtScreen]);

  useEffect(() => {
    if (!reading) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [reading]);

  const read = useCallback(async () => {
    if (waiting.current) return;
    setProblem(""); setNote(""); setRun(null); setReading(Date.now());
    let stopped = false;
    const gaveUp = new Promise<"stopped">((done) => { waiting.current = { stop: () => { stopped = true; done("stopped"); } }; });
    // What the box is doing right now, so the wait is never a blank spinner.
    let asking = false;
    const follow = setInterval(() => {
      if (asking || stopped) return;
      asking = true;
      void boxRecipes.progress(ask).then((r) => { if (!stopped && !gone.current) setRun(r?.run ?? null); }).catch(() => {}).finally(() => { asking = false; });
    }, 2000);
    try {
      const got = await Promise.race([boxRecipes.processes(ask), gaveUp]);
      if (gone.current) return;
      if (got === "stopped") {
        setNote("You stopped waiting, and the box was told to stop typing. A terminal may still be open on the PC. Look at its screen.");
        return;
      }
      setList(got);
      setReadAt(Date.now());
    } catch (e) {
      if (!gone.current && !stopped) setProblem(words(e));
    } finally {
      clearInterval(follow);
      waiting.current = null;
      if (!gone.current) { setReading(0); setRun(null); }
    }
  }, [ask]);
  const stopWaiting = useCallback(() => {
    waiting.current?.stop();
    void boxRecipes.stop(ask).catch(() => {}); // the box stops typing; nothing is left half typed for long
  }, [ask]);

  const stopProgram = useCallback(async (row: RunningRow) => {
    setBusy(`stop:${row.pid}`); setProblem(""); setNote("");
    try {
      // First only ask the box what it would type. Nothing is typed yet.
      const plan = await boxRecipes.stopProcess(ask, row.pid, { force });
      if (!commandIsFor(plan?.command, row.pid)) throw new Error("The box did not say what it would type. Nothing was typed.");
      const q = stopQuestion(row, plan.command, force);
      if (!(await askYes(q.title, q.text, q.yes))) return;
      const did = await boxRecipes.stopProcess(ask, row.pid, { force, sure: true });
      if (!did?.typed) throw new Error("The box did not type the command. Nothing was stopped.");
      if (!gone.current) setNote(stoppedNote(row.name, did.command || plan.command));
    } catch (e) {
      if (!gone.current) setProblem(words(e));
    } finally {
      if (!gone.current) setBusy("");
    }
  }, [ask, force]);

  const rows = useMemo(() => (list ? runningRows(list, sort) : []), [list, sort]);

  if (!reachable) return <Page title="Box not found" back={() => router.back()}><Note>It may have been removed from your account.</Note></Page>;

  const wait = reading ? readingLines(Math.max(0, now - reading), run?.recipe === "list-programs" ? run : null) : null;
  const activity = screen ? activityLabel(screen) : "";
  const pictureText = !screen ? "" : screen.kind === "bios" ? "The PC is in its BIOS. The list can be read after its system has started."
    : screen.kind === "black" ? "The screen is black. The PC may be off or asleep."
    : !screen.picture ? "No picture from the PC. Check the HDMI cable and that the PC is on." : "";
  const foot = reading
    ? <Button kind="plain" label="Stop waiting" onPress={stopWaiting} />
    : <Button label={list ? "Read the list again" : "Read the list"} off={busy !== ""} onPress={() => { void read(); }} />;

  return (
    <Page title="What is running" text={`On ${pcName}`} back={() => router.back()} foot={foot}>
      {problem ? <Problem>{problem}</Problem> : null}
      {note ? <Note>{note}</Note> : null}
      {activity || pictureText ? (
        <Card><Line title={activity || "The PC's screen"} text={pictureText || (screen?.activity === "idle" ? "Nothing on the PC's screen has changed" : "The PC's screen is changing")} /></Card>
      ) : null}
      {wait ? (
        <Card>
          <View accessibilityLiveRegion="polite" style={{ paddingVertical: 12, gap: 4 }}>
            <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>{wait.title}</Text>
            <Text style={{ color: c.textMuted, fontSize: 15, lineHeight: 21 }}>{wait.text}</Text>
            {run?.recipe === "list-programs" && run.typed ? (
              <Text style={{ color: c.textMuted, fontSize: 13, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }} numberOfLines={3}>{run.typed}</Text>
            ) : null}
          </View>
        </Card>
      ) : null}
      {!list && !reading ? (
        <Note>The box opens a terminal on the PC, types one command and reads the answer from the picture. The PC must be signed in. You can watch it on the PC's screen.</Note>
      ) : null}
      {list && !reading ? (
        <>
          <Card>
            <Line title="Sorted by" end={`${RUNNING_SORTS.find((x) => x.id === sort)?.label ?? ""}  ›`} onPress={() => setSort(nextSort(sort))} />
            <View style={{ minHeight: 58, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.textPrimary, fontSize: 17, fontWeight: "600" }}>Force stop</Text>
                <Text style={{ color: c.textMuted, fontSize: 15 }}>For a program that does not answer. It cannot save its work.</Text>
              </View>
              <Switch accessibilityLabel="Force stop" value={force} onValueChange={setForce} trackColor={{ true: BLUE }} />
            </View>
          </Card>
          {rows.length ? (
            <Card>{rows.map((r) => (
              <Line key={r.pid} title={r.name} text={`${r.line} · number ${r.pid}`}
                end={busy === `stop:${r.pid}` ? "Asking" : "Stop  ›"} onPress={busy ? undefined : () => { void stopProgram(r); }} />
            ))}</Card>
          ) : <Note>The box read the picture but found no program in it. Read the list again.</Note>}
          {readAt ? <Note>{`Read at ${new Date(readAt).toLocaleTimeString()}. The terminal stays open on the PC; the box types a stop command into it.`}</Note> : null}
        </>
      ) : null}
    </Page>
  );
}
