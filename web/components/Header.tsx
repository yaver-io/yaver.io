"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useRef, useEffect } from "react";
import Logo from "./Logo";
import { useAuth } from "@/lib/use-auth";
import { isAppSurfacePath } from "@/lib/app-surface";

const LINKS = [["How it works", "/#setup"], ["Security", "/#security"], ["Questions", "/#questions"], ["Download", "/download"]];

function UserMenu({ user, logout }: { user: { email: string; name?: string; avatarUrl?: string }; logout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const initials = (user.name || user.email)
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-full transition-opacity hover:opacity-80"
        aria-label="User menu"
      >
        {user.avatarUrl ? (
          <img
            src={user.avatarUrl}
            alt=""
            className="h-8 w-8 rounded-full border border-surface-700"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-700 text-xs font-semibold text-surface-200">
            {initials}
          </div>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-56 rounded-lg border border-surface-800 bg-surface-950 py-1 shadow-xl">
          <div className="border-b border-surface-800 px-4 py-3">
            {user.name && (
              <p className="text-sm font-medium text-surface-200">{user.name}</p>
            )}
            <p className="truncate text-xs text-surface-500">{user.email}</p>
          </div>
          <Link
            href="/pcs"
            className="flex items-center gap-2 px-4 py-2.5 text-sm text-surface-400 transition-colors hover:bg-surface-900 hover:text-surface-200"
            onClick={() => setOpen(false)}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0V12a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 12V5.25" />
            </svg>
            My PCs
          </Link>
          <button
            onClick={() => { setOpen(false); logout(); }}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-surface-400 transition-colors hover:bg-surface-900 hover:text-surface-200"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
            </svg>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export default function Header() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { user, isLoading, isAuthenticated, logout } = useAuth();
  const pathname = usePathname();
  // Sign-in → app only: on the auth flow and the app surfaces themselves
  // there is NO marketing chrome (Pricing / FAQ / Docs / Developers /
  // Download / Blog / search). The page IS the product there. The dashboard
  // additionally hides the whole header via `body.dashboard-mode`.
  const isAppSurface = isAppSurfacePath(pathname ?? "/");

  // The login page (and every /auth* step: totp, device-code, callbacks)
  // renders NO top bar at all — not even the brand bar. The user asked for a
  // bare login page; the auth card itself carries the yaver.io wordmark.
  if (isAppSurface && (pathname?.startsWith("/auth") || pathname === "/ssh")) {
    return null;
  }

  // Other app surfaces get a bare brand bar — chrome-free, no marketing
  // links, no search, no sign-in CTA.
  if (isAppSurface) {
    return (
      <header className="sticky top-0 z-50 border-b border-surface-800/60 bg-surface-950">
        <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <Link href={isAuthenticated ? "/pcs" : "/"} className="flex items-center gap-2.5">
              <Logo />
            </Link>
          </div>
          <div className="hidden items-center gap-8 md:flex">
            {!isLoading && isAuthenticated && user ? (
              <UserMenu user={user} logout={logout} />
            ) : null}
          </div>
          <div className="flex items-center gap-2 md:hidden">
            {!isLoading && isAuthenticated && user ? (
              <UserMenu user={user} logout={logout} />
            ) : null}
          </div>
        </nav>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-50 border-b border-surface-800/60 bg-surface-950">
      <nav className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
        <div className="flex items-center gap-3">
          <Link href={isAuthenticated ? "/pcs" : "/"} className="flex items-center gap-2.5">
            <Logo />
          </Link>
        </div>

        <div className="hidden items-center gap-8 md:flex">
          {!isLoading && isAuthenticated && user ? (
            <>
              <Link href="/pcs" className="text-base text-surface-300 transition-colors hover:text-surface-50">My PCs</Link>
              <UserMenu user={user} logout={logout} />
            </>
          ) : (
            <>
              {LINKS.map(([label, href]) => (
                <a key={href} href={href} className="text-base text-surface-300 transition-colors hover:text-surface-50">{label}</a>
              ))}
              <Link href="/auth" className="btn-primary px-5 py-2 text-sm">
                Log in
              </Link>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 md:hidden">
          {!isLoading && isAuthenticated && user ? (
            <>
              <Link href="/pcs" className="text-base text-surface-300 transition-colors hover:text-surface-50">My PCs</Link>
              <UserMenu user={user} logout={logout} />
            </>
          ) : (
            <button
              className="text-surface-400 hover:text-surface-50"
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label="Toggle menu"
            >
              <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                {mobileOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
                )}
              </svg>
            </button>
          )}
        </div>
      </nav>

      {mobileOpen && !isAuthenticated && (
        <div className="border-t border-surface-800 bg-surface-950 px-6 py-4 md:hidden">
          <div className="flex flex-col gap-4">
            {LINKS.map(([label, href]) => (
              <a key={href} href={href} className="py-2 text-lg text-surface-200 hover:text-surface-50" onClick={() => setMobileOpen(false)}>{label}</a>
            ))}
            <Link href="/auth" className="btn-primary text-center text-sm" onClick={() => setMobileOpen(false)}>Log in</Link>
          </div>
        </div>
      )}
    </header>
  );
}
