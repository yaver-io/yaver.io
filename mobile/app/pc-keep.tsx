// Keep a PC running: turn it back on, and start AI tools on it the way a person
// at its keyboard would. Owner only. The box does the work; this screen sets it.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Switch, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useDevice } from "../src/context/DeviceContext";
import { POWER_SETUP_ROW, controlProblem } from "../src/lib/pcRescue";
import { quicClient } from "../src/lib/quic";
import {
  aiStartId, boxAi, boxRecipes, followRun, presetId, presetLine, presetWarning,
  type BoxAi, type BoxAiPreset, type BoxAsk, type BoxKeepUp,
} from "../src/lib/boxRecipes";
import { Button, Card, Field, Line, Note, Page, Problem } from "../src/components/HomeKit";

const words = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
const EMPTY: BoxAiPreset = { id: "", label: "", tool: "claude", where: "terminal" };

export default function PcKeepScreen() {
  const router = useRouter();
  const { devices, activeDevice, connectionStatus, selectDevice } = useDevice();
  const { id } = useLocalSearchParams<{ id: string }>();
  const box = devices.find((d) => d.id === id);
  const [ai, setAi] = useState<BoxAi | null>(null);
  const [keep, setKeep] = useState<BoxKeepUp | null>(null);
  const [draft, setDraft] = useState<BoxAiPreset | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");

  const ask: BoxAsk = useCallback(async (path, init, timeoutMs) => {
    if (!box) throw new Error("Box not found.");
    if (activeDevice?.id !== box.id || connectionStatus !== "connected") await selectDevice(box);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs ?? 15000);
    try {
      const res = await quicClient.agentRequest(box.id, path, {
        method: init.method, signal: stop.signal,
        ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
      }).catch(() => null);
      const reply = await res?.json().catch(() => null);
      if (!res?.ok) throw new Error(controlProblem(reply).message);
      return reply;
    } finally { clearTimeout(timer); }
  }, [box, activeDevice?.id, connectionStatus, selectDevice]);

  const run = useCallback(async (what: string, work: () => Promise<void>) => {
    setBusy(what); setProblem(""); setNote("");
    try { await work(); } catch (e) { setProblem(words(e)); }
    setBusy("");
  }, []);
  const load = useCallback(async () => { setAi(await boxAi.get(ask)); setKeep(await boxRecipes.keepUp(ask)); }, [ask]);
  useEffect(() => { if (box) void run("load", load); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [box?.id]);

  const presets = useMemo(() => ai?.presets ?? [], [ai]);
  const starts = keep?.config.start ?? [];

  if (!box) return <Page title="Box not found" back={() => router.back()}><Note>It may have been removed from your account.</Note></Page>;

  const start = (p: BoxAiPreset) => run(`start:${p.id}`, async () => {
    const plan = await boxAi.start(ask, p.id);
    const yes = await new Promise<boolean>((done) => Alert.alert(`Start ${p.label}?`,
      [p.where === "terminal" ? `The box opens a terminal on the PC and types:\n\n${plan.command}` : "The box opens the program through the PC's search.", presetWarning(p)].filter(Boolean).join("\n\n"),
      [{ text: "Cancel", style: "cancel", onPress: () => done(false) }, { text: "Start", style: p.skip ? "destructive" : "default", onPress: () => done(true) }]));
    if (!yes) return;
    await boxAi.start(ask, p.id, true);
    const end = await followRun(ask);
    if (end.state !== "done") throw new Error(end.error || "The box stopped before it finished.");
    setNote(p.remote ? `Started. Open ${ai?.tools.find((t) => t.id === p.tool)?.label ?? "the tool"} on your phone and look for "${p.name}".` : "Started. Open the PC's screen to see it.");
  });

  const saveAll = (list: BoxAiPreset[], what: string) => run(what, async () => { await boxAi.save(ask, list); await load(); setDraft(null); });
  const toggleStart = (p: BoxAiPreset, on: boolean) => run("keep", async () => {
    const idOf = aiStartId(p);
    await boxRecipes.setKeepUp(ask, { start: on ? [...starts.filter((s) => s !== idOf), idOf] : starts.filter((s) => s !== idOf) });
    setKeep(await boxRecipes.keepUp(ask));
  });

  if (draft) {
    const tool = ai?.tools.find((t) => t.id === draft.tool);
    const set = (change: Partial<BoxAiPreset>) => setDraft({ ...draft, ...change });
    const row = (title: string, text: string, value: boolean, onChange: (v: boolean) => void) => (
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <View style={{ flex: 1 }}><Line title={title} text={text} /></View>
        <Switch accessibilityLabel={title} value={value} onValueChange={onChange} />
      </View>
    );
    const ready = draft.label.trim() !== "" && (!draft.remote || /^[A-Za-z0-9_-]{1,40}$/.test(draft.name ?? ""));
    return (
      <Page title={draft.id ? "Change" : "New way to start"} back={() => { setProblem(""); setDraft(null); }}
        foot={<Button label="Save" off={!ready} busy={busy === "save"} onPress={() => {
          const one = { ...draft, label: draft.label.trim(), id: draft.id || presetId(draft.label, presets.map((p) => p.id)) };
          void saveAll(draft.id ? presets.map((p) => (p.id === one.id ? one : p)) : [...presets, one], "save");
        }} />}>
        {problem ? <Problem>{problem}</Problem> : null}
        <Card>
          {(ai?.tools ?? []).map((t) => (
            <Line key={t.id} title={t.label} text={ai?.found?.[t.id] ? `Found: ${ai.found[t.id]}` : undefined} end={draft.tool === t.id ? "✓" : ""}
              onPress={() => set({ tool: t.id, where: "terminal", skip: draft.skip && t.canSkip, remote: draft.remote && t.canRemote })} />
          ))}
        </Card>
        <Field label="Name" value={draft.label} onChangeText={(label) => set({ label })} autoCapitalize="sentences" />
        <Card>
          {tool?.desktop ? row("Desktop program", "Not in a terminal. No other options.", draft.where === "desktop",
            (v) => set(v ? { where: "desktop", skip: false, remote: false, dir: "" } : { where: "terminal" })) : null}
          {draft.where === "terminal" && tool?.canRemote ? row("Use it from your phone", `Continue in ${tool.label}'s own app`, !!draft.remote,
            (v) => set({ remote: v, name: v ? draft.name || presetId(box.alias || box.name) : "" })) : null}
          {draft.where === "terminal" && tool?.canSkip ? row("No permission questions", "It can change and delete files without asking", !!draft.skip, (v) => set({ skip: v })) : null}
        </Card>
        {draft.remote ? <Field label="Name shown in the tool's own app (letters, digits, - or _)" value={draft.name ?? ""} onChangeText={(name) => set({ name })} /> : null}
        {draft.where === "terminal" ? <Field label="Folder on the PC (optional)" value={draft.dir ?? ""} onChangeText={(dir) => set({ dir })} /> : null}
        {draft.id ? <Button kind="danger" label="Remove" busy={busy === "remove"} onPress={() => { void saveAll(presets.filter((p) => p.id !== draft.id), "remove"); }} /> : null}
      </Page>
    );
  }

  const up = keep?.upSec ? (keep.upSec >= 86400 ? `${Math.floor(keep.upSec / 86400)} days` : keep.upSec >= 3600 ? `${Math.floor(keep.upSec / 3600)} h` : `${Math.max(1, Math.floor(keep.upSec / 60))} min`) : "";
  return (
    <Page title="Keep it running" text="The box turns the PC back on and starts your AI tools again. Then you work from the tool's own phone app; the box is for when the PC stops."
      back={() => router.back()}>
      {problem ? <Problem>{problem}</Problem> : null}
      {note ? <Note>{note}</Note> : null}
      {keep ? (
        <Card>
          <Line title={keep.pc === "on" ? "PC is on" : keep.pc === "off" ? "PC is off" : "PC state unknown"} text={keep.pc === "on" && up ? `For ${up}` : undefined} />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1 }}><Line title="Turn it back on" text={keep.canOn ? "When it goes off by itself" : `Set up "${POWER_SETUP_ROW}" in the box settings first`} /></View>
            <Switch accessibilityLabel="Turn it back on" disabled={!keep.canOn || busy === "keep"} value={keep.config.keepOn}
              onValueChange={(keepOn) => { void run("keep", async () => { await boxRecipes.setKeepUp(ask, { keepOn }); setKeep(await boxRecipes.keepUp(ask)); }); }} />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1 }}><Line title="The PC signs in by itself" text="Needed to start tools after it comes on" /></View>
            <Switch accessibilityLabel="The PC signs in by itself" disabled={busy === "keep"} value={keep.config.signsIn}
              onValueChange={(signsIn) => { void run("keep", async () => { await boxRecipes.setKeepUp(ask, { signsIn }); setKeep(await boxRecipes.keepUp(ask)); }); }} />
          </View>
        </Card>
      ) : null}
      {presets.map((p) => (
        <Card key={p.id}>
          <Line title={p.label} text={presetLine(p, ai?.tools ?? [])} end="Change  ›" onPress={() => { setProblem(""); setDraft(p); }} />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1 }}><Line title="Start after the PC comes on" /></View>
            <Switch accessibilityLabel={`Start ${p.label} after the PC comes on`} disabled={busy === "keep"} value={starts.includes(aiStartId(p))} onValueChange={(on) => { void toggleStart(p, on); }} />
          </View>
          <Button kind="plain" label="Start now" busy={busy === `start:${p.id}`} onPress={() => { void start(p); }} />
        </Card>
      ))}
      {ai ? <Button label="Add a way to start a tool" onPress={() => { setProblem(""); setDraft(EMPTY); }} /> : null}
      {ai ? <Button kind="plain" label="Look for tools on the PC" busy={busy === "find"} onPress={() => { void run("find", async () => {
        const { found } = await boxAi.find(ask);
        const names = Object.keys(found);
        setAi({ ...ai, found });
        setNote(names.length ? `Found: ${names.join(", ")}.` : "No tool answered in the PC's terminal.");
      }); }} /> : null}
      {keep?.events.length ? <Card>{keep.events.slice(-5).reverse().map((e) => <Line key={`${e.at}${e.what}`} title={e.what} text={new Date(e.at * 1000).toLocaleString()} />)}</Card> : null}
      {busy === "load" && !ai ? <Note>Asking the box…</Note> : null}
    </Page>
  );
}
