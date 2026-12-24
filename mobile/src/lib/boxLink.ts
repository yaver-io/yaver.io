// Bluetooth side of the box setup: finds Yaver Boxes and carries the frames.
import { BleManager, State, type Device } from "react-native-ble-plx";
import { PermissionsAndroid, Platform } from "react-native";
import util from "tweetnacl-util";
import { BoxError, type BoxLink } from "./boxSetup";

const SERVICE = "59415645-0011-4d65-7368-0000000000a0";
const WRITE = "59415645-0012-4d65-7368-0000000000a0";
const NOTIFY = "59415645-0013-4d65-7368-0000000000a0";

export interface FoundBox { id: string; name: string; near: boolean }

let manager: BleManager | null = null;
const ble = () => (manager ??= new BleManager());

async function allowed(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const P = PermissionsAndroid.PERMISSIONS;
  const wanted = Number(Platform.Version) >= 31 ? [P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT] : [P.ACCESS_FINE_LOCATION];
  const got = await PermissionsAndroid.requestMultiple(wanted);
  return wanted.every((p) => got[p] === PermissionsAndroid.RESULTS.GRANTED);
}

/** Reports boxes until stopped. Problems come as BoxError with words for the user. */
export function findBoxes(onFound: (box: FoundBox) => void, onProblem: (e: BoxError) => void): () => void {
  let stopped = false;
  let watching: { remove(): void } | undefined;
  void (async () => {
    if (!(await allowed().catch(() => false))) {
      onProblem(new BoxError("NO_PERMISSION", "Allow Bluetooth for Yaver in the phone's settings."));
      return;
    }
    if (stopped) return;
    watching = ble().onStateChange((state) => {
      if (state === State.PoweredOff) onProblem(new BoxError("BLUETOOTH_OFF", "Turn on Bluetooth."));
      if (state === State.Unauthorized) onProblem(new BoxError("NO_PERMISSION", "Allow Bluetooth for Yaver in the phone's settings."));
      if (state !== State.PoweredOn) return;
      void ble().startDeviceScan([SERVICE], null, (error, device) => {
        if (error) onProblem(new BoxError("SCAN", "The phone could not search. Turn Bluetooth off and on."));
        else if (device) onFound({ id: device.id, name: device.localName || device.name || "Yaver Box", near: (device.rssi ?? -100) > -75 });
      });
    }, true);
  })();
  return () => { stopped = true; watching?.remove(); void ble().stopDeviceScan(); };
}

export async function connectBox(id: string): Promise<BoxLink> {
  let device: Device;
  try {
    await ble().stopDeviceScan();
    device = await ble().connectToDevice(id, { timeout: 12000, requestMTU: 247 });
    await device.discoverAllServicesAndCharacteristics();
  } catch {
    throw new BoxError("CONNECT", "The phone could not connect. Keep it next to the box and try again.");
  }
  const listeners = new Set<(frame: Uint8Array) => void>();
  const watch = device.monitorCharacteristicForService(SERVICE, NOTIFY, (_error, c) => {
    if (c?.value) { const frame = util.decodeBase64(c.value); listeners.forEach((f) => f(frame)); }
  });
  await new Promise((r) => setTimeout(r, 300)); // the subscription has no "ready" event
  return {
    frameSize: Math.max(16, Math.min(240, (device.mtu || 23) - 7)),
    write: async (frame) => { await device.writeCharacteristicWithResponseForService(SERVICE, WRITE, util.encodeBase64(frame)); },
    onFrame: (f) => { listeners.add(f); return () => { listeners.delete(f); }; },
    close: () => { watch.remove(); void device.cancelConnection().catch(() => {}); },
  };
}
