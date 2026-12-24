// Talks to a Yaver Box over Bluetooth during setup (hardware/yaver-box/README.md).
// No Bluetooth library in here: a BoxLink carries the frames, so tests can run
// this against the real box program.
import util from "tweetnacl-util";
import nacl from "./secureNacl";

const { encodeBase64, decodeBase64 } = util;

export interface BoxLink {
  write(frame: Uint8Array): Promise<void>;
  onFrame(listener: (frame: Uint8Array) => void): () => void;
  frameSize: number;
  close(): void;
}

export interface BoxHello { v: number; name: string; state: "new" | "owned"; pk: string; deviceId?: string; sig?: string }
export interface BoxWifi { ssid: string; signal: number; current: boolean; locked: boolean; company: boolean }
export interface BoxOwner { way: "claim" | "pair"; name: string; setupKey: string; deviceId?: string; claimSecret?: string; publicKey?: string }
export type HotspotMode = "off" | "auto" | "on";
export interface BoxNetwork {
  using: "cable" | "wifi" | "sim" | "none"; online: boolean; sim: boolean; pcPort: boolean;
  forPc: boolean; simForPc: boolean; swapped: boolean; pcConnected: boolean;
}
export interface NetworkStep { name: string; ok: boolean; value: string; help: string }
export interface BoxHotspot { mode: HotspotMode; ssid: string; password: string; address: string; active: boolean }

export class BoxError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Where the phone keeps the key that opens a box again. */
export const boxKeyName = (box: string) => `yaver-box-${box.replace(/[^A-Za-z0-9]/g, "-")}`;

const LOST = "The connection to the box was lost. Stay close to it and try again.";

export function splitFrames(id: number, data: Uint8Array, size: number): Uint8Array[] {
  const count = Math.max(1, Math.ceil(data.length / size));
  return Array.from({ length: count }, (_, n) => {
    const part = data.subarray(n * size, (n + 1) * size);
    const frame = new Uint8Array(4 + part.length);
    frame.set([id, n >> 8, n & 255, n === count - 1 ? 1 : 0]);
    frame.set(part, 4);
    return frame;
  });
}

export class FrameJoiner {
  private parts: Uint8Array[] = [];
  constructor(private readonly id: number) {}
  /** The whole message once its last frame is in, otherwise null. */
  feed(frame: Uint8Array): Uint8Array | null {
    if (frame.length < 4 || frame[0] !== this.id) return null;
    const n = (frame[1] << 8) | frame[2];
    if (n === 0) this.parts = [];
    if (n !== this.parts.length) return null;
    this.parts.push(frame.slice(4));
    if (!(frame[3] & 1)) return null;
    const out = new Uint8Array(this.parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of this.parts) { out.set(p, at); at += p.length; }
    return out;
  }
}

/** labelKey is the public key from the QR label. With it, a box that cannot prove it is that box is refused. */
export class BoxSetup {
  private messageId = 0;
  private seq = 0;
  private keys = nacl.box.keyPair();
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(private readonly link: BoxLink, readonly hello: BoxHello, private key?: string) {}

  static async open(link: BoxLink, options: { key?: string; labelKey?: string; labelDeviceId?: string } = {}): Promise<BoxSetup> {
    const box = new BoxSetup(link, { v: 0, name: "", state: "new", pk: "" }, options.key);
    const hello = await box.exchange({ t: "hello" }, 10000) as BoxHello;
    if (hello.v !== 1 || !hello.pk) throw new BoxError("VERSION", "Update the Yaver app to set up this box.");
    if (options.labelKey) {
      const text = new TextEncoder().encode(`yaver-box-setup|${hello.deviceId}|${hello.pk}`);
      const labelKey = decodeBase64(options.labelKey.replace(/-/g, "+").replace(/_/g, "/").padEnd(44, "="));
      if (hello.deviceId !== options.labelDeviceId || !hello.sig
        || !nacl.sign.detached.verify(text, decodeBase64(hello.sig), labelKey)) {
        throw new BoxError("OTHER_BOX", "This is not the box you scanned. Move closer to your box and try again.");
      }
    }
    Object.assign(box.hello, hello);
    return box;
  }

  useKey(key: string) { this.key = key; }
  close() { this.link.close(); }

  wifiList() { return this.ask<{ networks: BoxWifi[] }>("wifi_list", {}, 30000).then((r) => r.networks); }
  wifiJoin(ssid: string, password: string, country?: string) {
    return this.ask<{ joined: true; online: boolean }>("wifi_join", { ssid, password, country }, 75000);
  }
  online() { return this.ask<{ online: boolean; network: string }>("online", {}, 20000); }
  owner() { return this.ask<BoxOwner>("owner"); }
  pair(sealed: { encrypted: string; senderPublicKey: string }) { return this.ask<{ paired: true }>("pair", sealed, 20000); }
  hotspot() { return this.ask<BoxHotspot>("hotspot_get"); }
  setHotspot(mode: HotspotMode) { return this.ask<BoxHotspot>("hotspot_set", { mode }, 20000); }

  network() { return this.ask<BoxNetwork>("network_get", {}, 20000); }
  setNetwork(change: { forPc?: boolean; simForPc?: boolean }) { return this.ask<BoxNetwork>("network_set", change, 60000); }
  networkCheck() { return this.ask<{ steps: NetworkStep[] }>("network_check", {}, 45000).then((r) => r.steps); }

  /** One question at a time: the box answers in order. */
  private ask<T>(cmd: string, args: object = {}, timeoutMs = 15000): Promise<T> {
    const run = this.queue.then(async () => {
      const theirs = decodeBase64(this.hello.pk);
      const nonce = nacl.randomBytes(24);
      const inner = new TextEncoder().encode(JSON.stringify({ seq: ++this.seq, cmd, args, key: this.key }));
      const answer = await this.exchange({
        pk: encodeBase64(this.keys.publicKey), n: encodeBase64(nonce),
        b: encodeBase64(nacl.box(inner, nonce, theirs, this.keys.secretKey)),
      }, timeoutMs);
      const plain = answer.n && answer.b
        ? nacl.box.open(decodeBase64(answer.b), decodeBase64(answer.n), theirs, this.keys.secretKey) : null;
      if (!plain) throw new BoxError("UNREADABLE", LOST);
      const result = JSON.parse(new TextDecoder().decode(plain));
      if (!result.ok) throw new BoxError(result.code, result.error);
      return result as T;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async exchange(message: object, timeoutMs: number): Promise<any> {
    const id = this.messageId = (this.messageId + 1) & 255;
    const joiner = new FrameJoiner(id);
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<any>((resolve, reject) => {
      timer = setTimeout(() => reject(new BoxError("NO_ANSWER", LOST)), timeoutMs);
      stop = this.link.onFrame((frame) => {
        const whole = joiner.feed(frame);
        if (!whole) return;
        try { resolve(JSON.parse(new TextDecoder().decode(whole))); } catch { reject(new BoxError("UNREADABLE", LOST)); }
      });
    });
    answer.catch(() => {});
    try {
      for (const frame of splitFrames(id, new TextEncoder().encode(JSON.stringify(message)), this.link.frameSize)) {
        await this.link.write(frame);
      }
      return await answer;
    } catch (e) {
      throw e instanceof BoxError ? e : new BoxError("NO_ANSWER", LOST);
    } finally {
      clearTimeout(timer);
      stop();
    }
  }
}
