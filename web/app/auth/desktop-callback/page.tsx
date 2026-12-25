"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { DESKTOP_STATE_PARAM, sendDesktopHandoff, tokenFromCookie } from "@/lib/desktopHandoff";

// Bridge page after signing in for Yaver on this computer. The sign-in is in
// this site's cookie (set by the sign-in answer), and goes on in the body of
// one POST to the listener on this computer. Nothing of it is in an address.
function DesktopCallbackHandler() {
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [waited, setWaited] = useState(false);

  useEffect(() => {
    const problem = sendDesktopHandoff(document, tokenFromCookie(document.cookie), searchParams.get(DESKTOP_STATE_PARAM));
    if (problem) {
      setError(problem);
      return;
    }
    setSent(true);
    // The page changes when the listener answers. If it has not after a few
    // seconds, nothing is listening: say so, do not keep spinning.
    const t = setTimeout(() => setWaited(true), 6000);
    return () => clearTimeout(t);
  }, [searchParams]);

  if (error) {
    return (
      <div className="flex min-h-[80vh] items-center justify-center px-6">
        <div className="card max-w-sm p-8 text-center">
          <h2 className="mb-2 text-lg font-semibold text-white">Sign-in not passed on</h2>
          <p className="mb-6 text-sm text-surface-400">{error}</p>
          <a href="/auth" className="btn-primary">
            Try again
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-6">
      <div className="text-center">
        <p className="text-sm text-surface-400">
          {sent ? "Passing the sign-in to Yaver on this computer." : "Loading."}
        </p>
        {waited && (
          <p className="mt-4 text-xs text-surface-500">
            Yaver on this computer did not answer. Start the sign-in again from Yaver, then come back here.
          </p>
        )}
      </div>
    </div>
  );
}

export default function DesktopCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[80vh] items-center justify-center px-6">
          <p className="text-sm text-surface-400">Loading.</p>
        </div>
      }
    >
      <DesktopCallbackHandler />
    </Suspense>
  );
}
