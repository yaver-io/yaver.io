"use client";

// My PCs: every PC with a Yaver Box on this account. Each one opens its live view.
import Link from "next/link";
import { useAuth } from "@/lib/use-auth";
import { useDevices } from "@/lib/use-devices";
import { boxName } from "@/lib/boxLive";

const BLUE = "#2A3FD0";
const GRAY = "#D3D3D3";
const PALE = "#ECECEC";
const INK = "#171A2E";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh w-full" style={{ backgroundColor: PALE, color: INK }}>
      <div className="mx-auto w-full max-w-4xl px-4 py-6">
        <h1 className="text-2xl font-bold">My PCs</h1>
        {children}
      </div>
    </div>
  );
}

const button = "inline-flex min-h-[40px] items-center rounded-lg px-4 text-[15px] font-semibold";

export default function PcsPage() {
  const { token, isLoading, sessionExpired } = useAuth();
  const { devices, loading, error, refreshDevices } = useDevices(token);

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
    <Shell>
      {error ? <p role="alert" className="mt-4 text-base">Your PCs could not be loaded. Check this computer's internet.</p> : null}
      {!devices.length ? (
        <div className="mt-4 rounded-xl border bg-white p-5" style={{ borderColor: GRAY }}>
          <p className="text-lg font-bold">{loading ? "Looking for your boxes" : "No box yet"}</p>
          {loading ? null : (
            <>
              <p className="mt-1 text-base">Set up your first box with the Yaver app on your phone. Its PC then shows up here.</p>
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
        </ul>
      )}
    </Shell>
  );
}
