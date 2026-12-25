"use client";

// My PCs: every PC with a Yaver Box on this account, and the PCs other people
// shared with me. Each one opens its live view. A box is added with the phone
// app, not here.
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/use-auth";
import { useDevices } from "@/lib/use-devices";
import { boxName } from "@/lib/boxLive";
import type { SharedBox } from "@/lib/boxMore";
import { useSharedPcs } from "@/components/box/useSharedPcs";
import { BLUE, GRAY, INK, PALE, RED } from "@/components/box/kit";

/** The desktop app shows only the app's own pages, so it has no download page to open. */
function useInDesktopApp(): boolean {
  const [inApp, setInApp] = useState(false);
  useEffect(() => { setInApp((window as unknown as { yaver?: { surface?: string } }).yaver?.surface === "desktop-gui"); }, []);
  return inApp;
}

function Shell({ children, onSignOut }: { children: React.ReactNode; onSignOut?: () => void }) {
  const inDesktopApp = useInDesktopApp();
  return (
    <div className="min-h-dvh w-full" style={{ backgroundColor: PALE, color: INK }}>
      <div className="mx-auto w-full max-w-4xl px-4 py-6">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 flex-1 text-2xl font-bold">My PCs</h1>
          {onSignOut ? (
            <>
              {inDesktopApp ? null : <Link href="/download" className={`${button} border bg-white`} style={{ borderColor: GRAY, color: INK }}>Get the app</Link>}
              <button type="button" onClick={onSignOut} className={`${button} border bg-white`} style={{ borderColor: GRAY, color: INK }}>Sign out</button>
            </>
          ) : null}
        </div>
        {children}
      </div>
    </div>
  );
}

const button = "inline-flex min-h-[40px] items-center rounded-lg px-4 text-[15px] font-semibold";

export default function PcsPage() {
  const { token, isLoading, sessionExpired, logout } = useAuth();
  const { devices, loading, error, refreshDevices } = useDevices(token);
  const shared = useSharedPcs(token);
  const [leaving, setLeaving] = useState<SharedBox | null>(null);
  const inDesktopApp = useInDesktopApp();

  if (isLoading) return <Shell><p className="mt-4 text-base">One moment…</p></Shell>;
  if (!token) {
    return (
      <Shell>
        <p className="mt-4 text-base">{sessionExpired ? "You were signed out. Sign in again to see your PCs." : "Sign in to see your PCs."}</p>
        <a href="/auth?return=/pcs" className={`${button} mt-4 text-white`} style={{ backgroundColor: BLUE }}>Sign in</a>
      </Shell>
    );
  }

  return (
    <Shell onSignOut={logout}>
      {error ? <p role="alert" className="mt-4 text-base">Your PCs could not be loaded. Check this computer's internet.</p> : null}
      {shared.problem ? <p role="alert" className="mt-4 text-base font-semibold" style={{ color: RED }}>{shared.problem}</p> : null}
      {shared.invitations.map((i) => (
        <div key={i.id} className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border bg-white p-4" style={{ borderColor: GRAY }}>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-bold">{i.owner} invites you</p>
            <p className="text-[15px]">You can see and control {i.name}.</p>
          </div>
          <button type="button" onClick={() => { void shared.change("unshare", i.id); }} className={`${button} border bg-white`} style={{ borderColor: GRAY, color: INK }}>Decline</button>
          <button type="button" onClick={() => { void shared.change("accept", i.id); }} className={`${button} text-white`} style={{ backgroundColor: BLUE }}>Accept</button>
        </div>
      ))}
      {!devices.length && !shared.boxes.length ? (
        <div className="mt-4 rounded-xl border bg-white p-5" style={{ borderColor: GRAY }}>
          <p className="text-lg font-bold">{loading ? "Looking for your boxes" : "No box yet"}</p>
          {loading ? null : (
            <>
              <p className="mt-1 text-base">Add your box from the Yaver app on your phone. Have the box and its power cable ready. Its PC then shows up here.</p>
              {inDesktopApp ? null : <Link href="/download" className={`${button} mr-2 mt-4 text-white`} style={{ backgroundColor: BLUE }}>Get the phone app</Link>}
              <button type="button" onClick={() => { void refreshDevices(); }} className={`${button} mt-4 border bg-white`} style={{ borderColor: GRAY, color: INK }}>
                Check again
              </button>
            </>
          )}
        </div>
      ) : (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2">
          {devices.map((d) => {
            const name = boxName(d);
            const href = `/pcs/${encodeURIComponent(d.id)}`;
            return (
              <li key={d.id} className="rounded-xl border bg-white p-3" style={{ borderColor: GRAY }}>
                {d.online ? (
                  <Link href={href} aria-label={`${name}, open`} className="flex h-28 items-center justify-center rounded-lg text-base font-semibold text-white"
                    style={{ backgroundColor: BLUE }}>
                    Open
                  </Link>
                ) : (
                  <div className="flex h-28 items-center justify-center rounded-lg text-base font-semibold" style={{ backgroundColor: GRAY, color: INK }}>
                    Offline
                  </div>
                )}
                <p className="mt-3 truncate text-lg font-bold">{name}</p>
                {d.online ? (
                  <p className="text-[15px]">Box online</p>
                ) : (
                  <>
                    <p className="text-[15px]">Box offline. Check that the box has power. If the Wi-Fi changed, set the box up again.</p>
                    <Link href={href} className={`${button} mt-2 border bg-white`} style={{ borderColor: GRAY, color: INK }}>Try anyway</Link>
                  </>
                )}
              </li>
            );
          })}
          {shared.boxes.map((b) => {
            const href = `/pcs/${encodeURIComponent(b.deviceId)}`;
            return (
              <li key={b.shareId} className="rounded-xl border bg-white p-3" style={{ borderColor: GRAY }}>
                {b.online ? (
                  <Link href={href} aria-label={`${b.name}, open`} className="flex h-28 items-center justify-center rounded-lg text-base font-semibold text-white"
                    style={{ backgroundColor: BLUE }}>
                    Open
                  </Link>
                ) : (
                  <div className="flex h-28 items-center justify-center rounded-lg text-base font-semibold" style={{ backgroundColor: GRAY, color: INK }}>
                    Offline
                  </div>
                )}
                <p className="mt-3 truncate text-lg font-bold">{b.name}</p>
                <p className="text-[15px]">{b.online ? `From ${b.owner}` : `From ${b.owner}. Box offline. Ask ${b.owner} to check the box.`}</p>
                {leaving?.shareId === b.shareId ? (
                  <div role="alertdialog" aria-label={`Stop using ${b.name}?`} className="mt-2">
                    <p className="text-[15px] font-semibold">Stop using {b.name}? {b.owner} has to invite you again.</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setLeaving(null)} className={`${button} border bg-white`} style={{ borderColor: GRAY, color: INK }}>Cancel</button>
                      <button type="button" onClick={() => { setLeaving(null); void shared.change("unshare", b.shareId); }} className={`${button} text-white`} style={{ backgroundColor: RED }}>Stop using it</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" onClick={() => setLeaving(b)} className={`${button} mt-2 border bg-white`} style={{ borderColor: GRAY, color: INK }}>Stop using this PC</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {devices.length || shared.boxes.length ? (
        <p className="mt-6 text-[15px]">To add another box, use the Yaver app on your phone.</p>
      ) : null}
      {shared.notice ? <p className="mt-2 text-[15px]">{shared.notice}</p> : null}
    </Shell>
  );
}
