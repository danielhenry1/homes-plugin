// What each conversation has already seen, so homes don't come back while the user is refining.
// ChatGPT sends an anonymous conversation id with every call. Kept in memory only: a restart forgets it,
// and then the ids ChatGPT passes along are the fallback.
import { randomUUID } from "node:crypto";
import type { Criteria } from "./homes.ts";
export type Listing = { status: "for_sale" | "pending" | "recently_sold" | "not_listed"; price?: number; source_url?: string };
export type Finding = { wish: string; verdict: "yes" | "no" | "unclear"; note: string; source_url?: string };
export type Memory = { listings: Map<string, Listing>; criteria: Criteria | null; asked: string; wishes: string[]; findings: Map<string, Finding[]>; shown: Set<string>; liked: Set<string>; passed: Set<string>; judged: Set<string>; badPhoto: Set<string>; list: string[]; listed: Set<string>; rounds: number; offered: Set<string>; short: number };
const sessions = new Map<string, Memory>();
const fresh = (): Memory => ({ listings: new Map(), criteria: null, asked: "", wishes: [], findings: new Map(), shown: new Set(), liked: new Set(), passed: new Set(), judged: new Set(), badPhoto: new Set(), list: [], listed: new Set(), rounds: 0, offered: new Set(), short: 0 });

export function recall(session: unknown): Memory {
  if (typeof session !== "string" || !session) return fresh();
  const m = sessions.get(session) ?? fresh();
  sessions.delete(session);
  sessions.set(session, m); // most recently used goes last
  if (sessions.size > 1000) sessions.delete(sessions.keys().next().value!);
  return m;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SALE = /\b(for sale|on the market|active listing|currently listed)\b/i;
/** What research says about one wish for one home. Only a yes with a page behind it counts as confirmed. */
export function standing(m: Memory, id: string, wish: string): Finding {
  const l = m.listings.get(id);
  if (SALE.test(wish) && l) return l.status === "for_sale" ? { wish, verdict: "yes", note: "Listed for sale", source_url: l.source_url } : { wish, verdict: "no", note: { pending: "Sale pending", recently_sold: "Recently sold", not_listed: "No listing found" }[l.status], source_url: l.source_url };
  const f = m.findings.get(id)?.find((x) => plain(x.wish) === plain(wish));
  if (!f) return { wish, verdict: "unclear", note: "Not checked yet" };
  return f.verdict !== "unclear" && !f.source_url ? { ...f, wish, verdict: "unclear", note: "No source to back this up" } : { ...f, wish };
}
export const confirmed = (m: Memory, id: string) => m.wishes.every((w) => standing(m, id, w).verdict === "yes");
export function note(m: Memory, id: string, f: Finding) {
  m.findings.set(id, [...(m.findings.get(id) ?? []).filter((x) => plain(x.wish) !== plain(f.wish)), f]);
}

const PLACE = ["near", "area", "outline", "close_to"] as const;
const placed = (c: Criteria) => PLACE.some((k) => c[k]);
/** The last search's criteria that this one leaves out. Moving to another place, or changing a number, isn't leaving one out. */
function missing(was: Criteria, now: Criteria): (keyof Criteria)[] {
  return (Object.keys(was) as (keyof Criteria)[]).filter((k) => was[k] != null && was[k] !== false && now[k] == null && k !== "radius_miles" && !((PLACE as readonly string[]).includes(k) && placed(now)));
}
/** Puts back whatever ChatGPT forgot to resend since the last search. */
export function restore(m: Memory, now: Criteria): Criteria {
  if (!m.criteria) return now;
  const out: any = { ...now };
  for (const k of missing(m.criteria, now)) { out[k] = m.criteria[k]; if (k === "near") out.radius_miles ??= m.criteria.radius_miles; }
  return out;
}
const alike = (a: string, b: string) => plain(a) === plain(b) || plain(a).split(" ").some((w) => w.length > 3 && plain(b).split(" ").includes(w));
/** A different request gets a fresh research allowance. Rewording a wish or resending the same search doesn't. */
export function sameRequest(m: Memory, now: Criteria, wishes: string[]): boolean {
  const flat = (c: Criteria) => JSON.stringify(Object.entries(c).filter(([, v]) => v != null && v !== false).sort(([a], [b]) => a.localeCompare(b)));
  return !!m.criteria && flat(m.criteria) === flat(now) && m.wishes.length === wishes.length && wishes.every((w) => m.wishes.some((x) => alike(w, x)));
}
/** Names what a new search dropped since the last one. Sending the same search again confirms it was on purpose. */
export function dropped(m: Memory, now: Criteria, wishes?: string[]): string[] {
  const gone = m.criteria ? [...missing(m.criteria, now).map((k) => `${k}: ${JSON.stringify(m.criteria![k])}`), ...(wishes ? m.wishes.filter((w) => !wishes.some((x) => alike(w, x))).map((w) => `wish: ${w}`) : [])] : [];
  const asked = JSON.stringify([now, wishes]);
  if (gone.length && m.asked !== asked) { m.asked = asked; return gone; }
  m.asked = ""; return [];
}

export function react(m: Memory, liked: string[] = [], passed: string[] = []) {
  for (const id of liked) { m.liked.add(id); m.passed.delete(id); m.shown.add(id); }
  for (const id of passed) { m.passed.add(id); m.liked.delete(id); m.shown.add(id); }
}

const PHOTO = /\b(photo|picture|image)s?\b/i, ABOUT_HOME = /\b(small|big|large|tiny|huge|yard|lot|location|area|neighbou?rhood|street|far|age|style|old|new|dated|ugly|value|price|pricey|expensive|cheap|cost)\b/i;
/** A bad photo says nothing about the home, so when it's the only reason, this round's passes stay out of what we learn. */
export function photoOnly(m: Memory, passed: string[], reasons = ""): boolean {
  const only = PHOTO.test(reasons) && !ABOUT_HOME.test(reasons);
  for (const id of passed) { if (only && !m.judged.has(id)) m.badPhoto.add(id); m.judged.add(id); }
  return only;
}

// Export links: a long random address per search, kept in memory only and gone after a restart.
type Export = { criteria: any; memory: Memory; cards?: any[] }; // cards: just the homes on screen
const exports_ = new Map<string, Export>();
export function saveExport(criteria: any, memory: Memory, cards?: any[]): string {
  const id = randomUUID();
  exports_.set(id, { criteria, memory, cards });
  if (exports_.size > 500) exports_.delete(exports_.keys().next().value!);
  return id;
}
export const getExport = (id: string) => exports_.get(id);
