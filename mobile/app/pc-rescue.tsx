// PC rescue: see and control a PC through its Yaver box, even when the PC's own
// software is not running (BIOS, boot menu, installer, frozen desktop).
//
// Picture: the box's HDMI capture card, polled as single JPEGs. iOS WKWebView
// cannot render multipart MJPEG in an <img> (same reason as remote-desktop.tsx).
// Input: the box's USB stick, via /kvm/*. This is NOT /rd/*, which shows the
// box's own desktop. There is no AI on this screen.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useColors } from "../src/context/ThemeContext";
import { useDevice } from "../src/context/DeviceContext";
import { quicClient } from "../src/lib/quic";
import { AppBackButton } from "../src/components/AppBackButton";
import {
  KEYS, MODIFIERS, START_KEYS, chord, controlProblem, moveAction, pointerAction, textActions,
  type ControlProblem, type KvmAction, type Modifier,
} from "../src/lib/pcRescue";

const HEARTBEAT_MS = 4000; // the stick drops a session after 10 s of silence
const RETRY_MS = 2500;

class KvmError extends Error {
  constructor(readonly problem: ControlProblem) { super(problem.message); }
}

async function kvmPost(deviceId: string, path: string, body: object = {}, timeoutMs = 15000): Promise<any> {
  let parsed: any = null;
  let ok = false;
  try {
    const res = await quicClient.agentRequest(deviceId, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, timeoutMs);
    parsed = await res.json().catch(() => null);
    ok = res.ok;
  } catch {
    throw new KvmError(controlProblem(null));
  }
  if (!ok) throw new KvmError(controlProblem(parsed));
  return parsed;
}

const asProblem = (e: unknown): ControlProblem => (e instanceof KvmError ? e.problem : controlProblem(null));

// Points are reported in picture pixels, so letterboxing never shifts a click.
function viewerHtml(frameUrl: string): string {
  const src = JSON.stringify(frameUrl).replace(/</g, "\\u003c");
  return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden;touch-action:none}
img{position:fixed;inset:0;width:100%;height:100%;object-fit:contain;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}</style>
</head><body><img id="s" draggable="false"><script>
var s=document.getElementById('s'),base=${src},live=null;
function post(o){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(o))}
function setLive(v){if(v!==live){live=v;post({type:'live',live:v})}}
var fails=0;
function next(){var n=new Image(),done=false,t=setTimeout(function(){end(false)},5000);
 function end(ok){if(done)return;done=true;clearTimeout(t);
  if(ok){s.src=n.src;fails=0;setLive(true)}else if(++fails>=3)setLive(false);
  setTimeout(next,ok?120:1000)}
 n.onload=function(){end(true)};n.onerror=function(){end(false)};
 n.src=base+(base.indexOf('?')<0?'?':'&')+'t='+Date.now()}
next();
function pt(t){var w=s.naturalWidth,h=s.naturalHeight,k=Math.min(innerWidth/w,innerHeight/h);
 return {x:Math.floor((t.clientX-(innerWidth-w*k)/2)/k),y:Math.floor((t.clientY-(innerHeight-h*k)/2)/k),w:w,h:h}}
var a=null,moved=false,two=false,held=false,wy=0,lp=null;
document.addEventListener('touchstart',function(e){e.preventDefault();clearTimeout(lp);
 if(e.touches.length>1){two=true;wy=e.touches[0].clientY;return}
 two=false;moved=false;held=false;a=e.touches[0];
 lp=setTimeout(function(){if(!moved&&!two&&live){held=true;var p=pt(a);post({type:'tap',button:'right',x:p.x,y:p.y,w:p.w,h:p.h})}},600)
},{passive:false});
document.addEventListener('touchmove',function(e){e.preventDefault();var t=e.touches[0];
 if(two){var d=Math.trunc((wy-t.clientY)/24);if(d){post({type:'wheel',delta:-d});wy=t.clientY}return}
 if(a&&(Math.abs(t.clientX-a.clientX)>8||Math.abs(t.clientY-a.clientY)>8)){moved=true;clearTimeout(lp)}
},{passive:false});
document.addEventListener('touchend',function(e){e.preventDefault();clearTimeout(lp);
 if(e.touches.length||!a)return;var from=a;a=null;if(two||held||!live)return;
 var p=pt(from);if(!moved){post({type:'tap',button:'left',x:p.x,y:p.y,w:p.w,h:p.h});return}
 var q=pt(e.changedTouches[0]);post({type:'drag',x:p.x,y:p.y,x2:q.x,y2:q.y,w:p.w,h:p.h})
},{passive:false});
document.addEventListener('touchcancel',function(){clearTimeout(lp);a=null});
</script></body></html>`;
}

export default function PcRescueScreen() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { activeDevice, devices, selectDevice, connectionStatus } = useDevice();
  const deviceId = activeDevice?.id ?? null;
  const connected = Boolean(deviceId && connectionStatus === "connected");

  const [live, setLive] = useState(false);
  const [viewProblem, setViewProblem] = useState<ControlProblem | null>(null);
  const [wantControl, setWantControl] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [problem, setProblem] = useState<ControlProblem | null>(null);
  const [mods, setMods] = useState<Modifier[]>([]);
  const [text, setText] = useState("");
  const [repeating, setRepeating] = useState<string | null>(null);
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const sessionRef = useRef<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const repeatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const frameUrl = useMemo(() => (connected ? quicClient.captureFrameUrl() : null), [connected, deviceId]);
  const html = useMemo(() => (frameUrl ? viewerHtml(frameUrl) : null), [frameUrl]);

  const stopRepeatLabel = useCallback(() => {
    if (repeatTimer.current) clearTimeout(repeatTimer.current);
    repeatTimer.current = null;
    setRepeating(null);
  }, []);

  const setSession = useCallback((id: string | null) => {
    sessionRef.current = id;
    setSessionId(id);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    return () => sub.remove();
  }, []);

  // A different PC never inherits control, held keys, or typed text.
  useEffect(() => {
    setWantControl(false);
    setLive(false);
    setProblem(null);
    setMods([]);
    setText("");
    stopRepeatLabel();
    return stopRepeatLabel;
  }, [deviceId, stopRepeatLabel]);

  // Start the picture, and restart it whenever it stops.
  useEffect(() => {
    if (!connected || !deviceId || !foreground || live) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      try {
        await kvmPost(deviceId, "/kvm/view", {}, 20000);
        if (!gone) setViewProblem(null);
      } catch (e) {
        if (!gone) setViewProblem(asProblem(e));
      }
      if (!gone) timer = setTimeout(start, 5000);
    };
    void start();
    return () => { gone = true; if (timer) clearTimeout(timer); };
  }, [connected, deviceId, foreground, live]);

  // Hold control while wanted. Retries through a PC restart, but never against
  // another device that took over.
  useEffect(() => {
    if (!wantControl || !connected || !deviceId || !foreground) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = async () => {
      let wait = HEARTBEAT_MS;
      try {
        const held = sessionRef.current;
        if (held) {
          await kvmPost(deviceId, "/kvm/session/heartbeat", { sessionId: held });
        } else {
          const opened = await kvmPost(deviceId, "/kvm/session/open");
          if (gone) {
            void kvmPost(deviceId, "/kvm/session/close").catch(() => {});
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
      // Only close a session we still hold; closing another device's would
      // take control away from it.
      if (sessionRef.current) void kvmPost(deviceId, "/kvm/session/close").catch(() => {});
      setSession(null);
    };
  }, [wantControl, connected, deviceId, foreground, setSession]);

  // One action at a time, in order: the stick rejects out-of-order input.
  const send = useCallback((action: KvmAction): Promise<boolean> => {
    const run = async () => {
      const held = sessionRef.current;
      if (!held || !deviceId) return false;
      try {
        await kvmPost(deviceId, "/kvm/action", { ...action, sessionId: held });
        return true;
      } catch (e) {
        const p = asProblem(e);
        setProblem(p);
        if (p.code === "KVM_TAKEN_OVER") { setSession(null); setWantControl(false); }
        else if (p.retry) setSession(null);
        return false;
      }
    };
    const result = queue.current.then(run, run);
    queue.current = result;
    return result;
  }, [deviceId, setSession]);

  const pressKey = useCallback((key: string) => {
    stopRepeatLabel();
    void send(chord(key, mods));
    setMods([]);
  }, [mods, send, stopRepeatLabel]);

  const keepPressing = useCallback(async (key: string) => {
    stopRepeatLabel();
    if (!(await send({ kind: "key_repeat", key, durationMs: 30000 }))) return;
    setRepeating(key);
    repeatTimer.current = setTimeout(() => setRepeating(null), 30000);
  }, [send, stopRepeatLabel]);

  const typeText = useCallback(async () => {
    const { actions, unsupported } = textActions(text);
    if (unsupported) {
      setProblem({ code: "KVM_TEXT_LAYOUT_UNSUPPORTED", message: `The USB stick can't type "${unsupported}". Nothing was typed.`, retry: false });
      return;
    }
    stopRepeatLabel();
    for (const a of actions) if (!(await send(a))) return; // keep the text so nothing is lost
    setText("");
  }, [send, stopRepeatLabel, text]);

  const click = useCallback((button: "left" | "right" | "middle") => {
    stopRepeatLabel();
    void send({ kind: "click", button });
  }, [send, stopRepeatLabel]);

  // Touchpad: movement piles up while one step is in flight, so a slow network
  // makes the pointer jump further instead of falling behind.
  const pad = useRef({ x: 0, y: 0, lastX: 0, lastY: 0, busy: false });
  const flushPad = useCallback(async () => {
    const p = pad.current;
    if (p.busy) return;
    p.busy = true;
    try {
      for (;;) {
        const { action, restX, restY } = moveAction(p.x, p.y);
        if (!action) break;
        p.x = restX;
        p.y = restY;
        if (!(await send(action))) { p.x = 0; p.y = 0; break; }
      }
    } finally {
      p.busy = false;
    }
  }, [send]);
  const touchpad = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false, // the page must not scroll away
    onPanResponderGrant: () => { pad.current.lastX = 0; pad.current.lastY = 0; stopRepeatLabel(); },
    onPanResponderMove: (_e, g) => {
      const p = pad.current;
      p.x += (g.dx - p.lastX) * 1.6;
      p.y += (g.dy - p.lastY) * 1.6;
      p.lastX = g.dx;
      p.lastY = g.dy;
      void flushPad();
    },
    onPanResponderRelease: (_e, g) => { if (Math.abs(g.dx) < 5 && Math.abs(g.dy) < 5) click("left"); },
  }), [click, flushPad, stopRepeatLabel]);

  const askCtrlAltDel = useCallback(() => {
    Alert.alert("Send Ctrl+Alt+Del?", "Some PCs restart at once and lose unsaved work.", [
      { text: "Cancel", style: "cancel" },
      { text: "Send", style: "destructive", onPress: () => { stopRepeatLabel(); void send(chord("delete", ["ctrl", "alt"])); } },
    ]);
  }, [send, stopRepeatLabel]);

  const onMessage = useCallback((e: WebViewMessageEvent) => {
    let m: any;
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m?.type === "live") { setLive(Boolean(m.live)); return; }
    if (!sessionRef.current || !["tap", "drag", "wheel"].includes(m?.type)) return;
    const action = pointerAction(m);
    if (action) { stopRepeatLabel(); void send(action); }
  }, [send, stopRepeatLabel]);

  const ready = Boolean(sessionId);
  const notice = problem?.message ?? (!live ? viewProblem?.message : undefined);
  const key = (label: string, onPress: () => void, on = false, id = label) => (
    <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on, disabled: !ready }}
      disabled={!ready} onPress={onPress}
      style={[styles.key, { borderColor: c.border, backgroundColor: on ? "#1f2bd6" : c.bgCard, opacity: ready ? 1 : 0.45 }]}>
      <Text style={[styles.keyText, { color: on ? "#fff" : c.textPrimary }]}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} />
        <Text style={[styles.title, { color: c.textPrimary }]} numberOfLines={1}>
          {activeDevice ? activeDevice.alias || activeDevice.name : "My PCs"}
        </Text>
        <Pressable accessibilityRole="button" disabled={!connected}
          onPress={() => { setProblem(null); setWantControl((v) => !v); }}
          style={[styles.control, { backgroundColor: wantControl ? "#b3261e" : "#1f2bd6", opacity: connected ? 1 : 0.45 }]}>
          <Text style={styles.controlText}>{wantControl ? "Stop" : "Control"}</Text>
        </Pressable>
      </View>

      {devices.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.row}>
          {devices.map((d) => (
            <Pressable key={d.id} accessibilityRole="button" onPress={() => { if (d.id !== deviceId) selectDevice(d).catch(() => {}); }}
              style={[styles.key, { borderColor: d.id === deviceId ? "#1f2bd6" : c.border, backgroundColor: c.bgCard }]}>
              <Text style={[styles.keyText, { color: c.textPrimary }]}>{d.online ? "● " : "○ "}{d.alias || d.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={styles.screen}>
        {html ? (
          <WebView key={frameUrl} source={{ html }} originWhitelist={["*"]} style={{ flex: 1, backgroundColor: "#000" }}
            scrollEnabled={false} javaScriptEnabled domStorageEnabled={false} onMessage={onMessage} />
        ) : null}
        {!live ? (
          <View style={styles.overlay} pointerEvents="none">
            {connected ? <ActivityIndicator color="#fff" /> : null}
            <Text style={styles.overlayText}>{connected ? "Waiting for the PC's picture…" : "Choose a PC's Yaver box to connect."}</Text>
          </View>
        ) : null}
      </View>

      {notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: c.textPrimary }]}>{notice}</Text> : null}

      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
        <View {...(ready ? touchpad.panHandlers : {})} accessibilityLabel="Touchpad"
          style={[styles.pad, { borderColor: c.border, backgroundColor: c.bgCard, opacity: ready ? 1 : 0.45 }]}>
          <Text style={{ color: c.textMuted, fontSize: 15 }}>Mouse: slide to move, tap to click</Text>
        </View>
        <View style={styles.clicks}>
          {key("Left click", () => click("left"))}
          {key("Right click", () => click("right"))}
        </View>

        <View style={styles.wrap}>
          {MODIFIERS.map((m) => key(m === "win" ? "Win" : m[0].toUpperCase() + m.slice(1),
            () => setMods((v) => (v.includes(m) ? v.filter((x) => x !== m) : [...v, m])), mods.includes(m), m))}
          {KEYS.map((k) => key(k.label, () => pressKey(k.key), false, k.key))}
          {key("Ctrl+Alt+Del", askCtrlAltDel)}
        </View>

        <View style={styles.typeRow}>
          <TextInput value={text} onChangeText={setText} placeholder="Type or paste, then send" placeholderTextColor={c.textMuted}
            autoCapitalize="none" autoCorrect={false} spellCheck={false} multiline
            style={[styles.input, { color: c.textPrimary, borderColor: c.border }]} />
          {key("Send", () => { void typeText(); })}
        </View>

        <Text style={[styles.label, { color: c.textPrimary }]}>
          {repeating ? `Pressing ${repeating.toUpperCase()}. Turn the PC on or restart it now.` : "Enter BIOS: keep pressing for 30 seconds"}
        </Text>
        <View style={styles.wrap}>
          {START_KEYS.map((k) => key(k === "del" || k === "esc" ? k[0].toUpperCase() + k.slice(1) : k.toUpperCase(),
            () => { void keepPressing(k); }, repeating === k, `start-${k}`))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  title: { flex: 1, fontSize: 18, fontWeight: "700" },
  control: { minHeight: 44, justifyContent: "center", borderRadius: 10, paddingHorizontal: 18 },
  controlText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  strip: { flexGrow: 0 },
  row: { gap: 8, paddingHorizontal: 12, paddingBottom: 8 },
  screen: { width: "100%", aspectRatio: 16 / 9, maxHeight: "55%", backgroundColor: "#000" },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 10, padding: 20 },
  overlayText: { color: "#fff", fontSize: 16, textAlign: "center" },
  notice: { fontSize: 15, lineHeight: 21, paddingHorizontal: 14, paddingTop: 10 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 },
  key: { minHeight: 44, minWidth: 48, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  keyText: { fontSize: 16, fontWeight: "600" },
  pad: { height: 130, marginHorizontal: 12, marginTop: 12, borderWidth: 1, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  clicks: { flexDirection: "row", justifyContent: "center", gap: 8, paddingTop: 8 },
  typeRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12 },
  input: { flex: 1, minHeight: 44, maxHeight: 120, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  label: { fontSize: 16, fontWeight: "600", paddingHorizontal: 14, paddingTop: 18 },
});
