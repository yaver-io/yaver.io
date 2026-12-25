// Phones that may use a box without internet: reading the box's list and its
// answer to "remove this phone". Route: GET and DELETE /box/direct/phones
// (desktop/agent/box_direct.go, handleBoxDirectPhones). Owner only.
//
// Web twin of mobile/src/lib/boxPhones.ts: keep the two in step. A browser is
// never one of these phones, so nothing here marks "this phone".
// Pure, no imports: tested by lib/boxPhones.test.ts.

export interface BoxPhone { id: string; name: string; addedAt: number }

const text = (v: unknown) => (typeof v === "string" ? v : "");
const ID = /^[A-Za-z0-9_-]{8,64}$/; // the box accepts only such ids

export const PHONES_PATH = "/box/direct/phones";

/** The box's list. null = not an answer. */
export function parsePhones(raw: unknown): BoxPhone[] | null {
  const r = raw as { ok?: unknown; phones?: unknown } | null;
  if (!r || typeof r !== "object" || r.ok !== true || !Array.isArray(r.phones)) return null;
  return r.phones
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === "object" && ID.test(text((p as Record<string, unknown>).id)))
    .map((p) => ({ id: text(p.id), name: text(p.name).trim() || "Phone", addedAt: Number(p.addedAt) || 0 }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The line under a phone's name. addedAt is in seconds, as the box keeps it. */
export function phoneLine(p: BoxPhone): string {
  const d = p.addedAt > 0 ? new Date(p.addedAt * 1000) : null;
  return d ? `Added ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "";
}

/** `last` is sent only after the person said yes to the box's own sentence. */
export function removePath(id: string, last = false): string {
  return `${PHONES_PATH}?id=${encodeURIComponent(id)}${last ? "&last=true" : ""}`;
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
export const OLD_BOX = "Update the box to see its phones.";

/** What to show when the list itself did not come. status 0 = no answer at all. */
export function listProblem(status: number): string {
  if (status === 404) return OLD_BOX;
  if (status === 401 || status === 403) return "Only the box's owner can see its phones.";
  return NO_ANSWER;
}

/** Reads the box's answer to DELETE /box/direct/phones. status 0 = no answer. */
export function removeAnswer(status: number, raw: unknown): RemoveAnswer {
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
  if (status === 404) return { kind: "failed", message: OLD_BOX };
  if (status === 401 || status === 403) return { kind: "failed", message: "Only the box's owner can remove a phone." };
  const phones = status >= 200 && status < 300 ? parsePhones(raw) : null;
  if (!phones) return { kind: "failed", message: status ? "The phone was not removed. Try again." : NO_ANSWER };
  return { kind: "removed", what: text(r.removed?.what) || "The phone was removed.", phones };
}

export type PhoneQuestion = { title: string; warn: string; yes: string };

/** The first question, before anything is sent. null = send at once WITHOUT
 *  `last`: for the last phone the box itself says what it means, and that
 *  sentence is asked instead (lastQuestion). */
export function removeQuestion(p: BoxPhone, count: number): PhoneQuestion | null {
  if (count <= 1) return null;
  return { title: `Remove ${p.name}?`, warn: "It can then use the box only with internet.", yes: "Remove" };
}

/** The yes/no for the last phone, with the box's own sentence. */
export function lastQuestion(p: BoxPhone, question: string): PhoneQuestion {
  return { title: `Remove ${p.name}?`, warn: question, yes: "Remove the last phone" };
}

/**
 * The whole removal as steps, so the rule "last=true only after a yes to the
 * box's sentence" is one tested place. `send` does the DELETE; `confirm` shows
 * a question and answers yes or no.
 */
export async function removePhone(
  p: BoxPhone, count: number,
  send: (path: string) => Promise<{ status: number; body: unknown }>,
  confirm: (q: PhoneQuestion) => Promise<boolean>,
): Promise<Exclude<RemoveAnswer, { kind: "last" }> | { kind: "kept" }> {
  const first = removeQuestion(p, count);
  if (first && !(await confirm(first))) return { kind: "kept" };
  const one = await send(removePath(p.id));
  const a = removeAnswer(one.status, one.body);
  if (a.kind !== "last") return a;
  if (!(await confirm(lastQuestion(p, a.question)))) return { kind: "kept" };
  const two = await send(removePath(p.id, true));
  const b = removeAnswer(two.status, two.body);
  // The box must not ask the same thing twice: treat that as not removed.
  return b.kind === "last" ? { kind: "failed", message: "The phone was not removed. Try again." } : b;
}
