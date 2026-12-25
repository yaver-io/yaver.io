"use client";

// One PC: its live picture, with this computer's keyboard and mouse. The PC is
// one of my own, or one somebody shared with me.
import Link from "next/link";
import { useMemo } from "react";
import { useParams } from "next/navigation";
import { useAuth } from "@/lib/use-auth";
import { useDevices } from "@/lib/use-devices";
import { boxName } from "@/lib/boxLive";
import LivePc, { type LiveTarget } from "@/components/box/LivePc";
import { closeBox, openBox, openSharedBox } from "@/components/box/boxWay";
import { useSharedPcs } from "@/components/box/useSharedPcs";
import { BLUE, INK, PALE } from "@/components/box/kit";

function Note({ text, href, link }: { text: string; href: string; link: string }) {
  return (
    <div className="flex min-h-dvh w-full flex-col items-center justify-center gap-4 p-6 text-center" style={{ backgroundColor: PALE, color: INK }}>
      <p className="text-lg">{text}</p>
      <Link href={href} className="inline-flex min-h-[40px] items-center rounded-lg px-4 text-[15px] font-semibold text-white" style={{ backgroundColor: BLUE }}>
        {link}
      </Link>
    </div>
  );
}

export default function PcPage() {
  const params = useParams<{ id?: string }>();
  const id = decodeURIComponent(String(params.id ?? ""));
  const { token, isLoading, sessionExpired } = useAuth();
  const { devices, loading, error } = useDevices(token);
  const shared = useSharedPcs(token);

  const device = devices.find((d) => d.id === id);
  const guestBox = device ? undefined : shared.boxes.find((b) => b.deviceId === id);
  // Rebuilt only when the PC or the sign-in changes, so the picture is not restarted by a list refresh.
  const ownKey = device ? `${device.id}|${device.host}|${device.port}` : "";
  const target = useMemo<LiveTarget | null>(() => {
    if (!token) return null;
    if (device) return { id: device.id, name: boxName(device), guest: false, open: () => openBox(device, token), close: () => closeBox(device.id) };
    if (guestBox) return { id: guestBox.deviceId, name: guestBox.name, guest: true, open: () => openSharedBox(guestBox.deviceId, token), close: () => {} };
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, ownKey, guestBox?.deviceId, guestBox?.name]);

  if (isLoading) return <Note text="One moment…" href="/pcs" link="My PCs" />;
  if (!token) {
    return <Note text={sessionExpired ? "You were signed out. Sign in again to see this PC." : "Sign in to see this PC."}
      href={`/auth?return=${encodeURIComponent(`/pcs/${encodeURIComponent(id)}`)}`} link="Sign in" />;
  }
  if (!target) {
    if (loading || !shared.loaded) return <Note text="Looking for this PC…" href="/pcs" link="My PCs" />;
    return <Note text={error ? "Your PCs could not be loaded. Check this computer's internet." : "This PC is not on your account."} href="/pcs" link="My PCs" />;
  }
  return <LivePc target={target} />;
}
