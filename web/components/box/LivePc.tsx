"use client";

// Live PC: see and control a PC through its Yaver Box from a browser, even
// when the PC's own software is not running (BIOS, boot menu, frozen desktop).
//
// Picture: live video straight from the box (/kvm/live). Until it runs, and
// whenever it can't, the capture card is read as single pictures.
// Input: the box's USB stick, via /kvm/*. The same behaviour and wording as the
// phone screen mobile/app/pc-rescue.tsx; the rules live in web/lib/boxLive.ts.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DRAG_FROM_PX, KEY_BAR, buttonName, controlProblem, dragAction, keyAction, picturePoint, powerChoices,
  powerLabel, releaseWatcher, statusLine, tapAction, wheelSteps,
  type BoxAction, type BoxScreen, type ControlProblem, type PowerDo, type PowerState,
} from "@/lib/boxLive";
import { MORE_KEYS, keySpoken } from "@/lib/boxMore";
import { asProblem, boxAsk, boxAskRaw, boxFrame, framePauseMs, type BoxLine } from "./boxWay";
import { BLUE, Button, GRAY, INK, PALE, QuestionBar, RED, type Ask as AskBox, type AskRaw, type Question } from "./kit";
import KeepPanel from "./KeepPanel";
import RunningPanel from "./RunningPanel";
import PhonesPanel from "./PhonesPanel";

/** The PC this page shows, and how to reach its box. */
export type LiveTarget = {
  id: string;
  name: string;
  /** True for a PC somebody else shared with me: screen, keys and power only. */
  guest: boolean;
  open: () => Promise<BoxLine>;
  close: () => void;
};

const HEARTBEAT_MS = 4000; // the stick drops control after 10 s of silence
const RETRY_MS = 2500;
const NO_ANSWER = "The box didn't answer. Check its power and Wi-Fi.";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Panel = "" | "power" | "paste" | "keys" | "running" | "keep" | "phones";

export default function LivePc({ target }: { target: LiveTarget }) {
  const targetRef = useRef(target);
  targetRef.current = target;
  const deviceId = target.id;

  const [client, setClient] = useState<BoxLine | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [visible, setVisible] = useState(true);

  const [live, setLive] = useState(false);
  const [video, setVideo] = useState(false);
  const [videoTry, setVideoTry] = useState(0);
  const [videoOver, setVideoOver] = useState(false); // this month's video through our servers is used up
  const [viewProblem, setViewProblem] = useState<ControlProblem | null>(null);

  const [wantControl, setWantControl] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [problem, setProblem] = useState<ControlProblem | null>(null);
  const [keyboard, setKeyboard] = useState(false);

  const [screen, setScreen] = useState<BoxScreen | null>(null);
  const [power, setPower] = useState<PowerState | null>(null);
  const [panel, setPanel] = useState<Panel>("");
  const powerOpen = panel === "power";
  const pasteOpen = panel === "paste";
  const setPowerOpen = useCallback((open: boolean) => setPanel((p) => (open ? "power" : p === "power" ? "" : p)), []);
  const setPasteOpen = useCallback((open: boolean) => setPanel((p) => (open ? "paste" : p === "paste" ? "" : p)), []);
  const [ask, setAsk] = useState<Question | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [typing, setTyping] = useState(false);
  const [full, setFull] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const frameUrl = useRef("");
  const videoOn = useRef(false);
  const sessionRef = useRef<string | null>(null);
  const keyboardRef = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  const wheelRest = useRef(0);
  const press = useRef<{ cx: number; cy: number; button: "left" | "middle" | "right"; point: ReturnType<typeof picturePoint> } | null>(null);
  const ctrlKeys = useMemo(() => releaseWatcher(), []);

  const ready = Boolean(sessionId);

  const setSession = useCallback((id: string | null) => {
    sessionRef.current = id;
    setSessionId(id);
  }, []);

  // ── Reaching the box ────────────────────────────────────────────────────
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let off: (() => void) | undefined;
    const open = async () => {
      try {
        const c = await targetRef.current.open();
        if (gone) return;
        off = c.on("connectionState", (s) => setConnected(s === "connected"));
        setClient(c);
        setConnected(c.isConnected);
        setConnectError("");
      } catch (e) {
        if (gone) return;
        // Says why, and stops asking when asking again cannot help (access ended, signed out).
        const p = asProblem(e);
        setConnectError(p.message || NO_ANSWER);
        if (p.retry) timer = setTimeout(open, 5000);
      }
    };
    void open();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
      off?.();
      setClient(null);
      setConnected(false);
      targetRef.current.close();
    };
  }, [deviceId]);

  // No video and no control for a page nobody looks at.
  useEffect(() => {
    const seen = () => setVisible(document.visibilityState !== "hidden");
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, []);

  const on = Boolean(client && connected && visible);

  // ── Picture: single pictures ────────────────────────────────────────────
  useEffect(() => {
    if (!client || !on) return;
    let gone = false;
    let fails = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = async () => {
      if (gone) return;
      if (videoOn.current) { timer = setTimeout(next, 500); return; }
      let ok = false;
      try {
        const url = await boxFrame(client);
        if (gone || videoOn.current || !img.current) URL.revokeObjectURL(url);
        else {
          const old = frameUrl.current;
          frameUrl.current = url;
          img.current.src = url;
          if (old) URL.revokeObjectURL(old);
          ok = true;
        }
      } catch { /* counted below */ }
      if (gone) return;
      if (ok) { fails = 0; setLive(true); } else if (!videoOn.current && ++fails >= 3) setLive(false);
      timer = setTimeout(next, ok ? framePauseMs(client) : 1000);
    };
    void next();
    return () => { gone = true; if (timer) clearTimeout(timer); setLive(false); };
  }, [client, on]);
  useEffect(() => () => { if (frameUrl.current) URL.revokeObjectURL(frameUrl.current); }, []);

  // Start the picture, and restart it whenever it stops.
  useEffect(() => {
    if (!client || !on || live) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      try {
        await boxAsk(client, "/kvm/view", { method: "POST", body: {} }, 20000);
        if (!gone) setViewProblem(null);
      } catch (e) {
        if (!gone) setViewProblem(asProblem(e));
      }
      if (!gone) timer = setTimeout(start, 5000);
    };
    void start();
    return () => { gone = true; if (timer) clearTimeout(timer); };
  }, [client, on, live]);

  // ── Picture: live video ─────────────────────────────────────────────────
  // Asked for once pictures arrive, and again a minute after it stops. Any
  // failure goes back to single pictures.
  useEffect(() => {
    if (!client || !on || !live || typeof RTCPeerConnection === "undefined") return;
    let over = false;
    let pc: RTCPeerConnection | null = null;
    let watch: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const stop = (again: boolean) => {
      if (over) return;
      over = true;
      if (watch) clearInterval(watch);
      try { pc?.close(); } catch { /* already closed */ }
      if (vid.current) vid.current.srcObject = null;
      videoOn.current = false;
      setVideo(false);
      if (again) retry = setTimeout(() => setVideoTry((n) => n + 1), 60_000);
    };
    void (async () => {
      try {
        const ice = await boxAsk(client, "/kvm/ice", { method: "GET" }, 10000);
        if (over) return;
        setVideoOver(Boolean(ice?.limit));
        const p = (pc = new RTCPeerConnection({ iceServers: ice?.iceServers ?? [] }));
        p.addTransceiver("video", { direction: "recvonly" });
        p.ontrack = (e) => {
          const v = vid.current;
          if (!v) return;
          v.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          void v.play().catch(() => {});
        };
        p.onconnectionstatechange = () => { if (p.connectionState === "failed" || p.connectionState === "closed") stop(true); };
        await p.setLocalDescription(await p.createOffer());
        // The box wants every address in the offer: wait for them, at most 2.5 s.
        await new Promise<void>((done) => {
          if (p.iceGatheringState === "complete") { done(); return; }
          const t = setTimeout(done, 2500);
          p.addEventListener("icegatheringstatechange", () => { if (p.iceGatheringState === "complete") { clearTimeout(t); done(); } });
        });
        if (over) return;
        const reply = await boxAsk(client, "/kvm/live", { method: "POST", body: { offer: p.localDescription?.sdp ?? "" } }, 15000);
        if (over) return;
        await p.setRemoteDescription({ type: "answer", sdp: String(reply?.answer ?? "") });
        // Shown only once pictures really move, and dropped when they stop for 6 s.
        // The clock of a live video runs on without pictures, so count the pictures.
        let last = -1;
        let still = 0;
        watch = setInterval(() => {
          const v = vid.current;
          if (!v) return;
          const n = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames : v.currentTime;
          if (n !== last && v.videoWidth) {
            last = n;
            still = 0;
            if (!videoOn.current) { videoOn.current = true; setVideo(true); }
            setLive(true);
          } else if (++still >= (videoOn.current ? 6 : 20)) stop(true);
        }, 1000);
      } catch {
        stop(true);
      }
    })();
    return () => { stop(false); if (retry) clearTimeout(retry); };
  }, [client, on, live, videoTry]);

  // ── Control ─────────────────────────────────────────────────────────────
  // Held while wanted. Retries through a PC restart, but never against another
  // device that took over.
  useEffect(() => {
    if (!wantControl || !client || !on) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = async () => {
      let wait = HEARTBEAT_MS;
      try {
        const held = sessionRef.current;
        if (held) {
          await boxAsk(client, "/kvm/session/heartbeat", { method: "POST", body: { sessionId: held } });
        } else {
          const opened = await boxAsk(client, "/kvm/session/open", { method: "POST", body: {} });
          if (gone) {
            void boxAsk(client, "/kvm/session/close", { method: "POST", body: {} }).catch(() => {});
            return;
          }
          setSession(String(opened?.sessionId ?? ""));
        }
        if (!gone) setProblem(null);
      } catch (e) {
        if (gone) return;
        const p = asProblem(e);
        setSession(null);
        setProblem(p);
        if (!p.retry) { setWantControl(false); return; }
        wait = RETRY_MS;
      }
      if (!gone) timer = setTimeout(step, wait);
    };
    void step();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
      // Only give back control we still hold; closing another device's would
      // take the PC away from it.
      if (sessionRef.current) void boxAsk(client, "/kvm/session/close", { method: "POST", body: {} }).catch(() => {});
      setSession(null);
    };
  }, [wantControl, client, on, setSession]);

  // One action at a time, in order: the stick rejects out-of-order input.
  const send = useCallback((action: BoxAction): Promise<boolean> => {
    const run = async () => {
      waiting.current--;
      const held = sessionRef.current;
      if (!held || !client) return false;
      try {
        await boxAsk(client, "/kvm/action", { method: "POST", body: { ...action, sessionId: held } });
        return true;
      } catch (e) {
        const p = asProblem(e);
        setProblem(p);
        if (p.code === "KVM_TAKEN_OVER") { setSession(null); setWantControl(false); }
        else if (p.retry) setSession(null);
        return false;
      }
    };
    waiting.current++;
    const result = queue.current.then(run, run);
    queue.current = result;
    return result;
  }, [client, setSession]);

  // ── Keyboard and mouse of this computer ─────────────────────────────────
  const releaseKeyboard = useCallback(() => { stage.current?.blur(); }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!ready) return;
    e.preventDefault();
    if (ctrlKeys.down(e.code)) { releaseKeyboard(); return; }
    if (e.repeat && waiting.current > 1) return; // a held key must not pile up behind a slow connection
    const action = keyAction({
      key: e.key, code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey,
      altGraph: e.getModifierState("AltGraph"),
    });
    if (action) void send(action);
  };

  const pointAt = (cx: number, cy: number) => {
    const area = stage.current?.getBoundingClientRect();
    if (!area) return null;
    const w = videoOn.current ? vid.current?.videoWidth ?? 0 : img.current?.naturalWidth ?? 0;
    const h = videoOn.current ? vid.current?.videoHeight ?? 0 : img.current?.naturalHeight ?? 0;
    return picturePoint(cx, cy, area, w, h);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    press.current = null;
    // The click that takes the keyboard is not passed on to the PC.
    if (!ready || !live || !keyboardRef.current) return;
    const button = buttonName(e.button);
    if (!button) return;
    press.current = { cx: e.clientX, cy: e.clientY, button, point: pointAt(e.clientX, e.clientY) };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const from = press.current;
    press.current = null;
    if (!from || !sessionRef.current) return;
    const moved = Math.hypot(e.clientX - from.cx, e.clientY - from.cy) >= DRAG_FROM_PX;
    const action = moved && from.button === "left"
      ? dragAction(from.point, pointAt(e.clientX, e.clientY))
      : tapAction(from.point, from.button);
    if (action) void send(action);
  };

  // The wheel must not scroll the page, which React's own listener can't stop.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!sessionRef.current || !keyboardRef.current) return;
      e.preventDefault();
      const { action, rest } = wheelSteps(wheelRest.current, e.deltaY, e.deltaMode);
      wheelRest.current = rest;
      if (action) void send(action);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [send]);

  const pressKey = useCallback((key: string) => { void send({ kind: "key", key }); }, [send]);
  const askBox = useCallback<AskBox>((path, init, timeoutMs) => {
    if (!client) return Promise.reject(new Error("no box"));
    return boxAsk(client, path, init, timeoutMs);
  }, [client]);

  const askBoxRaw = useCallback<AskRaw>((path, init, timeoutMs) => {
    if (!client) return Promise.resolve({ status: 0, body: null });
    return boxAskRaw(client, path, init, timeoutMs);
  }, [client]);

  // ── Typing a text in the PC's own keyboard layout ───────────────────────
  const typeText = useCallback(async () => {
    if (!client || !pasteText) return;
    setTyping(true);
    setProblem(null);
    try {
      await boxAsk(client, "/kvm/run", { method: "POST", body: { text: pasteText } });
      for (;;) {
        const { run } = await boxAsk(client, "/kvm/run", { method: "GET" });
        if (run?.state === "running") { await sleep(500); continue; }
        if (run?.state === "done") { setPasteText(""); setPasteOpen(false); } // otherwise keep the text so nothing is lost
        else if (run?.state === "failed") {
          const p = controlProblem({ error: run.error });
          setProblem(p.message === NO_ANSWER ? { code: p.code, message: "The box could not finish typing. Look at the PC's screen.", retry: false } : p);
        }
        break;
      }
    } catch (e) {
      setProblem(asProblem(e));
    } finally {
      setTyping(false);
    }
  }, [client, pasteText]);
  const stopTyping = useCallback(() => {
    if (client) void boxAsk(client, "/kvm/run", { method: "DELETE" }).catch(() => {});
  }, [client]);

  // ── Power ───────────────────────────────────────────────────────────────
  const loadPower = useCallback(async () => {
    if (!client) return;
    try {
      const p: PowerState = await boxAsk(client, "/kvm/power", { method: "GET" }, 10000);
      setPower(p);
      if (p.problem) setProblem(controlProblem({ error: p.problem }));
    } catch { /* the status line already says when the box is gone */ }
  }, [client]);
  useEffect(() => {
    if (!on || (!powerOpen && !power?.doing)) return;
    void loadPower();
    const timer = setInterval(() => { void loadPower(); }, 3000);
    return () => clearInterval(timer);
  }, [on, powerOpen, power?.doing, loadPower]);

  const doPower = useCallback(async (what: PowerDo, sure = false) => {
    if (!client) return;
    setProblem(null);
    try {
      await boxAsk(client, "/kvm/power", { method: "POST", body: { do: what, sure } }, 25000);
      setPowerOpen(false);
      if (what === "restart") setPower((p) => (p ? { ...p, doing: "restart" } : p));
    } catch (e) {
      const p = asProblem(e);
      if (p.code !== "KVM_POWER_UNSURE") { setProblem(p); return; }
      setAsk({
        title: "Is the PC off?", warn: "The box can't see it. If the PC is on, this turns it off.", yes: "It is off, turn it on",
        run: () => { void doPower("on", true); },
      });
    }
  }, [client]);

  // ── Idle or busy ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!client || !on) return;
    let gone = false;
    const read = () => {
      boxAsk(client, "/kvm/screen", { method: "GET" }, 8000)
        .then((s: BoxScreen) => { if (!gone) setScreen(s); })
        .catch(() => { if (!gone) setScreen(null); }); // an older box cannot tell
    };
    read();
    const timer = setInterval(read, 5000);
    return () => { gone = true; clearInterval(timer); setScreen(null); };
  }, [client, on]);

  // ── Full screen ─────────────────────────────────────────────────────────
  useEffect(() => {
    const changed = () => {
      const now = document.fullscreenElement === root.current;
      setFull(now);
      // In full screen the browser can also hand over Esc, Alt+Tab and the Windows key.
      const lock = (navigator as unknown as { keyboard?: { lock?: () => Promise<void>; unlock?: () => void } }).keyboard;
      if (now) void lock?.lock?.().catch(() => {});
      else lock?.unlock?.();
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void root.current?.requestFullscreen?.().catch(() => {});
  };

  const status = statusLine({
    connected: Boolean(client && connected), connectError, live, video, wantControl, controlling: ready, keyboard,
    problem, viewProblem, screen,
  });
  const more = power?.doing === "restart" ? "Restarting the PC. This can take two minutes."
    : live && videoOver && !video ? "This month's live video through our servers is used up. The picture updates more slowly."
    : "";
  const locked = Boolean(client && connected && !live && viewProblem?.code === "KVM_LOCKED");
  const overlay = live ? "" : !client || !connected ? (connectError || "Connecting to the box…")
    : locked ? "Locked at the box" : "Waiting for the PC's picture…";
  const name = target.name;
  const canAsk = Boolean(client && connected);

  return (
    <div ref={root} className="flex h-dvh min-h-[420px] w-full flex-col" style={{ backgroundColor: PALE, color: INK }}>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
        <Link href="/pcs" className="flex min-h-[40px] items-center rounded-lg px-2 text-[15px] font-semibold underline" style={{ color: INK }}>
          ‹ My PCs
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{name}</h1>
        {ready ? <Button label="Release keyboard" disabled={!keyboard} onClick={releaseKeyboard} /> : null}
        <Button label={wantControl ? "Stop controlling" : "Control this PC"} kind={wantControl ? "danger" : "main"} disabled={!canAsk}
          onClick={() => { setProblem(null); setWantControl((v) => !v); }} />
      </div>

      <div ref={stage} tabIndex={0} role="application"
        aria-label={`Screen of ${name}. ${ready ? "Click to send your keyboard and mouse to the PC. Press both Ctrl keys to get them back." : "Watching only."}`}
        className="relative min-h-0 flex-1 select-none overflow-hidden bg-black outline-none"
        style={{ boxShadow: keyboard && ready ? `inset 0 0 0 3px ${BLUE}` : "none", cursor: ready && live ? "crosshair" : "default", touchAction: "none" }}
        onFocus={() => { keyboardRef.current = true; setKeyboard(true); }}
        onBlur={() => { keyboardRef.current = false; setKeyboard(false); ctrlKeys.clear(); press.current = null; }}
        onKeyDown={onKeyDown} onKeyUp={(e) => ctrlKeys.up(e.code)}
        onPointerDown={onPointerDown} onPointerUp={onPointerUp}
        onContextMenu={(e) => { if (ready) e.preventDefault(); }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain"
          style={{ visibility: live && !video ? "visible" : "hidden" }} />
        <video ref={vid} muted autoPlay playsInline className="pointer-events-none absolute inset-0 h-full w-full object-contain"
          style={{ visibility: live && video ? "visible" : "hidden" }} />
        {overlay ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-base text-white">{overlay}</div>
        ) : null}
        {keyboard && ready ? (
          <div className="pointer-events-none absolute left-2 top-2 rounded px-2 py-1 text-[13px] font-semibold text-white" style={{ backgroundColor: BLUE }}>
            Your keyboard goes to the PC. Press both Ctrl keys to get it back.
          </div>
        ) : null}
      </div>

      <div role="status" aria-live="polite" className="border-t px-3 py-2 text-[15px]" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
        <span className="font-semibold" style={{ color: status.tone === "problem" ? RED : INK }}>{status.text}</span>
        {more ? <span> · {more}</span> : null}
      </div>

      {ask ? <QuestionBar ask={ask} onClose={() => setAsk(null)} /> : null}

      {powerOpen ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
          <span className="mr-2 text-[15px] font-semibold">{powerLabel(power)}</span>
          {powerChoices(power).map((c) => (
            <Button key={c.do} label={c.label} onClick={() => {
              if (c.do === "restart" && !power?.canRestart) { setProblem(controlProblem({ code: "KVM_POWER_NO_WAY_ON" })); return; }
              setAsk({ title: c.title, warn: c.warn, yes: c.yes, run: () => { void doPower(c.do); } });
            }} />
          ))}
          <Button label="Close" onClick={() => setPowerOpen(false)} />
        </div>
      ) : null}

      {pasteOpen ? (
        <div className="flex flex-wrap items-end gap-2 border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
          <label className="min-w-[240px] flex-1 text-[15px] font-semibold">
            Text to type on the PC
            <textarea value={pasteText} onChange={(e) => setPasteText(e.target.value)} rows={2} autoFocus spellCheck={false}
              placeholder="Type or paste here, then send"
              className="mt-1 block w-full rounded-lg border px-3 py-2 text-[15px] font-normal outline-none"
              style={{ borderColor: GRAY, color: INK, backgroundColor: "#fff" }} />
          </label>
          {typing ? <Button label="Stop typing" onClick={stopTyping} /> : null}
          <Button label={typing ? "Typing…" : "Type on the PC"} kind="main" disabled={!ready || typing || !pasteText} onClick={() => { void typeText(); }} />
          <Button label="Close" onClick={() => setPasteOpen(false)} />
        </div>
      ) : null}

      {panel === "keys" ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
          {MORE_KEYS.map((k) => (
            <Button key={k.key} label={k.label} name={keySpoken(k.key, k.label)} disabled={!ready} onClick={() => pressKey(k.key)} />
          ))}
          <Button label="Close" onClick={() => setPanel("")} />
          {!ready ? <span className="text-[15px]">Choose “Control this PC” first.</span> : null}
        </div>
      ) : null}

      {panel === "running" && canAsk ? <RunningPanel ask={askBox} setQuestion={setAsk} onClose={() => setPanel("")} /> : null}
      {panel === "keep" && canAsk && !target.guest ? <KeepPanel ask={askBox} setQuestion={setAsk} onClose={() => setPanel("")} pcName={name} /> : null}
      {panel === "phones" && canAsk && !target.guest ? <PhonesPanel askRaw={askBoxRaw} onClose={() => setPanel("")} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2" style={{ borderColor: GRAY }}>
        {KEY_BAR.map((k) => (
          <Button key={k.key} label={k.label} disabled={!ready} onClick={() => {
            if (!k.ask) { pressKey(k.key); return; }
            setAsk({ title: `Send ${k.label}?`, warn: "Some PCs restart at once and lose unsaved work.", yes: "Send", run: () => pressKey(k.key) });
          }} />
        ))}
        <Button label="More keys" pressed={panel === "keys"} disabled={!canAsk} onClick={() => setPanel((p) => (p === "keys" ? "" : "keys"))} />
        <Button label="Type text" pressed={pasteOpen} disabled={!canAsk} onClick={() => setPasteOpen(!pasteOpen)} />
        <span className="flex-1" />
        <Button label="What is running" pressed={panel === "running"} disabled={!canAsk} onClick={() => { setProblem(null); setPanel((p) => (p === "running" ? "" : "running")); }} />
        {target.guest ? null : (
          <>
            <Button label="Keep it running" pressed={panel === "keep"} disabled={!canAsk} onClick={() => { setProblem(null); setPanel((p) => (p === "keep" ? "" : "keep")); }} />
            <Button label="Phones" name="Phones that can use the box without internet" pressed={panel === "phones"} disabled={!canAsk} onClick={() => { setProblem(null); setPanel((p) => (p === "phones" ? "" : "phones")); }} />
          </>
        )}
        <Button label={full ? "Leave full screen" : "Full screen"} onClick={toggleFull} />
        <Button label="Power" pressed={powerOpen} disabled={!canAsk} onClick={() => { setProblem(null); setPowerOpen(!powerOpen); }} />
      </div>
      {!wantControl && canAsk ? (
        <div className="px-3 pb-2 text-[14px]">You are only watching. Choose “Control this PC” to use its keyboard and mouse.</div>
      ) : null}
    </div>
  );
}
