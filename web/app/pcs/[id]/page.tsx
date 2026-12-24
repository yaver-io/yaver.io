"use client";

// One PC: its live picture, with this computer's keyboard and mouse.
import Link from "next/link";
import { useParams } from "next/navigation";
import { useAuth } from "@/lib/use-auth";
import { useDevices } from "@/lib/use-devices";
import LivePc from "@/components/box/LivePc";

const BLUE = "#2A3FD0";
const PALE = "#ECECEC";
const INK = "#171A2E";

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

  if (isLoading) return <Note text="One moment…" href="/pcs" link="My PCs" />;
  if (!token) {
    return <Note text={sessionExpired ? "You were signed out. Sign in again to see this PC." : "Sign in to see this PC."}
      href={`/auth?return=${encodeURIComponent(`/pcs/${encodeURIComponent(id)}`)}`} link="Sign in" />;
  }
  const device = devices.find((d) => d.id === id);
  if (!device) {
    if (loading) return <Note text="Looking for this PC…" href="/pcs" link="My PCs" />;
    return <Note text={error ? "Your PCs could not be loaded. Check this computer's internet." : "This PC is not on your account."} href="/pcs" link="My PCs" />;
  }
  return <LivePc device={device} token={token} />;
}
