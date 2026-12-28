// Turns the places ChatGPT finds into points on the ground: an address, a street corner, or coordinates.
// An address in the county's home records is placed from those. Any other, such as a shop, is looked up with the US Census
// Bureau's free service, and if that fails it is estimated from the homes along the same street.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type Spot = { text: string; latitude: number; longitude: number; rough?: boolean };
const SHORT: Record<string, string> = { street: "St", avenue: "Ave", av: "Ave", boulevard: "Blvd", road: "Rd", drive: "Dr", court: "Ct", place: "Pl", lane: "Ln", terrace: "Ter", parkway: "Pkwy", pky: "Pkwy", circle: "Cir", highway: "Hwy", square: "Sq", trail: "Trl", plaza: "Plz", north: "N", south: "S", east: "E", west: "W" };
const SUFFIX = /\s+(St|Ave|Blvd|Rd|Dr|Ct|Pl|Ln|Ter|Pkwy|Cir|Way|Hwy|Sq|Trl|Plz)$/i;
// "West North Avenue" is W North Ave: a direction right before the suffix is the street's own name
export const tidy = (s: string) => s.replace(/\b(north|south|east|west)\b(?=\s*$|\s+(?:st|street|ave?|avenue|blvd|boulevard|rd|road)\b\.?\s*(?:,|$))/gi, (w) => w + "\u2060").replace(/\b[a-z]+\b\.?(?!\u2060)/gi, (w) => SHORT[w.toLowerCase().replace(".", "")] ?? w.replace(".", "")).replace(/\u2060/g, "").replace(/\s+/g, " ").trim();
export const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f'’.]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Drops the state, county and ZIP code from the end. */
export const trim = (s: string) => { let q = s.trim(), was; do { was = q; q = q.replace(/[\s,]+(il|illinois|usa|us|united states|cook county|\d{5}(-\d{4})?)\.?$/i, "").trim(); } while (q !== was); return q; };
export const noUnit = (s: string) => s.replace(/[\s,]*(?:#|\b(?:unit|apt|apartment|suite|ste)\b\.?)\s*#?\s*([\w-]+)/gi, " $1").trim();
const inCounty = (lat: number, lon: number) => lat > 41.4 && lat < 42.2 && lon > -88.3 && lon < -87.4;

export function geocoder(db: DatabaseSync) {
  const near = db.prepare("SELECT num, city, zip, latitude, longitude FROM streets WHERE street = ? COLLATE NOCASE AND num BETWEEN ? AND ?");
  const along = db.prepare("SELECT latitude, longitude FROM streets WHERE street = ? COLLATE NOCASE");
  let names: Map<string, string[]> | null = null; // "halsted" to "N Halsted St", "S Halsted St"
  const base = (s: string) => tidy(s).replace(/^[NSEW]\s+/i, "").replace(SUFFIX, "").toLowerCase();

  function address(text: string, exact = false): Spot | null {
    const zip = text.match(/\b(60\d{3})(?:-\d{4})?\s*$/)?.[1], parts = trim(text).split(",").map((x) => x.trim()), m = parts[0].match(/^(\d+)(?:-\d+)?\s+(.+)$/);
    if (!m) return null;
    const num = +m[1];
    let town = parts.length > 1 ? norm(parts.at(-1)!) : "", street = tidy(m[2].replace(/[\s,]*(#|\b(unit|apt|apartment|suite|ste|fl|floor)\b).*$/i, ""));
    // "3200 W North Ave Chicago": the town may follow without a comma
    if (!town) { const t = street.match(/^(.*?\b(?:St|Ave|Blvd|Rd|Dr|Ct|Pl|Ln|Ter|Pkwy|Cir|Way|Hwy|Sq|Trl|Plz))\s+([a-z ]{4,})$/i); if (t) { street = t[1]; town = norm(t[2]); } }
    const options = /^[NSEW] /i.test(street) ? [street, street.slice(2)] : [street, ...["N", "S", "E", "W"].map((d) => `${d} ${street}`)];
    for (const s of options) {
      // look further along the street only when the block itself has no homes, as on shopping streets
      for (const reach of exact ? [0] : [200, 1200]) {
        const all = near.all(s, num - reach, num + reach) as any[];
        let rows = town ? all.filter((r) => norm(r.city ?? "") === town) : zip ? all.filter((r) => r.zip === zip) : all;
        if (!rows.length && zip) rows = all.filter((r) => r.zip === zip); // mail towns and real towns differ
        if (!town && !zip && new Set(rows.map((r) => r.city)).size > 1) rows = rows.filter((r) => r.city === "Chicago");
        rows.sort((a, b) => a.num - b.num);
        const lo = rows.filter((r) => r.num <= num).at(-1), hi = rows.find((r) => r.num >= num);
        if (lo && hi) {
          const gap = hi.num - lo.num, t = gap ? (num - lo.num) / gap : 0, miles = Math.hypot(hi.latitude - lo.latitude, (hi.longitude - lo.longitude) * 0.745) * 69;
          // numbers run about 800 to the mile, so a stretch far longer than that is two streets sharing a name
          if (miles < 0.15 + gap / 400) return { text, latitude: lo.latitude + t * (hi.latitude - lo.latitude), longitude: lo.longitude + t * (hi.longitude - lo.longitude), rough: gap > 100 };
        }
        const one = lo && hi ? (num - lo.num < hi.num - num ? lo : hi) : lo ?? hi;
        if (one && Math.abs(one.num - num) <= 100) return { text, latitude: one.latitude, longitude: one.longitude, rough: Math.abs(one.num - num) > 30 };
      }
    }
    return null;
  }

  function corner(text: string): Spot | null {
    const parts = trim(text).split(/\s+(?:and|at)\s+|\s*[&\/]\s*/i);
    if (parts.length !== 2) return null;
    const [one, last] = parts, [two, town] = last.split(",").map((x) => x.trim());
    if (!names) { names = new Map(); for (const { street } of db.prepare("SELECT DISTINCT street FROM streets").all() as any[]) { const b = base(street); names.set(b, [...(names.get(b) ?? []), street]); } }
    // a suffix, when given, tells 79th St from 79th Pl
    const on = (s: string) => { const t = tidy(s), suffix = t.match(SUFFIX)?.[1]; return (names!.get(base(s)) ?? []).filter((n) => !suffix || n.toLowerCase().endsWith(` ${suffix.toLowerCase()}`)).flatMap((n) => (along.all(n) as any[]).map((r) => ({ ...r, way: /^[NS] /i.test(n) ? "ns" : /^[EW] /i.test(n) ? "ew" : "" }))); };
    const A = on(one), B = on(two);
    if (!A.length || !B.length || A.length * B.length > 4e7) return null;
    let best = Infinity, a0: any, b0: any;
    for (const a of A) for (const b of B) { const y = a.latitude - b.latitude, x = (a.longitude - b.longitude) * 0.745, d = y * y + x * x; if (d < best) { best = d; a0 = a; b0 = b; } }
    // on the grid, the north-south street gives the longitude and the east-west street the latitude, even if no home is on the corner
    const [ns, ew] = a0.way === "ns" ? [a0, b0] : [b0, a0], grid = ns.way === "ns" && ew.way === "ew";
    // a numbered street runs straight for miles, so its latitude holds even where the homes near the corner are gone
    const numbered = /^\d+(st|nd|rd|th)$/i.test(base(a0.way === "ew" ? one : two));
    if (Math.sqrt(best) * 69 > (!grid ? 0.12 : numbered ? 1.5 : 0.4)) return null;
    return { text, rough: true, latitude: grid ? ew.latitude : (a0.latitude + b0.latitude) / 2, longitude: grid ? ns.longitude : (a0.longitude + b0.longitude) / 2 };
  }

  const cache = new Map<string, Spot | null>();
  const keyOf = (text: string) => norm(text.replace(/[&\/]/g, " and ")) + (text.includes(",") ? "," : "");
  const keep = (text: string, spot: Spot | null) => { if (cache.size > 5000) cache.clear(); cache.set(keyOf(text), spot); };

  return async function locate(texts: string[]): Promise<(Spot | null)[]> {
    const ask: string[] = [];
    for (const text of texts) {
      if (cache.has(keyOf(text))) continue;
      const c = text.match(/^\s*\(?\s*(-?\d{2}\.\d+)\s*,\s*(-\d{2}\.\d+)\s*\)?\s*$/);
      if (c) keep(text, inCounty(+c[1], +c[2]) ? { text, latitude: +c[1], longitude: +c[2] } : null);
      else { const here = address(text, true) ?? corner(text); if (here || !/^\s*\d+\s+\S/.test(text)) keep(text, here); else ask.push(text); }
    }
    if (ask.length) {
      const found = await census(ask);
      for (const text of ask) { const spot = found?.get(text) ?? address(text); if (spot || found) keep(text, spot); }
    }
    return texts.map((text) => { const hit = cache.get(keyOf(text)); return hit ? { ...hit, text } : null; });
  };
}

/** Only the address itself is sent. Null means the service didn't answer. */
async function census(texts: string[]): Promise<Map<string, Spot> | null> {
  const cell = (s: string) => `"${s.replace(/[",\r\n]/g, " ").trim()}"`;
  const rows = texts.map((text, i) => {
    const parts = trim(text).split(",").map((x) => x.trim()), zip = text.match(/\b(60\d{3})(?:-\d{4})?\s*$/)?.[1] ?? "";
    return [i, parts[0], parts.length > 1 ? parts.at(-1)! : zip ? "" : "Chicago", "IL", zip].map((x) => cell(String(x))).join(",");
  });
  const form = new FormData();
  form.set("benchmark", "Public_AR_Current");
  form.set("addressFile", new Blob([rows.join("\n")], { type: "text/csv" }), "places.csv");
  try {
    const res = await fetch("https://geocoding.geo.census.gov/geocoder/locations/addressbatch", { method: "POST", body: form, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(String(res.status));
    const out = new Map<string, Spot>();
    for (const line of (await res.text()).split("\n")) {
      const cells = [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]), at = cells[5]?.split(",").map(Number), text = texts[+cells[0]];
      if (cells[2] === "Match" && text && at?.length === 2 && inCounty(at[1], at[0])) out.set(text, { text, latitude: at[1], longitude: at[0] });
    }
    return out;
  } catch (error) { console.error("Census address lookup did not answer:", (error as Error).message); return null; }
}

// even-odd rule: a point is inside if a ray from it crosses the outline an odd number of times
export function inside(ring: Spot[], lat: number, lon: number): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.latitude > lat !== b.latitude > lat && lon < ((b.longitude - a.longitude) * (lat - a.latitude)) / (b.latitude - a.latitude) + a.longitude) odd = !odd;
  }
  return odd;
}

export type PlaceSet = { id: string; spots: Spot[]; missed: string[] };
const sets = new Map<string, PlaceSet>();
/** Remembers a set of places, so ChatGPT can send them once and refer to them by id afterwards. */
export function saveSet(spots: Spot[], missed: string[]): PlaceSet {
  const id = "p" + createHash("sha256").update(JSON.stringify(spots.map((s) => [s.latitude, s.longitude]))).digest("hex").slice(0, 10);
  const set = { id, spots, missed: missed.length ? missed : sets.get(id)?.missed ?? [] };
  sets.delete(id); sets.set(id, set);
  if (sets.size > 1000) sets.delete(sets.keys().next().value!);
  return set;
}
export const getSet = (id?: string) => (id ? sets.get(id) : undefined);
