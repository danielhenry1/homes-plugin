// What each conversation has already seen, so homes don't come back while the user is refining.
// ChatGPT sends an anonymous conversation id with every call. Kept in memory only: a restart forgets it,
// and then the ids ChatGPT passes along are the fallback.
import { randomUUID } from "node:crypto";
export type Listing = { status: "for_sale" | "pending" | "recently_sold" | "not_listed"; price?: number; source_url?: string };
export type Finding = { wish: string; verdict: "yes" | "no" | "unclear"; note: string; source_url?: string };
export type Memory = { listings: Map<string, Listing>; wishes: string[]; findings: Map<string, Finding[]>; shown: Set<string>; liked: Set<string>; passed: Set<string>; list: string[]; listed: Set<string>; rounds: number };
const sessions = new Map<string, Memory>();
const fresh = (): Memory => ({ listings: new Map(), wishes: [], findings: new Map(), shown: new Set(), liked: new Set(), passed: new Set(), list: [], listed: new Set(), rounds: 0 });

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

export function react(m: Memory, liked: string[] = [], passed: string[] = []) {
  for (const id of liked) { m.liked.add(id); m.passed.delete(id); m.shown.add(id); }
  for (const id of passed) { m.passed.add(id); m.liked.delete(id); m.shown.add(id); }
}

// Export links: a long random address per search, kept in memory only and gone after a restart.
const exports_ = new Map<string, { criteria: any; memory: Memory }>();
export function saveExport(criteria: any, memory: Memory): string {
  const id = randomUUID();
  exports_.set(id, { criteria, memory });
  if (exports_.size > 500) exports_.delete(exports_.keys().next().value!);
  return id;
}
export const getExport = (id: string) => exports_.get(id);
