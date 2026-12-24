// Runs the phone code against the real box program (needs python3 with pynacl: PYTHON=…).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import nacl from "tweetnacl";
import { BoxError, BoxSetup, FrameJoiner, splitFrames, type BoxLink } from "./boxSetup.ts";

const HOST = `
import json,sys,pathlib
import yaver_box_setup as y
d=pathlib.Path(sys.argv[1])
def run(*c,timeout=45):
    if "list" in c: return 0,"*:Home:80:WPA2\\n:Caf\\\\:e:30:\\n",""
    if c[-1]=="check": return 0,"full\\n",""
    if "up" in c and "--wait" in c and "wrongwrong" in "".join(p.read_text() for p in (d/"net").iterdir()): return 4,"","Secrets were required"
    return 0,"",""
(d/"net").mkdir()
talk,join=y.Conversation(y.Box(d,d/"state",d/"net",run)),y.Joiner()
for line in sys.stdin:
    done=join.feed(bytes.fromhex(line))
    if done:
        for f in y.frames(done[0],talk.answer(done[1]),16): print(f.hex(),flush=True)
`;

function realBox(t: any, files: Record<string, object> = {}): BoxLink {
  const dir = mkdtempSync(join(tmpdir(), "yaver-box-"));
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value));
  const box = spawn(process.env.PYTHON || "python3", ["-c", HOST, dir],
    { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: resolve(process.env.BOX_DIR || "../hardware/yaver-box") }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => box.kill());
  const listeners = new Set<(f: Uint8Array) => void>();
  createInterface({ input: box.stdout }).on("line", (l) => listeners.forEach((f) => f(Buffer.from(l, "hex"))));
  return {
    frameSize: 16, close: () => box.kill(),
    write: async (f) => { box.stdin.write(Buffer.from(f).toString("hex") + "\n"); },
    onFrame: (f) => { listeners.add(f); return () => { listeners.delete(f); }; },
  };
}
const code = (want: string) => (e: unknown) => e instanceof BoxError && e.code === want;

test("a new box: Wi-Fi, wrong password, owner", async (t) => {
  const box = await BoxSetup.open(realBox(t, { "box-setup.json": { code: "SECRET", publicKey: "cHVi", port: 1 } }));
  assert.equal(box.hello.state, "new");
  assert.match(box.hello.name, /^Yaver Box [0-9A-F]{4}$/);
  assert.deepEqual((await box.wifiList()).map((n) => [n.ssid, n.locked]), [["Home", true], ["Caf:e", false]]);
  await assert.rejects(box.wifiJoin("Home", "wrongwrong"), code("WRONG_PASSWORD"));
  assert.equal((await box.wifiJoin("Home", "right password", "TR")).online, true);
  const owner = await box.owner();
  assert.equal(owner.way, "pair");
  assert.ok(owner.setupKey.length > 20 && !JSON.stringify(owner).includes("SECRET"));
  assert.equal((await box.setHotspot("auto")).mode, "auto");
});

test("an owned box needs its key", async (t) => {
  const files = { "config.json": { auth_token: "t" }, "provision.json": { claimSecret: "label" } };
  const stranger = await BoxSetup.open(realBox(t, files));
  assert.equal(stranger.hello.state, "owned");
  await assert.rejects(stranger.wifiList(), code("NOT_OWNER"));
  stranger.useKey("label");
  assert.equal((await stranger.wifiList()).length, 2);
});

test("the QR label proves which box it is", async (t) => {
  const seed = nacl.randomBytes(32);
  const labelKey = Buffer.from(nacl.sign.keyPair.fromSeed(seed).publicKey).toString("base64url");
  const files = { "provision.json": { deviceId: "d1", claimSecret: "s", ed25519Seed: Buffer.from(seed).toString("base64") } };
  assert.equal((await BoxSetup.open(realBox(t, files), { labelKey, labelDeviceId: "d1" })).hello.deviceId, "d1");
  const other = Buffer.from(nacl.sign.keyPair().publicKey).toString("base64url");
  await assert.rejects(BoxSetup.open(realBox(t, files), { labelKey: other, labelDeviceId: "d1" }), code("OTHER_BOX"));
  await assert.rejects(BoxSetup.open(realBox(t), { labelKey, labelDeviceId: "d1" }), code("OTHER_BOX"));
});

test("a missing frame never becomes a message", () => {
  const data = new Uint8Array(200).fill(7);
  const all = splitFrames(3, data, 16);
  const good = new FrameJoiner(3), bad = new FrameJoiner(3);
  assert.deepEqual(all.map((f) => good.feed(f)).at(-1), data);
  assert.equal(all.filter((_, i) => i !== 4).map((f) => bad.feed(f)).at(-1), null);
});
