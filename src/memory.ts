// What each conversation has already seen, so homes don't come back while the user is refining.
// ChatGPT sends an anonymous conversation id with every call. Kept in memory only: a restart forgets it,
// and then the ids ChatGPT passes along are the fallback.
import { randomUUID } from "node:crypto";
export type Listing = { status: "for_sale" | "pending" | "recently_sold" | "not_listed"; price?: number; source_url?: string };
export type Memory = { listings: Map<string, Listing>; shown: Set<string>; liked: Set<string>; passed: Set<string>; list: string[]; listed: Set<string>; rounds: number };
const sessions = new Map<string, Memory>();
const fresh = (): Memory => ({ listings: new Map(), shown: new Set(), liked: new Set(), passed: new Set(), list: [], listed: new Set(), rounds: 0 });

export function recall(session: unknown): Memory {
  if (typeof session !== "string" || !session) return fresh();
  const m = sessions.get(session) ?? fresh();
  sessions.delete(session);
  sessions.set(session, m); // most recently used goes last
  if (sessions.size > 1000) sessions.delete(sessions.keys().next().value!);
  return m;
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
