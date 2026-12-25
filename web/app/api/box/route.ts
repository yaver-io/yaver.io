import { NextRequest, NextResponse } from "next/server";

import { CONVEX_URL } from "@/lib/constants";
import { sharedAskBody } from "@/lib/boxMore";

// PCs shared with me, for the browser. Our account server's /box route answers
// phones only (it has no answer for a browser's cross-site check), so the page
// asks here, on its own site, and this passes the question on.
//
// Same sign-in, same checks: the caller's own sign-in goes on unchanged in the
// Authorization header and the account server decides. Only the four questions
// a guest needs are passed on (lib/boxMore.ts sharedAskBody); sharing a box
// with somebody stays in the phone app.

const WAIT_MS = 10_000;

export async function POST(request: NextRequest) {
  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ") || !auth.slice(7).trim()) {
    return NextResponse.json({ ok: false, code: "SIGNED_OUT" }, { status: 401 });
  }
  const body = sharedAskBody(await request.json().catch(() => null));
  if (!body) return NextResponse.json({ ok: false, code: "BAD_REQUEST" }, { status: 400 });

  try {
    const upstream = await fetch(`${CONVEX_URL}/box`, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const reply = await upstream.json().catch(() => null);
    if (!reply || typeof reply !== "object") return NextResponse.json({ ok: false, code: "OFFLINE" }, { status: 502 });
    return NextResponse.json(reply, { status: upstream.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, code: "OFFLINE" }, { status: 504 });
  }
}
