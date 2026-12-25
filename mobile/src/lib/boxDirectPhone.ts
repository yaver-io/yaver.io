// The phone's side of "use my box with no internet": where the phone keeps its
// key (secure storage) and the boxes it may use this way. Protocol: boxDirect.ts.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import nacl from "./secureNacl";
import type { BoxWay } from "./boxAccess";
import { boxSaysLocked } from "./pcRescue";
import {
  DirectBoxWay, fromBase64, rememberBox, syncKnownBoxes, toBase64,
  type DirectCrypto, type DirectOptions, type KnownBox, type ListedBox, type PhoneKey,
} from "./boxDirect";

export const phoneCrypto: DirectCrypto = {
  random: (n) => nacl.randomBytes(n),
  sha512: (data) => nacl.hash(data),
  x25519: (secret, theirs) => nacl.scalarMult(secret, theirs),
  seal: (key, nonce, plain) => nacl.secretbox(plain, nonce, key),
};

const clean = (userId: string) => userId.replace(/[^A-Za-z0-9]/g, "-");
const keyName = (userId: string) => `yaver-box-direct-${clean(userId)}`;
const boxesName = (userId: string) => `@yaver/known-boxes/${clean(userId)}`;

/** This phone's key for this account. Made once, never leaves the phone. */
export async function phoneKey(userId: string): Promise<PhoneKey> {
  const saved = await SecureStore.getItemAsync(keyName(userId)).catch(() => null);
  if (saved) {
    try {
      const key = JSON.parse(saved) as PhoneKey;
      if (key.id && fromBase64(key.secretKey).length === 32) return key;
    } catch { /* make a new one */ }
  }
  const secret = nacl.randomBytes(32);
  const key: PhoneKey = { id: toBase64(nacl.randomBytes(12), true), secretKey: toBase64(secret), publicKey: toBase64(nacl.scalarMult.base(secret)) };
  await SecureStore.setItemAsync(keyName(userId), JSON.stringify(key));
  return key;
}

export async function knownBoxes(userId: string): Promise<KnownBox[]> {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(boxesName(userId))) ?? "[]");
    return Array.isArray(list) ? list.filter((b) => b?.id && b?.publicKey && Array.isArray(b.addresses)) : [];
  } catch { return []; }
}
const save = (userId: string, list: KnownBox[]) => AsyncStorage.setItem(boxesName(userId), JSON.stringify(list));

/** After the device list came from our server. A list that did not come changes nothing. */
export async function syncBoxes(userId: string, listed: ListedBox[] | null): Promise<KnownBox[]> {
  const before = await knownBoxes(userId);
  const after = syncKnownBoxes(before, listed);
  if (after !== before) await save(userId, after).catch(() => {});
  return after;
}

export async function forgetBox(userId: string, id: string): Promise<KnownBox[]> {
  const left = (await knownBoxes(userId)).filter((b) => b.id !== id);
  await save(userId, left);
  return left;
}

/** While the phone reaches its box the normal, signed-in way: give the box this
 *  phone's public key and remember the box. Safe to repeat; says false when the
 *  box is too old or is not a Yaver Box. */
export async function enrolPhone(userId: string, way: BoxWay, box: { id: string; name: string; publicKey?: string }): Promise<boolean> {
  if (!box.publicKey) return false;
  const key = await phoneKey(userId);
  const res = await way.request("/box/direct/phones", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: key.id, name: Platform.OS === "ios" ? "iPhone" : "Android phone", publicKey: key.publicKey }),
  }, 8000);
  const reply = await res.json().catch(() => null) as { ok?: boolean; boxPublicKey?: string; addresses?: unknown } | null;
  // The key our server lists for this box is the one the phone will trust later.
  if (!res.ok || !reply?.ok || reply.boxPublicKey !== box.publicKey) return false;
  const addresses = Array.isArray(reply.addresses) ? reply.addresses.filter((a): a is string => typeof a === "string" && /^[\d.]+:\d+$/.test(a)) : [];
  await save(userId, rememberBox(await knownBoxes(userId), { id: box.id, name: box.name, publicKey: box.publicKey, addresses }));
  return true;
}

/** The way to a remembered box with no internet, or null when this phone never met it. */
export async function directWay(userId: string, boxId: string, options: DirectOptions = {}): Promise<DirectBoxWay | null> {
  const box = (await knownBoxes(userId)).find((b) => b.id === boxId);
  return box ? new DirectBoxWay(box, await phoneKey(userId), phoneCrypto, { keepAliveMs: 60_000, ...options }) : null;
}

/** Which remembered boxes answer right now, each proving it is that box.
 *  "locked" is filled with those that say they are locked with their button. */
export async function boxesNearby(userId: string, boxes: KnownBox[], locked?: Set<string>): Promise<Set<string>> {
  if (!boxes.length) return new Set();
  const key = await phoneKey(userId);
  const found = await Promise.all(boxes.map(async (box) => {
    const way = new DirectBoxWay(box, key, phoneCrypto);
    try {
      await way.open();
      if (locked) {
        const said = await way.request("/kvm/status", {}, 4000).then((res) => res.json()).catch(() => null);
        if (boxSaysLocked(said)) locked.add(box.id);
      }
      return box.id;
    } catch { return ""; } finally { way.close(); }
  }));
  return new Set(found.filter(Boolean));
}
