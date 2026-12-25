// PC rescue: see and control a PC through its Yaver box, even when the PC's own
// software is not running (BIOS, boot menu, installer, frozen desktop).
//
// Picture: live video straight from the box (/kvm/live). Until it runs, and
// whenever it can't, the capture card is polled as single JPEGs. iOS WKWebView
// cannot render multipart MJPEG in an <img> (same reason as remote-desktop.tsx).
// Input: the box's USB stick, via /kvm/*. This is NOT /rd/*, which shows the
// box's own desktop. There is no AI on this screen.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, BackHandler, Dimensions, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ScreenOrientation from "expo-screen-orientation";
import { StatusBar } from "expo-status-bar";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useColors } from "../src/context/ThemeContext";
import { useAuth } from "../src/context/AuthContext";
import { useDevice } from "../src/context/DeviceContext";
import { getConvexSiteUrlSync } from "../src/lib/backendConfig";
import { AccessError, SharedBoxWay, type BoxWay, type PowerDo, type PowerState } from "../src/lib/boxAccess";
import type { DirectBoxWay } from "../src/lib/boxDirect";
import { directWay, enrolPhone } from "../src/lib/boxDirectPhone";
import { quicClient } from "../src/lib/quic";
import { AppBackButton } from "../src/components/AppBackButton";
import { breakpoints } from "../src/theme/tokens";
import {
  BOX_LOCKED_TEXT, KEYS, MODIFIERS, PC_MAKES, RESTART_CHORD, START_KEYS, START_MS, chord, controlProblem, keyLabel, moveAction,
  pointerAction, startKey,
  type ControlProblem, type KvmAction, type Modifier, type StartGoal,
} from "../src/lib/pcRescue";
import {
  CHECK_LIST, DEFAULT_SETUP, LAYOUTS, OPEN_LIST, PC_SYSTEMS, TMUX_LIST, checkSteps, openSteps, strokeSteps, tmuxSteps, typeStrokes,
  type PcSetup, type Step,
} from "../src/lib/pcKeys";

const HEARTBEAT_MS = 4000; // the stick drops a session after 10 s of silence
const RETRY_MS = 2500;
const MENU_KEYS = ["esc", "tab", "space", "f10", "pageup", "pagedown"];
type Panel = "open" | "mouse" | "keys" | "start";
// Keys and mouse come first: they work on every PC, also before its system starts.
const PANELS: { id: Panel; label: string }[] = [
  { id: "keys", label: "Keys" }, { id: "mouse", label: "Mouse" }, { id: "start", label: "Start-up" }, { id: "open", label: "Open" },
];

class KvmError extends Error {
  constructor(readonly problem: ControlProblem) { super(problem.message); }
}

async function kvmAsk(way: BoxWay, path: string, init: RequestInit, timeoutMs: number): Promise<any> {
  let parsed: any = null;
  let ok = false;
  try {
    const res = await way.request(path, init, timeoutMs);
    parsed = await res.json().catch(() => null);
    ok = res.ok;
  } catch (e) {
    throw new KvmError(controlProblem(e instanceof AccessError && e.code === "NO_ACCESS" ? { code: "KVM_ACCESS_ENDED" } : null));
  }
  if (!ok) throw new KvmError(controlProblem(parsed));
  return parsed;
}

const kvmPost = (way: BoxWay, path: string, body: object = {}, timeoutMs = 15000) =>
  kvmAsk(way, path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, timeoutMs);

const asProblem = (e: unknown): ControlProblem => (e instanceof KvmError ? e.problem : controlProblem(null));

// Points are reported in picture pixels, so letterboxing never shifts a click.
function viewerHtml(frameUrl: string, pause: number): string {
  const src = JSON.stringify(frameUrl).replace(/</g, "\\u003c");
  return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden;touch-action:none}
img,video{position:fixed;inset:0;width:100%;height:100%;object-fit:contain;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}</style>
</head><body><img id="s" draggable="false"><video id="v" muted autoplay playsinline style="visibility:hidden"></video><script>
var s=document.getElementById('s'),v=document.getElementById('v'),base=${src},live=null,video=false,pc=null;
function post(o){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(o))}
function setLive(v){if(v!==live){live=v;post({type:'live',live:v})}}
var fails=0;
function next(){if(video){setTimeout(next,500);return}var n=new Image(),done=false,t=setTimeout(function(){end(false)},5000);
 function end(ok){if(done)return;done=true;clearTimeout(t);
  if(video){}else if(ok){s.src=n.src;fails=0;setLive(true)}else if(++fails>=3)setLive(false);
  setTimeout(next,ok?${pause}:1000)}
 n.onload=function(){end(true)};n.onerror=function(){end(false)};
 n.src=base+(base.indexOf('?')<0?'?':'&')+'t='+Date.now()}
next();
// Live video. Any failure goes back to single pictures and says so once.
function endVideo(){if(!pc)return;var p=pc;pc=null;video=false;v.style.visibility='hidden';v.srcObject=null;p.close();post({type:'video',on:false})}
function startVideo(servers){endVideo();if(!window.RTCPeerConnection){post({type:'video',on:false});return}
 try{var p=pc=new RTCPeerConnection({iceServers:servers}),sent=false,last=0,still=0;
 function send(){if(sent||pc!==p)return;sent=true;post({type:'offer',sdp:p.localDescription.sdp})}
 p.addTransceiver('video',{direction:'recvonly'});
 p.ontrack=function(e){v.srcObject=e.streams[0]||new MediaStream([e.track]);var g=v.play();g&&g.catch(function(){})};
 p.onconnectionstatechange=function(){if(pc===p&&(p.connectionState==='failed'||p.connectionState==='closed'))endVideo()};
 p.onicegatheringstatechange=function(){if(p.iceGatheringState==='complete')send()};
 p.createOffer().then(function(o){return p.setLocalDescription(o)}).then(function(){setTimeout(send,2500)}).catch(function(){if(pc===p)endVideo()});
 // Shown only once pictures really move, and dropped when they stop for 6 s.
 var watch=setInterval(function(){if(pc!==p){clearInterval(watch);return}
  // The clock of a live video runs on without pictures, so count the pictures.
  var n=v.getVideoPlaybackQuality?v.getVideoPlaybackQuality().totalVideoFrames:v.currentTime;
  if(n!==last&&v.videoWidth){last=n;still=0;if(!video){video=true;v.style.visibility='visible';post({type:'video',on:true})}setLive(true)}
  else if(++still>=(video?6:20))endVideo()},1000);
 }catch(e){endVideo()}}
function answerVideo(sdp){if(pc)pc.setRemoteDescription({type:'answer',sdp:sdp}).catch(endVideo)}
// Pinch to zoom: the picture is moved by CSS, and pt() undoes that for taps.
var z=1,zx=0,zy=0;
function place(){zx=Math.min(0,Math.max(innerWidth*(1-z),zx));zy=Math.min(0,Math.max(innerHeight*(1-z),zy));
 var c='translate('+zx+'px,'+zy+'px) scale('+z+')';s.style.transform=c;v.style.transform=c}
s.style.transformOrigin=v.style.transformOrigin='0 0';
function pt(q){var t={clientX:(q.clientX-zx)/z,clientY:(q.clientY-zy)/z},w=video?v.videoWidth:s.naturalWidth,h=video?v.videoHeight:s.naturalHeight,k=Math.min(innerWidth/w,innerHeight/h);
 return {x:Math.floor((t.clientX-(innerWidth-w*k)/2)/k),y:Math.floor((t.clientY-(innerHeight-h*k)/2)/k),w:w,h:h}}
var a=null,moved=false,two=false,held=false,wy=0,lp=null,g=null,last=null;
function grip(e){var p=e.touches[0],q=e.touches[1];return{d:Math.hypot(p.clientX-q.clientX,p.clientY-q.clientY),x:(p.clientX+q.clientX)/2,y:(p.clientY+q.clientY)/2}}
document.addEventListener('touchstart',function(e){e.preventDefault();clearTimeout(lp);
 if(e.touches.length>1){two=true;g=grip(e);g.z=z;g.pinch=z>1;wy=g.y;return}
 two=false;moved=false;held=false;a=e.touches[0];
 lp=setTimeout(function(){if(!moved&&!two&&live){held=true;var p=pt(a);post({type:'tap',button:'right',x:p.x,y:p.y,w:p.w,h:p.h})}},600)
},{passive:false});
document.addEventListener('touchmove',function(e){e.preventDefault();var t=e.touches[0];
 if(two){if(e.touches.length<2||!g)return;var n=grip(e);
  if(Math.abs(n.d-g.d)>24)g.pinch=true;
  if(g.pinch){var k=Math.min(6,Math.max(1,g.z*n.d/g.d));zx=n.x-(g.x-zx)*k/z;zy=n.y-(g.y-zy)*k/z;z=k;g.x=n.x;g.y=n.y;place();return}
  var d=Math.trunc((wy-n.y)/24);if(d){post({type:'wheel',delta:-d});wy=n.y}return}
 if(a&&(Math.abs(t.clientX-a.clientX)>8||Math.abs(t.clientY-a.clientY)>8)){moved=true;clearTimeout(lp)}
},{passive:false});
document.addEventListener('touchend',function(e){e.preventDefault();clearTimeout(lp);
 if(e.touches.length||!a)return;var from=a;a=null;if(two||held||!live)return;
 var p=pt(from),now=Date.now();
 // The second tap of a double tap lands a little beside the first; the PC wants the same spot.
 if(!moved){if(last&&now-last.t<450&&Math.hypot(from.clientX-last.cx,from.clientY-last.cy)<30)p=last.p;
  last={t:now,cx:from.clientX,cy:from.clientY,p:p};post({type:'tap',button:'left',x:p.x,y:p.y,w:p.w,h:p.h});return}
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
  const { token, user } = useAuth();
  // Somebody else's box comes with its id; my own is the connected device.
  // "direct" is my own box with no internet, for example on the box's own Wi-Fi.
  const { shared, direct, name: sharedName } = useLocalSearchParams<{ shared?: string; direct?: string; name?: string }>();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const guest = useMemo(() => (shared ? new SharedBoxWay(shared, getConvexSiteUrlSync(), () => tokenRef.current,
    () => quicClient.relayServersSnapshot.map((r) => r.httpUrl)) : null), [shared]);
  const [guestOpen, setGuestOpen] = useState(false);
  const [directBox, setDirectBox] = useState<DirectBoxWay | null>(null);
  const [directSessions, setDirectSessions] = useState(0); // each new session has a new picture address
  const [directProblem, setDirectProblem] = useState("");
  const deviceId = shared ?? direct ?? activeDevice?.id ?? null;
  const connected = direct ? directSessions > 0 : guest ? guestOpen : Boolean(deviceId && connectionStatus === "connected");
  const way = useMemo<BoxWay | null>(() => (direct ? directBox : guest ?? (deviceId ? {
    request: (path, init, timeoutMs) => quicClient.agentRequest(deviceId, path, init, timeoutMs),
    frameUrl: () => quicClient.captureFrameUrl(),
  } : null)), [direct, directBox, guest, deviceId]);

  // My own box with no internet: the phone proves itself with the key the box recorded.
  useEffect(() => {
    if (!direct || !user?.id) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let box: DirectBoxWay | null = null;
    const open = async () => {
      try {
        box ??= await directWay(user.id, direct, { onSession: () => { if (!gone) setDirectSessions((n) => n + 1); } });
        if (!box) throw new Error("This phone has not used this box before. Open the PC once while the phone and the box have internet.");
        if (gone) return;
        setDirectBox(box);
        await box.open();
        if (!gone) setDirectProblem("");
      } catch (e) {
        if (gone) return;
        setDirectProblem(e instanceof Error && e.message ? e.message : "The box did not answer. Join the box's Wi-Fi, or check its power.");
        timer = setTimeout(open, 5000);
      }
    };
    void open();
    return () => { gone = true; if (timer) clearTimeout(timer); box?.close(); setDirectBox(null); setDirectSessions(0); };
  }, [direct, user?.id]);

  // While the phone reaches my own box the normal way, the box learns this phone,
  // so the PC still opens later when neither has internet.
  const enrolled = useRef("");
  useEffect(() => {
    if (shared || direct || !connected || !way || !activeDevice || !user?.id || enrolled.current === activeDevice.id) return;
    enrolled.current = activeDevice.id;
    void enrolPhone(user.id, way, { id: activeDevice.id, name: activeDevice.alias || activeDevice.name, publicKey: activeDevice.publicKey })
      .catch(() => { enrolled.current = ""; });
  }, [shared, direct, connected, way, activeDevice, user?.id]);

  const [live, setLive] = useState(false);
  const [viewProblem, setViewProblem] = useState<ControlProblem | null>(null);
  const [wantControl, setWantControl] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [problem, setProblem] = useState<ControlProblem | null>(null);
  const [mods, setMods] = useState<Modifier[]>([]);
  const [text, setText] = useState("");
  const [panel, setPanel] = useState<Panel>("keys");
  const [setup, setSetup] = useState<PcSetup>(DEFAULT_SETUP);
  const [running, setRunning] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const [goal, setGoal] = useState<StartGoal>("boot");
  const [make, setMake] = useState<string | null>(null);
  const [byHand, setByHand] = useState(false);
  const [handKey, setHandKey] = useState<string | null>(null);
  const [inMenu, setInMenu] = useState(false);
  const [repeating, setRepeating] = useState<{ key: string; until: number } | null>(null);
  const [now, setNow] = useState(0);
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const sessionRef = useRef<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const retryVideo = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [videoOn, setVideoOn] = useState(false);

  const web = useRef<WebView>(null);
  const [videoTry, setVideoTry] = useState(0);
  const [videoOver, setVideoOver] = useState(false); // this month's relayed video is used up
  const [pageReady, setPageReady] = useState(false);
  const [powerOpen, setPowerOpen] = useState(false);
  const [power, setPower] = useState<PowerState | null>(null);

  // Full screen: only the picture, turned on its side. The phone turns back
  // upright when full screen is left, and when this screen is left.
  const [full, setFull] = useState(false);
  const fullRef = useRef(false);
  const upright = useCallback(() => {
    const { width, height } = Dimensions.get("window");
    // Tablets turn freely in this app, phones stay upright (app/_layout.tsx).
    const free = Math.min(width, height) >= breakpoints.tablet;
    void (async () => {
      try {
        if (free) await ScreenOrientation.unlockAsync();
        else await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      } catch { /* a browser, or a phone that refuses: nothing was turned */ }
    })();
  }, []);
  const setFullScreen = useCallback((on: boolean) => {
    fullRef.current = on;
    setFull(on);
    if (!on) { upright(); return; }
    // Where turning is not possible (a browser), full screen still hides the controls and fits the picture.
    void (async () => { try { await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE); } catch { /* stays as it is */ } })();
  }, [upright]);
  useEffect(() => () => { if (fullRef.current) { fullRef.current = false; upright(); } }, [upright]);
  // Android's back button leaves full screen first.
  useEffect(() => {
    if (!full) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { setFullScreen(false); return true; });
    return () => sub.remove();
  }, [full, setFullScreen]);

  // Single pictures are big: slower when they travel through our relay.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const frameUrl = useMemo(() => (connected && way ? way.frameUrl() || null : null), [connected, way, directSessions]);
  const html = useMemo(() => (frameUrl ? viewerHtml(frameUrl, guest || (!direct && quicClient.connectionMode === "relay") ? 700 : 120) : null), [frameUrl, guest, direct]);

  useEffect(() => {
    if (!guest) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = async () => {
      try { await guest.open(); if (!gone) { setViewProblem(null); setGuestOpen(true); } } catch (e) {
        if (gone) return;
        const over = e instanceof AccessError && e.code === "NO_ACCESS";
        setViewProblem(controlProblem(over ? { code: "KVM_ACCESS_ENDED" } : null));
        if (!over) timer = setTimeout(open, 5000);
      }
    };
    void open();
    return () => { gone = true; if (timer) clearTimeout(timer); setGuestOpen(false); };
  }, [guest]);

  // Ask for live video once pictures arrive, and again a minute after it stops.
  useEffect(() => {
    if (!pageReady || !live || !foreground || !way) return;
    let gone = false;
    void kvmAsk(way, "/kvm/ice", { method: "GET" }, 10000).then((r) => {
      if (gone) return;
      setVideoOver(Boolean(r?.limit));
      web.current?.injectJavaScript(`startVideo(${JSON.stringify(r?.iceServers ?? []).replace(/</g, "\\u003c")});true;`);
    }).catch(() => {}); // an older box has no live video
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageReady, foreground, way, videoTry, live]);

  // The stick stops the start-up key on any other input; keep the screen honest.
  const stopRepeatLabel = useCallback(() => setRepeating(null), []);
  useEffect(() => {
    if (!repeating) return;
    const tick = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= repeating.until) setRepeating(null);
    }, 500);
    return () => clearInterval(tick);
  }, [repeating]);

  const setSession = useCallback((id: string | null) => {
    sessionRef.current = id;
    setSessionId(id);
    if (!id) setHolding(false); // the stick lets go when control ends
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      setForeground(s === "active");
      if (s !== "active") web.current?.injectJavaScript("endVideo();true;"); // no video for a phone in a pocket
    });
    return () => sub.remove();
  }, []);

  // A different PC never inherits control, held keys, or typed text.
  useEffect(() => {
    setWantControl(false);
    setLive(false);
    setProblem(null);
    setMods([]);
    setText("");
    setByHand(false);
    setHandKey(null);
    setInMenu(false);
    setMake(null);
    setSetup(DEFAULT_SETUP);
    setPageReady(false);
    setPowerOpen(false);
    setPower(null);
    stopRepeatLabel();
    if (!deviceId) return;
    let gone = false;
    AsyncStorage.getItem(`pc-setup:${deviceId}`)
      .then((v) => { if (!gone && v) setSetup({ ...DEFAULT_SETUP, ...JSON.parse(v) }); })
      .catch(() => {});
    AsyncStorage.getItem(`pc-rescue-make:${deviceId}`)
      .then((v) => { if (!gone && v) setMake((m) => m ?? v); })
      .catch(() => {});
    return () => { gone = true; };
  }, [deviceId, stopRepeatLabel]);

  // Start the picture, and restart it whenever it stops.
  useEffect(() => {
    if (!connected || !way || !foreground || live) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      try {
        await kvmPost(way, "/kvm/view", {}, 20000);
        if (!gone) setViewProblem(null);
      } catch (e) {
        if (!gone) setViewProblem(asProblem(e));
      }
      if (!gone) timer = setTimeout(start, 5000);
    };
    void start();
    return () => { gone = true; if (timer) clearTimeout(timer); };
  }, [connected, way, foreground, live]);

  // Hold control while wanted. Retries through a PC restart, but never against
  // another device that took over.
  useEffect(() => {
    if (!wantControl || !connected || !way || !foreground) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = async () => {
      let wait = HEARTBEAT_MS;
      try {
        const held = sessionRef.current;
        if (held) {
          await kvmPost(way, "/kvm/session/heartbeat", { sessionId: held });
        } else {
          const opened = await kvmPost(way, "/kvm/session/open");
          if (gone) {
            void kvmPost(way, "/kvm/session/close").catch(() => {});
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
      if (sessionRef.current) void kvmPost(way, "/kvm/session/close").catch(() => {});
      setSession(null);
    };
  }, [wantControl, connected, way, foreground, setSession]);

  // One action at a time, in order: the stick rejects out-of-order input.
  const send = useCallback((action: KvmAction): Promise<boolean> => {
    const run = async () => {
      const held = sessionRef.current;
      if (!held || !way) return false;
      try {
        await kvmPost(way, "/kvm/action", { ...action, sessionId: held });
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
  }, [way, setSession]);

  const pressKey = useCallback((key: string) => {
    stopRepeatLabel();
    void send(chord(key, mods));
    setMods([]);
  }, [mods, send, stopRepeatLabel]);

  const bootKey = byHand ? handKey : startKey(goal, make);

  const chooseMake = useCallback((id: string) => {
    setMake(id);
    setByHand(false);
    if (deviceId) AsyncStorage.setItem(`pc-rescue-make:${deviceId}`, id).catch(() => {});
  }, [deviceId]);

  const startPressing = useCallback(async () => {
    if (!bootKey) return;
    setInMenu(false);
    if (!(await send({ kind: "key_repeat", key: bootKey, durationMs: START_MS }))) return;
    setNow(Date.now());
    setRepeating({ key: bootKey, until: Date.now() + START_MS });
  }, [bootKey, send]);

  // Any input makes the stick stop; a zero move does nothing on the PC.
  const stopPressing = useCallback(async (reached: boolean) => {
    setRepeating(null);
    setInMenu(reached);
    // The restart itself often drops the connection for a few seconds.
    for (let i = 0; i < 20; i++) {
      if (await send({ kind: "move", dx: 0, dy: 0 })) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    setProblem({ code: "KVM_STOP_UNCONFIRMED", message: "I couldn't confirm that the key stopped. It stops by itself within 90 seconds.", retry: true });
  }, [send]);

  const restartNow = useCallback(() => {
    Alert.alert("Restart the PC?", "Unsaved work on it will be lost.", [
      { text: "Cancel", style: "cancel" },
      { text: "Restart", style: "destructive", onPress: () => { void send(RESTART_CHORD); } },
    ]);
  }, [send]);

  // Several presses in a row, for example to open a program. Stops at the first
  // one that fails, and when control or the PC changes.
  const runningRef = useRef(false);
  const runSteps = useCallback(async (name: string, steps: Step[]): Promise<boolean> => {
    const session = sessionRef.current;
    if (runningRef.current || !session) return false;
    runningRef.current = true;
    setRunning(name);
    stopRepeatLabel();
    try {
      for (const step of steps) {
        if (sessionRef.current !== session) return false;
        if ("waitMs" in step) await new Promise((r) => setTimeout(r, step.waitMs));
        else if (!(await send({ kind: "strokes", strokes: step.strokes }))) return false;
      }
      return true;
    } finally {
      runningRef.current = false;
      setRunning(null);
    }
  }, [send, stopRepeatLabel]);

  const changeSetup = useCallback((next: PcSetup) => {
    setSetup(next);
    if (deviceId) AsyncStorage.setItem(`pc-setup:${deviceId}`, JSON.stringify(next)).catch(() => {});
  }, [deviceId]);

  const typeText = useCallback(async () => {
    const { strokes, unsupported } = typeStrokes(text, setup, mods);
    if (unsupported) {
      setProblem({ code: "KVM_TEXT_LAYOUT_UNSUPPORTED", message: `This PC's keyboard has no key for "${unsupported}". Nothing was typed.`, retry: false });
      return;
    }
    if (!(await runSteps("type", strokeSteps(strokes)))) return; // keep the text so nothing is lost
    setText("");
    setMods([]);
  }, [mods, runSteps, setup, text]);

  const click = useCallback((button: "left" | "right" | "middle") => {
    stopRepeatLabel();
    void send({ kind: "click", button });
  }, [send, stopRepeatLabel]);

  const hold = useCallback(async () => {
    stopRepeatLabel();
    if (await send({ kind: "button", button: "left", down: !holding })) setHolding(!holding);
  }, [holding, send, stopRepeatLabel]);

  // Touchpad: movement piles up while one step is in flight, so a slow network
  // makes the pointer jump further instead of falling behind.
  const pad = useRef({ x: 0, y: 0, lastX: 0, lastY: 0, busy: false, fingers: 1, wheel: 0 });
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
    onPanResponderGrant: () => { Object.assign(pad.current, { lastX: 0, lastY: 0, fingers: 1, wheel: 0 }); stopRepeatLabel(); },
    onPanResponderMove: (_e, g) => {
      const p = pad.current;
      if (g.numberActiveTouches > 1 || p.fingers > 1) { // two fingers scroll, until all are lifted
        p.fingers = 2;
        p.wheel += g.dy - p.lastY;
        p.lastX = g.dx;
        p.lastY = g.dy;
        const delta = Math.trunc(p.wheel / 18);
        const action = delta ? pointerAction({ type: "wheel", delta }) : null;
        if (action) { p.wheel -= delta * 18; void send(action); }
        return;
      }
      p.x += (g.dx - p.lastX) * 1.6;
      p.y += (g.dy - p.lastY) * 1.6;
      p.lastX = g.dx;
      p.lastY = g.dy;
      void flushPad();
    },
    onPanResponderRelease: (_e, g) => { if (pad.current.fingers === 1 && Math.abs(g.dx) < 5 && Math.abs(g.dy) < 5) click("left"); },
  }), [click, flushPad, send, stopRepeatLabel]);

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
    if (m?.type === "offer" && typeof m.sdp === "string" && way) {
      kvmPost(way, "/kvm/live", { offer: m.sdp }, 15000)
        .then((r) => web.current?.injectJavaScript(`answerVideo(${JSON.stringify(String(r.answer)).replace(/</g, "\\u003c")});true;`))
        .catch(() => web.current?.injectJavaScript("endVideo();true;"));
      return;
    }
    if (m?.type === "video") {
      if (retryVideo.current) clearTimeout(retryVideo.current);
      retryVideo.current = m.on ? null : setTimeout(() => setVideoTry((n) => n + 1), 60000);
      setVideoOn(Boolean(m.on));
      return;
    }
    if (!sessionRef.current || !["tap", "drag", "wheel"].includes(m?.type)) return;
    const action = pointerAction(m);
    if (action) { stopRepeatLabel(); void send(action); }
  }, [send, stopRepeatLabel, way]);
  useEffect(() => () => { if (retryVideo.current) clearTimeout(retryVideo.current); }, []);

  const loadPower = useCallback(async () => {
    if (!way) return;
    try {
      const p: PowerState = await kvmAsk(way, "/kvm/power", { method: "GET" }, 10000);
      setPower(p);
      if (p.problem) setProblem(controlProblem({ error: p.problem }));
    } catch { /* the picture area already says when the box is gone */ }
  }, [way]);
  useEffect(() => {
    if (!connected || !foreground || (!powerOpen && !power?.doing)) return;
    void loadPower();
    const timer = setInterval(() => { void loadPower(); }, 3000);
    return () => clearInterval(timer);
  }, [connected, foreground, powerOpen, power?.doing, loadPower]);

  const doPower = useCallback(async (what: PowerDo, sure = false) => {
    if (!way) return;
    setProblem(null);
    try {
      await kvmPost(way, "/kvm/power", { do: what, sure }, 25000);
      if (what !== "on") stopRepeatLabel();
      setPowerOpen(false);
      if (what === "restart") setPower((p) => (p ? { ...p, doing: "restart" } : p));
    } catch (e) {
      const p = asProblem(e);
      if (p.code !== "KVM_POWER_UNSURE") { setProblem(p); return; }
      Alert.alert("Is the PC off?", "The box can't see it. If the PC is on, this turns it off.", [
        { text: "Cancel", style: "cancel" }, { text: "It is off, turn it on", onPress: () => { void doPower("on", true); } },
      ]);
    }
  }, [stopRepeatLabel, way]);
  const askPower = (what: PowerDo, title: string, warn: string, yes: string) => Alert.alert(title, warn, [
    { text: "Cancel", style: "cancel" }, { text: yes, style: "destructive", onPress: () => { void doPower(what); } },
  ]);

  const ready = Boolean(sessionId);
  // Locked with the button on the box: the picture area says it, once.
  const lockedView = !live && connected && viewProblem?.code === "KVM_LOCKED";
  const notice = (problem && !(lockedView && problem.code === "KVM_LOCKED") ? problem.message : undefined)
    ?? (!live && !lockedView ? viewProblem?.message : undefined)
    ?? (power?.doing === "restart" ? "Restarting the PC. This can take two minutes." : undefined)
    ?? (live && videoOver && !videoOn ? "This month's live video through our servers is used up. The picture updates more slowly." : undefined);
  const key = (label: string, onPress: () => void, on = false, id = label) => (
    <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on, disabled: !ready }}
      disabled={!ready} onPress={onPress}
      style={[styles.key, { borderColor: c.border, backgroundColor: on ? "#2a3fd0" : c.bgCard, opacity: ready ? 1 : 0.45 }]}>
      <Text style={[styles.keyText, { color: on ? "#fff" : c.textPrimary }]}>{label}</Text>
    </Pressable>
  );

  const choice = (label: string, on: boolean, onPress: () => void) => (
    <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress}
      style={[styles.key, { borderColor: on ? "#2a3fd0" : c.border, backgroundColor: on ? "#2a3fd0" : c.bgCard }]}>
      <Text style={[styles.keyText, { color: on ? "#fff" : c.textPrimary }]}>{label}</Text>
    </Pressable>
  );
  const main = (label: string, onPress: () => void, off = !ready) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off }} disabled={off} onPress={onPress}
      style={[styles.main, { opacity: off ? 0.45 : 1 }]}>
      <Text style={styles.mainText}>{label}</Text>
    </Pressable>
  );
  const arrow = (label: string, id: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={id} accessibilityState={{ disabled: !ready }} disabled={!ready}
      onPress={() => { void send(chord(id, [])); }}
      style={[styles.arrow, { borderColor: c.border, backgroundColor: id === "enter" ? "#2a3fd0" : c.bgCard, opacity: ready ? 1 : 0.45 }]}>
      <Text style={{ fontSize: id === "enter" ? 18 : 26, fontWeight: "700", color: id === "enter" ? "#fff" : c.textPrimary }}>{label}</Text>
    </Pressable>
  );
  const plain = (label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.plain}>
      <Text style={{ color: c.textPrimary, fontSize: 16, textDecorationLine: "underline" }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={full
      ? { flex: 1, backgroundColor: "#000", paddingLeft: insets.left, paddingRight: insets.right + 60 }
      : { flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      {full ? <StatusBar hidden /> : null}
      {full ? null : <View style={styles.header}>
        <AppBackButton onPress={() => router.back()} />
        <Text style={[styles.title, { color: c.textPrimary }]} numberOfLines={1}>
          {shared ? sharedName || "Shared PC" : direct ? sharedName || "My PC" : activeDevice ? activeDevice.alias || activeDevice.name : "My PCs"}
        </Text>
        <Pressable accessibilityRole="button" disabled={!connected} accessibilityState={{ expanded: powerOpen, disabled: !connected }}
          onPress={() => { setProblem(null); setPowerOpen((v) => !v); }}
          style={[styles.key, { borderColor: c.border, backgroundColor: c.bgCard, opacity: connected ? 1 : 0.45 }]}>
          <Text style={[styles.keyText, { color: c.textPrimary }]}>Power</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={!connected}
          onPress={() => { setProblem(null); setWantControl((v) => !v); }}
          style={[styles.control, { backgroundColor: wantControl ? "#b3261e" : "#2a3fd0", opacity: connected ? 1 : 0.45 }]}>
          <Text style={styles.controlText}>{wantControl ? "Stop control" : "Control"}</Text>
        </Pressable>
      </View>}

      {powerOpen && !full ? (
        <View style={styles.power}>
          <Text style={[styles.body, { color: c.textPrimary }]}>{!power ? "Checking the PC…" : power.pc === "on" ? "The PC is on." : power.pc === "off" ? "The PC is off or asleep." : "The box can't see whether the PC is on."}</Text>
          <View style={styles.pick}>
            {power && power.pc !== "on" ? choice("Turn on", true, () => { void doPower("on"); }) : null}
            {power?.pc === "on" ? choice("Turn off", false, () => askPower("off", "Turn the PC off?", "Unsaved work on it may be lost.", "Turn off")) : null}
            {power?.pc === "on" ? choice("Restart", false, () => (power.canRestart
              ? askPower("restart", "Restart the PC?", "Unsaved work on it may be lost.", "Restart")
              : setProblem(controlProblem({ code: "KVM_POWER_NO_WAY_ON" })))) : null}
            {power?.canForce && power.pc !== "off" ? choice("Force off", false, () => askPower("force_off", "Force the PC off?", "Only when it is frozen. Unsaved work is lost.", "Force off")) : null}
          </View>
        </View>
      ) : null}

      {direct && !full ? (
        <Text accessibilityRole="text" style={{ color: c.textMuted, fontSize: 15, paddingHorizontal: 16, paddingBottom: 8 }}>
          {connected ? "Connected directly to the box, no internet" : directProblem || "Connecting directly to the box…"}
        </Text>
      ) : null}

      {!full && !shared && !direct && devices.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.row}>
          {devices.map((d) => (
            <Pressable key={d.id} accessibilityRole="button" onPress={() => { if (d.id !== deviceId) selectDevice(d).catch(() => {}); }}
              style={[styles.key, { borderColor: d.id === deviceId ? "#2a3fd0" : c.border, backgroundColor: c.bgCard }]}>
              <Text style={[styles.keyText, { color: c.textPrimary }]}>{d.online ? "● " : "○ "}{d.alias || d.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={full ? styles.fullScreen : styles.screen}>
        {html ? (
          <WebView ref={web} key={frameUrl} source={{ html }} onLoadEnd={() => setPageReady(true)} allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} originWhitelist={["*"]} style={{ flex: 1, backgroundColor: "#000" }}
            scrollEnabled={false} javaScriptEnabled domStorageEnabled={false} onMessage={onMessage} />
        ) : null}
        {!live ? (
          <View style={[styles.overlay, lockedView && { backgroundColor: "#000" }]} pointerEvents="none">
            {connected && !lockedView ? <ActivityIndicator color="#fff" /> : null}
            <Text accessibilityLiveRegion="polite" style={styles.overlayText}>{lockedView ? BOX_LOCKED_TEXT : connected ? "Waiting for the PC's picture…" : shared || direct ? "Connecting to the box…" : "Choose a PC's Yaver box to connect."}</Text>
          </View>
        ) : null}
      </View>

      {full ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Leave full screen" onPress={() => setFullScreen(false)} hitSlop={8}
          style={[styles.leave, { right: insets.right + 6, top: insets.top + 8 }]}>
          <Text style={styles.leaveText}>✕</Text>
        </Pressable>
      ) : null}

      {notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: full ? "#fff" : c.textPrimary }, full && { paddingBottom: insets.bottom + 8 }]}>{notice}</Text> : null}

      {full ? null : (
        <View style={styles.under}>
          <Pressable accessibilityRole="button" disabled={!html} accessibilityState={{ disabled: !html }} onPress={() => setFullScreen(true)} hitSlop={6}
            style={[styles.plain, { alignSelf: "auto", opacity: html ? 1 : 0.45 }]}>
            <Text style={{ color: c.textPrimary, fontSize: 16, textDecorationLine: "underline" }}>Full screen</Text>
          </Pressable>
        </View>
      )}

      {full ? null : <View style={[styles.tabs, { borderColor: c.border }]} accessibilityRole="tablist">
        {PANELS.map((p) => (
          <Pressable key={p.id} accessibilityRole="tab" accessibilityState={{ selected: panel === p.id }} onPress={() => setPanel(p.id)}
            style={[styles.tab, { borderBottomColor: panel === p.id ? "#2a3fd0" : "transparent" }]}>
            <Text style={{ fontSize: 16, fontWeight: panel === p.id ? "700" : "500", color: panel === p.id ? c.textPrimary : c.textMuted }}>{p.label}</Text>
          </Pressable>
        ))}
      </View>}

      {full ? null : <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
        {!wantControl && connected ? (
          <Text style={[styles.hint, { color: c.textMuted }]}>You're only watching. Tap Control to use this PC.</Text>
        ) : null}

        {panel === "open" ? (
          <View style={styles.step}>
            <Pressable accessibilityRole="button" disabled={!connected} accessibilityState={{ disabled: !connected }}
              onPress={() => router.push({ pathname: "/pc-running", params: shared ? { shared, name: sharedName ?? "" } : direct ? { direct, name: sharedName ?? "" } : { id: deviceId ?? "" } })}
              style={[styles.key, { borderColor: c.border, backgroundColor: c.bgCard, opacity: connected ? 1 : 0.45, alignSelf: "flex-start" }]}>
              <Text style={[styles.keyText, { color: c.textPrimary }]}>What is running  ›</Text>
            </Pressable>
            <Text style={[styles.label, { color: c.textPrimary }]}>Open on the PC</Text>
            <View style={styles.pick}>
              {OPEN_LIST.map((o) => key(running === o.id ? "Opening…" : o.label, () => { void runSteps(o.id, openSteps(o.id, setup)); }, running === o.id, o.id))}
            </View>
            <Text style={[styles.label, { color: c.textPrimary }]}>tmux</Text>
            <View style={styles.pick}>
              {TMUX_LIST.map((t) => key(t.label, () => { void runSteps(t.id, tmuxSteps(t.id, setup)); }, running === t.id, `tmux-${t.id}`))}
            </View>
            <Text style={[styles.label, { color: c.textPrimary }]}>Check the PC</Text>
            <View style={styles.pick}>
              {CHECK_LIST.filter((k) => k.id !== "tasks").map((k) => key(k.label, () => { void runSteps(k.id, checkSteps(k.id, setup)); }, running === k.id, `check-${k.id}`))}
            </View>
            <Text style={[styles.label, { color: c.textPrimary }]}>This PC runs</Text>
            <View style={styles.pick}>{PC_SYSTEMS.map((o) => choice(o.label, setup.os === o.id, () => changeSetup({ ...setup, os: o.id })))}</View>
            <Text style={[styles.label, { color: c.textPrimary }]}>Its keyboard</Text>
            <View style={styles.pick}>{LAYOUTS.map((l) => choice(l.label, setup.layout === l.id, () => changeSetup({ ...setup, layout: l.id })))}</View>
          </View>
        ) : null}

        {panel === "mouse" ? (
          <>
            <View {...(ready ? touchpad.panHandlers : {})} accessibilityLabel="Touchpad"
              style={[styles.pad, { borderColor: c.border, backgroundColor: c.bgCard, opacity: ready ? 1 : 0.45 }]}>
              <Text style={{ color: c.textMuted, fontSize: 16, lineHeight: 24, textAlign: "center" }}>Slide to move, tap to click{"\n"}Two fingers to scroll</Text>
            </View>
            <View style={styles.clicks}>
              {key("Left click", () => click("left"))}
              {key("Right click", () => click("right"))}
              {key(holding ? "Let go" : "Hold", () => { void hold(); }, holding, "hold")}
            </View>
          </>
        ) : null}

        {panel === "keys" ? (
          <>
            <View style={[styles.typeRow, { paddingTop: 12 }]}>
              <TextInput value={text} onChangeText={setText} placeholder="Type or paste, then send" placeholderTextColor={c.textMuted}
                autoCapitalize="none" autoCorrect={false} spellCheck={false} multiline
                style={[styles.input, { color: c.textPrimary, borderColor: c.border }]} />
              {key(running === "type" ? "Typing…" : "Send", () => { void typeText(); }, false, "send")}
            </View>
            <View style={styles.wrap}>
              {MODIFIERS.map((m) => key(m === "win" ? "Win" : m[0].toUpperCase() + m.slice(1),
                () => setMods((v) => (v.includes(m) ? v.filter((x) => x !== m) : [...v, m])), mods.includes(m), m))}
              {KEYS.map((k) => key(k.label, () => pressKey(k.key), false, k.key))}
              {key("Ctrl+Alt+Del", askCtrlAltDel)}
            </View>
          </>
        ) : null}

        {panel === "start" ? (repeating ? (
          <View style={styles.step}>
            <Text style={[styles.big, { color: c.textPrimary }]}>Pressing {keyLabel(repeating.key)}</Text>
            <Text style={[styles.body, { color: c.textPrimary }]}>
              Now turn the PC on, or restart it. {Math.max(0, Math.ceil((repeating.until - now) / 1000))} seconds left.
            </Text>
            {main("I see the menu", () => { void stopPressing(true); })}
            <View style={styles.clicks}>
              {key("Restart PC", restartNow)}
              {key("Stop pressing", () => { void stopPressing(false); })}
            </View>
            <Text style={[styles.body, { color: c.textMuted }]}>Restart PC sends Ctrl+Alt+Del. In Windows this only opens a screen; use its power button there.</Text>
          </View>
        ) : inMenu ? (
          <View style={styles.step}>
            <Text style={[styles.big, { color: c.textPrimary }]}>You're in the menu</Text>
            <Text style={[styles.body, { color: c.textPrimary }]}>Move with the arrows and choose with Enter. In many BIOS screens F10 saves and Esc goes back.</Text>
            <View style={styles.arrows}>
              {arrow("↑", "up")}
              <View style={styles.arrowRow}>{arrow("←", "left")}{arrow("Enter", "enter")}{arrow("→", "right")}</View>
              {arrow("↓", "down")}
            </View>
            <View style={[styles.wrap, { paddingHorizontal: 0, justifyContent: "center" }]}>
              {KEYS.filter((k) => MENU_KEYS.includes(k.key)).map((k) => key(k.label, () => { void send(chord(k.key, [])); }, false, `menu-${k.key}`))}
            </View>
            {plain("Start over", () => setInMenu(false))}
          </View>
        ) : (
          <View style={styles.step}>
            <Text style={[styles.label, { color: c.textPrimary }]}>What do you want to open?</Text>
            <View style={styles.pick}>
              {choice("Boot menu", goal === "boot", () => setGoal("boot"))}
              {choice("BIOS settings", goal === "bios", () => setGoal("bios"))}
            </View>
            <Text style={[styles.label, { color: c.textPrimary }]}>Which PC is it?</Text>
            <View style={styles.pick}>
              {PC_MAKES.map((m) => choice(m.label, make === m.id && !byHand, () => chooseMake(m.id)))}
              {choice("Other", byHand, () => setByHand(true))}
            </View>
            {byHand ? (
              <>
                <Text style={[styles.label, { color: c.textPrimary }]}>Which key? The PC often shows it for a second at start.</Text>
                <View style={styles.pick}>{START_KEYS.map((k) => choice(keyLabel(k), handKey === k, () => setHandKey(k)))}</View>
              </>
            ) : null}
            {main(bootKey ? `Start pressing ${keyLabel(bootKey)}` : byHand ? "Choose a key first" : "Choose your PC first", () => { void startPressing(); }, !ready || !bootKey)}
            {plain("I'm already in a menu", () => setInMenu(true))}
          </View>
        )) : null}
      </ScrollView>}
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
  power: { paddingHorizontal: 12, paddingBottom: 10, gap: 8 },
  screen: { width: "100%", aspectRatio: 16 / 9, maxHeight: "55%", backgroundColor: "#000" },
  fullScreen: { flex: 1, backgroundColor: "#000" },
  // Beside the picture, never on it: a button on the picture would cover a corner of the PC's screen.
  leave: { position: "absolute", width: 48, height: 48, borderRadius: 10, borderWidth: 1, borderColor: "#fff", alignItems: "center", justifyContent: "center" },
  leaveText: { color: "#fff", fontSize: 22, fontWeight: "700" },
  under: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 14 },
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
  tabs: { flexDirection: "row", borderBottomWidth: 1, marginTop: 6 },
  tab: { flex: 1, minHeight: 46, alignItems: "center", justifyContent: "center", borderBottomWidth: 3 },
  hint: { fontSize: 15, lineHeight: 21, paddingHorizontal: 14, paddingTop: 12 },
  step: { paddingHorizontal: 14, paddingTop: 14, gap: 10 },
  pick: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  big: { fontSize: 24, fontWeight: "800" },
  body: { fontSize: 16, lineHeight: 22 },
  label: { fontSize: 16, fontWeight: "700", paddingTop: 6 },
  main: { minHeight: 54, borderRadius: 12, backgroundColor: "#2a3fd0", alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingVertical: 10, marginTop: 8 },
  mainText: { color: "#fff", fontSize: 18, fontWeight: "700", textAlign: "center" },
  arrows: { alignItems: "center", gap: 8, paddingTop: 4 },
  arrowRow: { flexDirection: "row", gap: 8 },
  arrow: { width: 92, minHeight: 62, borderWidth: 1, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  plain: { minHeight: 44, justifyContent: "center", alignSelf: "center" },
});
