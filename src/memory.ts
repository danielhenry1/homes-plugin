// What each conversation has already seen, so homes don't come back while the user is refining.
// ChatGPT sends an anonymous conversation id with every call. Kept in memory only: a restart forgets it,
// and then the ids ChatGPT passes along are the fallback.
export type Memory = { shown: Set<string>; liked: Set<string>; passed: Set<string>; list: string[]; listed: Set<string>; rounds: number };
const sessions = new Map<string, Memory>();
const fresh = (): Memory => ({ shown: new Set(), liked: new Set(), passed: new Set(), list: [], listed: new Set(), rounds: 0 });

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
