// Phones that may use a box without internet: reading the box's list and its
// answer to "remove this phone". Route: GET and DELETE /box/direct/phones
// (desktop/agent/box_direct.go, handleBoxDirectPhones).
// No phone libraries in here, so the tests run this in plain Node.

export interface BoxPhone { id: string; name: string; addedAt: number; thisPhone: boolean }

const text = (v: unknown) => (typeof v === "string" ? v : "");
const ID = /^[A-Za-z0-9_-]{8,64}$/; // the box accepts only such ids

/** The box's list. It marks the asking phone itself only on the way without
 *  internet; with internet the phone knows its own id (myId). null = not an answer. */
export function parsePhones(raw: unknown, myId = ""): BoxPhone[] | null {
  const r = raw as { ok?: unknown; phones?: unknown } | null;
  if (!r || typeof r !== "object" || r.ok !== true || !Array.isArray(r.phones)) return null;
  return r.phones
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === "object" && ID.test(text((p as Record<string, unknown>).id)))
    .map((p) => ({
      id: text(p.id), name: text(p.name).trim() || "Phone", addedAt: Number(p.addedAt) || 0,
      thisPhone: p.thisPhone === true || (myId !== "" && p.id === myId),
    }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The line under a phone's name. addedAt is in seconds, as the box keeps it. */
export function phoneLine(p: BoxPhone): string {
  const d = p.addedAt > 0 ? new Date(p.addedAt * 1000) : null;
  const added = d ? `Added ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "";
  return [p.thisPhone ? "This phone" : "", added].filter(Boolean).join(" · ");
}

export function removePath(id: string, last = false): string {
  return `/box/direct/phones?id=${encodeURIComponent(id)}${last ? "&last=true" : ""}`;
}

export type RemoveAnswer =
  /** Done. "what" is the box's own sentence about what changed. */
  | { kind: "removed"; what: string; phones: BoxPhone[] }
  /** The box wants a yes first: this is the last phone. "question" is its sentence. */
  | { kind: "last"; question: string }
  /** The box does not have this phone. Nothing was removed. */
  | { kind: "unknown"; message: string }
  | { kind: "failed"; message: string };

const LAST_FALLBACK = "This is the only phone that can use the box without internet. Without it the box can be used only while it has internet.";
export const NO_ANSWER = "The box did not answer. Check its power and Wi-Fi.";

/** Reads the box's answer to DELETE /box/direct/phones. */
export function removeAnswer(status: number, raw: unknown, myId = ""): RemoveAnswer {
  const r = (raw && typeof raw === "object" ? raw : {}) as { code?: unknown; error?: unknown; removed?: { what?: unknown } };
  const code = text(r.code);
  if (status === 409 && code === "BOX_LAST_PHONE") {
    // "BOX_LAST_PHONE: <sentence> Ask again with last=true to remove it."
    const said = text(r.error).replace(/^BOX_LAST_PHONE:\s*/, "").replace(/\s*Ask again with last=true[^.]*\.\s*$/, "").trim();
    return { kind: "last", question: said || LAST_FALLBACK };
  }
  if (status === 404 && code === "BOX_PHONE_UNKNOWN") {
    return { kind: "unknown", message: "The box does not know this phone any more. Nothing was removed." };
  }
  if (status === 404) return { kind: "failed", message: "Update the box to see its phones." };
  if (code === "BOX_DIRECT_NOT_ALLOWED") return { kind: "failed", message: "This is not possible without internet." };
  const phones = status >= 200 && status < 300 ? parsePhones(raw, myId) : null;
  if (!phones) return { kind: "failed", message: status ? "The phone was not removed. Try again." : NO_ANSWER };
  return { kind: "removed", what: text(r.removed?.what) || "The phone was removed.", phones };
}

/** The first question, before anything is sent. null = send at once: for the
 *  last phone the box itself says what it means, and that is asked instead. */
export function removeQuestion(p: BoxPhone, count: number): { title: string; text: string } | null {
  if (count <= 1) return null;
  return {
    title: p.thisPhone ? "Remove this phone?" : `Remove ${p.name}?`,
    text: p.thisPhone ? "This phone can then use the box only with internet." : "It can then use the box only with internet.",
  };
}
