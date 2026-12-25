"use client";

// /add-device — claim a Yaver-powered device by its label QR (zero-touch /
// DPP-style). The buyer scans the QR printed on a box (Yaver edge node,
// blackbox Pi, any third-party hardware) and becomes the owner; the box
// self-credentials to this account on its next boot.
//
// Two ways in: camera scan (via the browser-native BarcodeDetector — no
// dependency; falls back gracefully where unsupported) or paste the QR
// payload / enter the device id + claim secret by hand. Mirrors the agent's
// ParseProvisionQR (desktop/agent/provision.go) and the mobile flow
// (mobile/app/provision-add.tsx). Claims via POST /devices/provision-claim.

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/use-auth";
import { CONVEX_URL } from "@/lib/constants";

interface ProvisionClaim {
  deviceId: string;
  claimSecret: string;
  productId?: string;
  model?: string;
  convexSiteUrl?: string;
}

// parseProvisionQR — pure decoder for `yaver://provision/v1?...`. Returns
// null for anything that isn't a Yaver provision QR.
function parseProvisionQR(raw: string): ProvisionClaim | null {
  const s = (raw || "").trim();
  const m = s.match(/^yaver:\/\/provision(?:\/v\d+)?\?(.*)$/i);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const pair of m[1].split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const k = eq >= 0 ? pair.slice(0, eq) : pair;
    const v = eq >= 0 ? pair.slice(eq + 1) : "";
    try {
      params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, "%20"));
    } catch {
      params[k] = v;
    }
  }
  const deviceId = (params.d || "").trim();
  const claimSecret = (params.s || "").trim();
  if (!deviceId || !claimSecret) return null;
  return {
    deviceId,
    claimSecret,
    productId: params.p || undefined,
    model: params.m || undefined,
    convexSiteUrl: params.u || undefined,
  };
}

type Status = { kind: "idle" | "claiming" | "ok" | "error"; message?: string; model?: string | null };

export default function AddDevicePage() {
  const { token, isAuthenticated, isLoading } = useAuth();
  const [payload, setPayload] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [secret, setSecret] = useState("");
  const [name, setName] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [scanning, setScanning] = useState(false);
  const [scanSupported, setScanSupported] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    setScanSupported(typeof window !== "undefined" && "BarcodeDetector" in window);
  }, []);

  const stopScan = useCallback(() => {
    setScanning(false);
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => () => stopScan(), [stopScan]);

  const onDetected = useCallback(
    (raw: string) => {
      const claim = parseProvisionQR(raw);
      if (!claim) return false;
      stopScan();
      setPayload(raw);
      setDeviceId(claim.deviceId);
      setSecret(claim.claimSecret);
      setName(claim.model ?? "");
      return true;
    },
    [stopScan],
  );

  const startScan = useCallback(async () => {
    if (!scanSupported) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setScanning(true);
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Detector = (window as any).BarcodeDetector;
      const detector = new Detector({ formats: ["qr_code"] });
      const tick = async () => {
        if (!streamRef.current) return;
        try {
          const codes = await detector.detect(video);
          for (const c of codes) {
            if (onDetected(c.rawValue ?? "")) return;
          }
        } catch {
          /* transient detect error — keep scanning */
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      setScanning(false);
      setStatus({ kind: "error", message: "The camera could not be used. Paste the code from the label instead." });
    }
  }, [scanSupported, onDetected]);

  // Keep the manual deviceId/secret fields in sync when a full payload is pasted.
  useEffect(() => {
    const claim = parseProvisionQR(payload);
    if (claim) {
      setDeviceId(claim.deviceId);
      setSecret(claim.claimSecret);
      if (!name) setName(claim.model ?? "");
    }
  }, [payload]); // eslint-disable-line react-hooks/exhaustive-deps

  const claim = useCallback(async () => {
    if (!token) {
      setStatus({ kind: "error", message: "Sign in first." });
      return;
    }
    const id = deviceId.trim();
    const sec = secret.trim();
    if (!id || !sec) {
      setStatus({ kind: "error", message: "Scan or paste the code from the label first." });
      return;
    }
    // Honor a self-hosted backend URL baked into the scanned QR.
    const parsed = parseProvisionQR(payload);
    const base = (parsed?.convexSiteUrl || CONVEX_URL).replace(/\/$/, "");
    setStatus({ kind: "claiming" });
    try {
      const res = await fetch(`${base}/devices/provision-claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ deviceId: id, claimSecret: sec, name: name.trim() || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setStatus({ kind: "error", message: (data.error as string) || "The box could not be added. Check the code and try again." });
        return;
      }
      setStatus({ kind: "ok", model: (data.model as string) ?? parsed?.model ?? null });
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : "No connection. Check this computer's internet and try again." });
    }
  }, [token, deviceId, secret, name, payload]);

  if (isLoading) {
    return <main className="min-h-screen flex items-center justify-center text-surface-300">Loading…</main>;
  }
  if (!isAuthenticated) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-3 p-8 text-center">
        <h1 className="text-xl font-semibold">Add a box</h1>
        <p className="text-surface-300">Sign in to add a box.</p>
        <a href="/auth?return=/add-device" className="rounded-lg bg-brand px-5 py-2 font-medium text-brand-fg">Sign in</a>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="mb-1 text-2xl font-semibold">Add a box</h1>
      <p className="mb-6 text-sm text-surface-300">
        Scan the code on the label of your box, or paste it below. The box joins your account the
        next time it is switched on.
      </p>

      {status.kind === "ok" ? (
        <div className="rounded-xl border border-surface-700 bg-surface-900 p-5 text-center">
          <p className="text-lg font-semibold text-surface-50">✓ This box is yours</p>
          <p className="mt-1 text-sm text-surface-200">
            {status.model ? `${status.model} ` : "It "}shows up under My PCs the next time it is switched on.
          </p>
          <a href="/pcs" className="mt-4 inline-block rounded-lg bg-brand px-5 py-2 font-medium text-brand-fg">
            Go to My PCs
          </a>
        </div>
      ) : (
        <div className="space-y-4">
          {scanSupported && (
            <div>
              {scanning ? (
                <div className="overflow-hidden rounded-xl border border-surface-700">
                  {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                  <video ref={videoRef} className="aspect-square w-full object-cover" muted playsInline />
                  <button onClick={stopScan} className="w-full bg-surface-800 py-2 text-sm font-medium text-surface-50">
                    Stop scanning
                  </button>
                </div>
              ) : (
                <button
                  onClick={startScan}
                  className="w-full rounded-lg bg-brand py-3 font-medium text-brand-fg"
                >
                  Scan the code with the camera
                </button>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs uppercase tracking-wide text-surface-300">Code from the label</label>
            <textarea
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
              placeholder="yaver://provision/v1?d=…&s=…"
              rows={2}
              className="w-full rounded-lg border border-surface-700 bg-white p-2 text-sm text-surface-50 placeholder:text-surface-400 dark:bg-surface-900"
            />
          </div>

          <details className="text-sm text-surface-300">
            <summary className="cursor-pointer">Type the box number and its code by hand</summary>
            <div className="mt-2 space-y-2">
              <input
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                placeholder="box number"
                className="w-full rounded-lg border border-surface-700 bg-white p-2 text-sm text-surface-50 placeholder:text-surface-400 dark:bg-surface-900"
              />
              <input
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="code"
                className="w-full rounded-lg border border-surface-700 bg-white p-2 text-sm text-surface-50 placeholder:text-surface-400 dark:bg-surface-900"
              />
            </div>
          </details>

          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name this box (optional)"
            className="w-full rounded-lg border border-surface-700 bg-white p-2 text-sm text-surface-50 placeholder:text-surface-400 dark:bg-surface-900"
          />

          {status.kind === "error" && <p className="text-sm text-red-700 dark:text-red-400">{status.message}</p>}

          <button
            onClick={claim}
            disabled={status.kind === "claiming"}
            className="w-full rounded-lg bg-brand py-3 font-medium text-brand-fg disabled:opacity-60"
          >
            {status.kind === "claiming" ? "Adding…" : "Add this box"}
          </button>
        </div>
      )}
    </main>
  );
}
