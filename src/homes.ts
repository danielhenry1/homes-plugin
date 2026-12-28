// Read-only questions about the homes file. Nothing here changes any state.
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { geocoder, getSet, inside, noUnit, norm, saveSet, tidy, trim, type PlaceSet, type Spot } from "./geo.ts";

const file = process.env.HOMES_DB ?? fileURLToPath(new URL("../data/build/homes.sqlite", import.meta.url));
const db = new DatabaseSync(file, { readOnly: true });
db.exec("PRAGMA mmap_size = 1000000000; PRAGMA cache_size = -50000; PRAGMA temp_store = FILE;");

export type Point = { label: string; latitude: number; longitude: number };
export type Criteria = {
  near?: Point;
  radius_miles?: number;
  area?: string;
  // places: addresses, street corners or "lat, lon". set: the id of places sent earlier.
  close_to?: { label: string; miles: number; places?: string[]; set?: string }[];
  outline?: { label: string; corners?: string[]; set?: string };
  kind?: "house" | "detached_house" | "condo" | "multi_unit" | "any";
  min_bedrooms?: number; max_bedrooms?: number;
  min_full_baths?: number;
  min_value?: number; max_value?: number;
  min_lot_sqft?: number; max_lot_sqft?: number;
  min_living_sqft?: number; max_living_sqft?: number;
  min_year_built?: number; max_year_built?: number;
  garage?: boolean;
  basement?: "any" | "unfinished";
  central_air?: boolean;
  fireplace?: boolean;
  second_building?: boolean;
  outside_flood_zone?: boolean;
  max_airport_noise_db?: number;
  school?: string;
  lowest_value_on_block?: boolean;
};
export type Home = Record<string, any>;
type Rule = { key: string; label: string; sql: string; args: (string | number)[]; worked_out?: boolean; box?: boolean; show: (h: Home) => string | null };

export const DEFAULT_MILES = 2;
const num = (x: number) => Math.round(x).toLocaleString("en-US");
export const usd = (x: number) => "$" + num(x);
const like = (s: string) => `%${s.trim().replace(/[\\%_]/g, "\\$&")}%`;

const milesSql = (p: Point) =>
  `(69.0 * sqrt((latitude - ${+p.latitude}) * (latitude - ${+p.latitude}) + (longitude - ${+p.longitude}) * (longitude - ${+p.longitude}) * ${Math.cos((p.latitude * Math.PI) / 180) ** 2}))`;
export const milesBetween = (h: Home, p: Point) =>
  69 * Math.hypot(h.latitude - p.latitude, (h.longitude - p.longitude) * Math.cos((p.latitude * Math.PI) / 180));

const KINDS = {
  house: ["Houses and townhouses", "home_type LIKE '%house%'"],
  detached_house: ["Detached houses", "home_type LIKE '%house%' AND home_type <> 'Townhouse or row house'"],
  condo: ["Condos", "home_type = 'Condo'"],
  multi_unit: ["Two-flats and small buildings", "home_type NOT LIKE '%house%' AND home_type <> 'Condo'"],
} as const;

const SPATIAL = new Set(["radius_miles", "outline", "close_to"]);
export const locate = geocoder(db);

const recorded = new Map((db.prepare("SELECT place FROM places").all() as any[]).map((p) => [norm(p.place), p.place as string]));
const areaName = (name: string) => recorded.get(norm(name)) ?? recorded.get(norm(trim(name).replace(/,?\s*chicago$/i, "")));
/** Whether a home is in a named area, for keeping likes with the place they came from. */
export const inArea = (h: Home, area: string) => { const a = areaName(area); return !!a && [h.chicago_neighborhood, h.city, h.zip].includes(a); };

/** Swaps the places ChatGPT sent for a saved set of points. Returns what went wrong, in words it can act on, or null. */
export async function settle(c: Criteria): Promise<{ criteria: Criteria; problem: string | null; sets: { label: string; set: string; checked: number; not_found?: string[] }[] }> {
  const used: { label: string; set: string; checked: number; not_found?: string[] }[] = [];
  let problem = c.area && !areaName(c.area) ? `"${c.area}" isn't an area name in the records, so nothing was searched. Don't swap in a bigger or similarly named area. Look up its boundary streets on the web and pass them as outline (corners such as "79th St & Halsted St"), or pass its center as near with a radius. Tell the user which you used.` : null;
  const swap = async (label: string, places: string[] | undefined, id: string | undefined, least: number): Promise<PlaceSet | null> => {
    let set = getSet(id);
    if (!set || places?.length) {
      if (!places?.length) { problem ??= `The saved places for "${label}" have expired. Send the addresses again.`; return null; }
      const spots: Spot[] = [], missed: string[] = [];
      const wanted = [...new Set(places)], found = await locate(wanted);
      wanted.forEach((p, i) => { found[i] ? spots.push(found[i]!) : missed.push(p); });
      if (spots.length < least) { problem ??= `Couldn't place ${missed.length === 1 ? "this" : "these"} for "${label}": ${missed.slice(0, 10).join("; ")}. Send street addresses with the town, corners such as "79th St & Halsted St", or "latitude, longitude", all in Cook County.`; return null; }
      if (least === 3 && missed.length) { problem ??= `The outline for "${label}" is missing corners that couldn't be placed: ${missed.slice(0, 10).join("; ")}. Send those as "latitude, longitude".`; return null; }
      set = saveSet(spots, missed);
    }
    used.push({ label, set: set.id, checked: set.spots.length, ...(set.missed.length ? { not_found: set.missed } : {}) });
    return set;
  };
  const out: Criteria = { ...c };
  if (c.close_to) { out.close_to = []; for (const x of c.close_to) { const s = await swap(x.label, x.places, x.set, 1); if (s) out.close_to.push({ label: x.label, miles: x.miles, set: s.id }); } }
  if (c.outline) { const s = await swap(c.outline.label, c.outline.corners, c.outline.set, 3); if (s) out.outline = { label: c.outline.label, set: s.id }; else delete out.outline; }
  if (out.close_to && !out.close_to.length) delete out.close_to;
  return { criteria: out, problem, sets: used };
}

export const nearest = (set: string, h: Home) => {
  let best: Spot | null = null, d = Infinity;
  for (const s of getSet(set)?.spots ?? []) { const m = milesBetween(h, { label: "", ...s }); if (m < d) { d = m; best = s; } }
  return best && { spot: best, miles: d };
};

// Homes near any of several places, or inside an outline, worked out once and kept in a temporary table.
const tables = new Map<string, string>();
let made = 0;
function tableOf(set: string, miles: number | null): string {
  const key = `${set}|${miles}`, saved = tables.get(key);
  if (saved) return saved;
  if (tables.size >= 40) { const [old, name] = tables.entries().next().value!; try { db.exec(`DROP TABLE temp.${name}`); tables.delete(old); } catch { /* an export is still reading it */ } }
  const name = `spots_${++made}`, spots = getSet(set)?.spots ?? [];
  db.exec(`CREATE TEMP TABLE ${name} (home INTEGER PRIMARY KEY); BEGIN`);
  if (miles != null) {
    const add = db.prepare(`INSERT OR IGNORE INTO temp.${name} SELECT rowid FROM homes WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ? AND (latitude - ?) * (latitude - ?) + (longitude - ?) * (longitude - ?) * ? <= ?`), dLat = miles / 69;
    for (const s of spots) { const cos = Math.cos((s.latitude * Math.PI) / 180), dLon = dLat / cos; add.run(s.latitude - dLat, s.latitude + dLat, s.longitude - dLon, s.longitude + dLon, s.latitude, s.latitude, s.longitude, s.longitude, cos * cos, dLat * dLat); }
  } else if (spots.length) {
    const lat = spots.map((s) => s.latitude), lon = spots.map((s) => s.longitude), add = db.prepare(`INSERT INTO temp.${name} VALUES (?)`);
    for (const h of db.prepare("SELECT rowid AS home, latitude, longitude FROM homes WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?").iterate(Math.min(...lat), Math.max(...lat), Math.min(...lon), Math.max(...lon)) as Iterable<any>)
      if (inside(spots, h.latitude, h.longitude)) add.run(h.home);
  }
  db.exec("COMMIT");
  tables.set(key, name); return name;
}
export const far = (miles: number) => (miles < 0.5 ? `${num(Math.round((miles * 5280) / 10) * 10)} feet` : `${Math.round(miles * 10) / 10} mile${miles === 1 ? "" : "s"}`);

export function rules(c: Criteria): Rule[] {
  const out: Rule[] = [];
  const add = (key: string, label: string, sql: string, args: (string | number)[], show: Rule["show"], worked_out = false) => out.push({ key, label, sql, args, show, worked_out, box: SPATIAL.has(key) });
  const known = (v: any, text: (v: any) => string) => (v == null ? null : text(v));
  if (c.near) {
    const p = c.near, r = c.radius_miles ?? DEFAULT_MILES, dLat = r / 69, dLon = dLat / Math.cos((p.latitude * Math.PI) / 180);
    add("radius_miles", `Within ${r} mile${r === 1 ? "" : "s"} of ${p.label}`, `latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ? AND ${milesSql(p)} <= ?`,
      [p.latitude - dLat, p.latitude + dLat, p.longitude - dLon, p.longitude + dLon, r], (h) => `${milesBetween(h, p).toFixed(1)} miles, straight line`, true);
  }
  if (c.outline?.set) add("outline", `Inside ${c.outline.label}`, `homes.rowid IN (SELECT home FROM temp.${tableOf(c.outline.set, null)})`, [], () => "inside the outline ChatGPT drew", true);
  for (const x of c.close_to ?? []) if (x.set) {
    // say how many places were checked, so nobody reads this as every one in the county
    const n = getSet(x.set)?.spots.length ?? 0;
    add("close_to", n === 1 ? `Within ${far(x.miles)} of ${x.label}` : `Within ${far(x.miles)} of one of ${n} places checked: ${x.label}`, `homes.rowid IN (SELECT home FROM temp.${tableOf(x.set, x.miles)})`, [],
      (h) => { const a = nearest(x.set!, h); return a && `${far(a.miles)}, straight line, from ${/^[-\d., ()]+$/.test(a.spot.text) ? "the nearest" : a.spot.text}`; }, true);
  }
  if (c.area) { const a = areaName(c.area); add("area", `In ${a ?? c.area}`, a ? "coalesce(chicago_neighborhood = ?, 0) OR coalesce(city = ?, 0) OR coalesce(zip = ?, 0)" : "0", a ? [a, a, a] : [], (h) => h.chicago_neighborhood ?? h.city); }
  if (c.kind && c.kind !== "any") add("kind", KINDS[c.kind][0], KINDS[c.kind][1], [], (h) => h.home_type);
  // a two-flat with 6 bedrooms is two homes, so it is not an answer to "3+ bedrooms" unless the user asks for buildings
  if (!c.kind && (c.min_bedrooms != null || c.max_bedrooms != null)) add("kind", "A single home, not a whole building", "coalesce(units, 2) = 1", [], (h) => h.home_type);
  if (c.min_bedrooms != null) add("min_bedrooms", `${c.min_bedrooms}+ bedrooms`, "bedrooms_total >= ?", [c.min_bedrooms], (h) => known(h.bedrooms_total, String));
  if (c.max_bedrooms != null) add("max_bedrooms", `${c.max_bedrooms} bedrooms or fewer`, "bedrooms_total <= ?", [c.max_bedrooms], (h) => known(h.bedrooms_total, String));
  if (c.min_full_baths != null) add("min_full_baths", `${c.min_full_baths}+ full baths`, "full_baths_total >= ?", [c.min_full_baths], (h) => known(h.full_baths_total, String));
  if (c.min_value != null) add("min_value", `Estimated at ${usd(c.min_value)} or more`, "estimated_value >= ?", [c.min_value], (h) => known(h.estimated_value, (v) => "about " + usd(v)), true);
  if (c.max_value != null) add("max_value", `Estimated at ${usd(c.max_value)} or less`, "estimated_value <= ?", [c.max_value], (h) => known(h.estimated_value, (v) => "about " + usd(v)), true);
  if (c.garage) add("garage", "Has a garage", "garage_cars > 0", [], (h) => known(h.garage_cars, (v) => (v > 0 ? `${v}-car` : "none")));
  if (c.basement === "any") add("basement", "Has a basement", "(basement LIKE 'Full%' OR basement LIKE 'Partial%')", [], (h) => h.basement);
  if (c.basement === "unfinished") add("basement", "Unfinished basement", "basement LIKE '%unfinished'", [], (h) => h.basement);
  if (c.central_air) add("central_air", "Central air", "central_air = 1", [], (h) => known(h.central_air, (v) => (v ? "yes" : "no")));
  if (c.fireplace) add("fireplace", "Has a fireplace", "fireplaces > 0", [], (h) => known(h.fireplaces, String));
  if (c.second_building) add("second_building", "Second building on the lot", "extra_buildings > 0", [], (h) => known(h.extra_buildings, String));
  for (const [col, name, unit] of [["lot_sqft", "Lot", " sq ft"], ["living_sqft", "Living space", " sq ft"], ["year_built", "Built", ""]] as const) {
    const lo = c[`min_${col}`], hi = c[`max_${col}`], text = (x: number) => (unit ? num(x) + unit : String(x));
    if (lo != null) add(`min_${col}`, unit ? `${name} ${text(lo)} or more` : `Built in ${lo} or later`, `${col} >= ?`, [lo], (h) => known(h[col], text));
    if (hi != null) add(`max_${col}`, unit ? `${name} ${text(hi)} or less` : `Built in ${hi} or earlier`, `${col} <= ?`, [hi], (h) => known(h[col], text));
  }
  if (c.outside_flood_zone) add("outside_flood_zone", "Outside the FEMA flood zone", "in_flood_zone = 0", [], (h) => known(h.in_flood_zone, (v) => (v ? "inside" : "outside")));
  if (c.max_airport_noise_db != null) add("max_airport_noise_db", `Airport noise ${c.max_airport_noise_db} dB or less`, "airport_noise_db <= ?", [c.max_airport_noise_db], (h) => known(h.airport_noise_db, (v) => `${v} dB`));
  if (c.school) add("school", `School or district matching "${c.school}"`, "(elementary_school_or_district LIKE ? ESCAPE '\\' OR high_school_or_district LIKE ? ESCAPE '\\')", [like(c.school), like(c.school)],
    (h) => [h.elementary_school_or_district, h.high_school_or_district].filter(Boolean).join(" / ") || null);
  if (c.lowest_value_on_block) add("lowest_value_on_block", "Lowest estimated value on its block", "coalesce(block_value_rank = 1 AND block_homes >= 5, 0)", [],
    (h) => known(h.block_value_rank, (v) => `${v} of ${h.block_homes} on the block, lowest first`), true);
  return out;
}

const where = (rs: Rule[]) => (rs.length ? rs.map((r) => `(${r.sql})`).join(" AND ") : "1");
const argsOf = (rs: Rule[]) => rs.flatMap((r) => r.args);
const total = (db.prepare("SELECT count(*) c FROM homes").get() as any).c as number;
export const HOMES_TOTAL = total;

// Several counts in one pass over the file; the outer box lets the location index do the work.
function countMany(list: Rule[][], box: Rule[] = []): number[] {
  const row = db.prepare(`SELECT ${list.map((rs, i) => `coalesce(sum(${where(rs)}), 0) AS c${i}`).join(", ")} FROM homes WHERE ${where(box)}`).get(...list.flatMap(argsOf), ...argsOf(box)) as any;
  return list.map((_, i) => row[`c${i}`]);
}
const boxOf = (c: Criteria) => rules({ near: c.near, radius_miles: c.radius_miles, outline: c.outline, close_to: c.close_to });

export function count(c: Criteria) {
  const rs = rules(c), box = rs[0]?.box ? [rs[0]] : [];
  const counts = rs.length ? countMany(rs.map((_, i) => rs.slice(0, i + 1)), box) : [];
  return { funnel: [{ step: "All of Cook County", homes: total }, ...rs.map((r, i) => ({ step: r.label, homes: counts[i] }))], matches: counts.at(-1) ?? total };
}

export function search(c: Criteria, pick: number, opts: { exclude?: string[]; liked?: Home[]; ranked?: boolean } = {}) {
  const rs = rules(c), all = where(rs), args = argsOf(rs), exclude = opts.exclude ?? [];
  const { funnel, matches } = count(c);
  // SQL's third answer, neither yes nor no: a field the criteria need is blank for this home
  const box = rs[0]?.box ? [rs[0]] : [];
  const unknown = (db.prepare(`SELECT count(*) c FROM homes WHERE ${where(box)} AND (${all}) IS NULL`).get(...argsOf(box), ...args) as any).c as number;

  const skip = exclude.length ? `AND id NOT IN (${exclude.map(() => "?").join(",")})` : "";
  let homes: Home[];
  const nearFirst = c.near ? milesSql(c.near) : "substr(id, -7)";
  if (opts.ranked) {
    // closest in size, age, value and place to the homes the user liked
    const parts = (["living_sqft", "lot_sqft", "estimated_value"] as const).flatMap((k) => {
      const v = (opts.liked ?? []).map((h) => h[k]).filter((x) => x > 0);
      if (!v.length) return [];
      const mid = v.reduce((a, b) => a + b, 0) / v.length;
      return [`coalesce(min(1.0, abs(${k} - ${mid}) / ${mid}), 0.7)`];
    });
    const yrs = (opts.liked ?? []).map((h) => h.year_built).filter((x) => x > 0);
    if (yrs.length) parts.push(`coalesce(min(1.0, abs(year_built - ${yrs.reduce((a, b) => a + b, 0) / yrs.length}) / 50.0), 0.7)`);
    if (c.near) parts.push(`${milesSql(c.near)} / ${2 * (c.radius_miles ?? DEFAULT_MILES)}`);
    homes = db.prepare(`SELECT * FROM homes WHERE ${all} ${skip} ORDER BY ${parts.join(" + ") || nearFirst}, id LIMIT ?`).all(...args, ...exclude, pick * 25) as Home[];
    // a condo tower would otherwise fill the list, so take two homes per building before anything else
    const per = new Map<string, number>(), first: Home[] = [], rest: Home[] = [];
    for (const h of homes) { const k = `${h.latitude.toFixed(4)},${h.longitude.toFixed(4)}`, n = (per.get(k) ?? 0) + 1; per.set(k, n); (n <= 2 ? first : rest).push(h); }
    homes = [...first, ...rest].slice(0, pick);
  } else {
    // with a huge pool, an even slice of it is enough to pick from
    const thin = !c.near && matches > 10000 ? `rowid % ${Math.floor(matches / 5000)} = 0 AND` : "";
    // one home from each size band, nearest first, so the homes shown differ from each other
    homes = db.prepare(
      `SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY band ORDER BY ${nearFirst}, id) rn FROM
         (SELECT *, ntile(${Math.floor(pick)}) OVER (ORDER BY coalesce(lot_sqft, living_sqft), id) band FROM homes WHERE ${thin} (${all}) ${skip})) WHERE rn = 1 ORDER BY band`,
    ).all(...args, ...exclude) as Home[];
  }
  return { funnel, matches, unknown, homes };
}

export function getHomes(ids: string[]): Home[] {
  const q = db.prepare("SELECT * FROM homes WHERE id = ?");
  return [...new Set(ids)].map((id) => q.get(id) as Home | undefined).filter((h): h is Home => !!h);
}

// How a home measures up, criterion by criterion.
export function checks(c: Criteria, h: Home) {
  return rules(c).map((r) => {
    const row = db.prepare(`SELECT (${r.sql}) AS ok FROM homes WHERE id = ?`).get(...r.args, h.id) as any;
    const detail = r.show(h);
    return row.ok == null
      ? { criterion: r.label, meets: "unknown" as const, detail: "Not in county records", source: "Unknown" }
      : { criterion: r.label, meets: row.ok ? ("yes" as const) : ("no" as const), detail: detail ?? "", source: r.worked_out ? "Worked out" : "On record" };
  });
}

// "What if" counts: loosen one criterion at a time, or add one that would narrow things down.
export function whatIf(c: Criteria) {
  const loosen: { change: string; criteria: Criteria }[] = [];
  const without = (k: keyof Criteria) => { const x = { ...c }; delete x[k]; return x; };
  if (c.near) { const r = c.radius_miles ?? DEFAULT_MILES; loosen.push({ change: `Search ${r + 1} miles out instead of ${r}`, criteria: { ...c, radius_miles: r + 1 } }); }
  (c.close_to ?? []).forEach((x, i) => loosen.push({ change: `Accept up to ${far(x.miles * 2)} from ${x.label}`, criteria: { ...c, close_to: c.close_to!.map((y, j) => (i === j ? { ...y, miles: y.miles * 2 } : y)) } }));
  if (c.max_value != null) { const step = Math.max(50000, Math.round((c.max_value * 0.1) / 25000) * 25000); loosen.push({ change: `Go up ${usd(step)} to ${usd(c.max_value + step)}`, criteria: { ...c, max_value: c.max_value + step } }); }
  if (c.min_bedrooms != null && c.min_bedrooms > 1) loosen.push({ change: `Accept ${c.min_bedrooms - 1} bedrooms`, criteria: { ...c, min_bedrooms: c.min_bedrooms - 1 } });
  if (c.min_full_baths != null && c.min_full_baths > 1) loosen.push({ change: `Accept ${c.min_full_baths - 1} full bath${c.min_full_baths === 2 ? "" : "s"}`, criteria: { ...c, min_full_baths: c.min_full_baths - 1 } });
  for (const k of ["min_lot_sqft", "min_living_sqft"] as const) if (c[k]) { const v = Math.round((c[k]! * 0.8) / 50) * 50; loosen.push({ change: `Accept ${k === "min_lot_sqft" ? "lots" : "homes"} from ${num(v)} sq ft`, criteria: { ...c, [k]: v } }); }
  if (!c.kind && c.min_bedrooms != null) loosen.push({ change: "Include whole two-flats and small buildings", criteria: { ...c, kind: "any" } });
  if (c.basement === "unfinished") loosen.push({ change: "Accept a finished basement too", criteria: { ...c, basement: "any" } });
  for (const [k, text] of [["basement", "Drop the basement"], ["garage", "Drop the garage"], ["kind", "Include every type of home"], ["central_air", "Drop central air"], ["fireplace", "Drop the fireplace"], ["second_building", "Drop the second building"],
    ["school", "Drop the school"], ["min_year_built", "Drop the earliest year built"], ["max_year_built", "Drop the latest year built"], ["max_airport_noise_db", "Drop the airport noise limit"], ["outside_flood_zone", "Drop the flood zone rule"], ["lowest_value_on_block", "Drop lowest value on the block"]] as const)
    if (c[k] && c[k] !== "any") loosen.push({ change: text, criteria: without(k) });
  const narrow = ([
    ["garage", { garage: true }, "Must have a garage"], ["basement", { basement: "any" }, "Must have a basement"], ["central_air", { central_air: true }, "Must have central air"], ["fireplace", { fireplace: true }, "Must have a fireplace"],
    ["min_lot_sqft", { min_lot_sqft: 5000 }, "Lot of 5,000 sq ft or more"], ["min_full_baths", { min_full_baths: 2 }, "At least 2 full baths"], ["lowest_value_on_block", { lowest_value_on_block: true }, "Lowest estimated value on its block"],
  ] as [keyof Criteria, Criteria, string][]).filter(([k]) => c[k] == null).map(([, add, change]) => ({ change, criteria: { ...c, ...add } }));
  const widest = boxOf({ ...(c.near ? { near: c.near, radius_miles: (c.radius_miles ?? DEFAULT_MILES) + 1 } : {}), outline: c.outline, close_to: c.close_to?.map((x) => ({ ...x, miles: x.miles * 2 })) });
  const [now, ...rest] = countMany([rules(c), ...[...loosen, ...narrow].map((x) => rules(x.criteria))], widest);
  const rows = [...loosen, ...narrow].map((x, i) => ({ change: x.change, homes: rest[i], difference: rest[i] - now }));
  return {
    homes_now: now,
    loosen: rows.slice(0, loosen.length).sort((a, b) => b.homes - a.homes),
    narrow: rows.slice(loosen.length).filter((r) => r.homes < now).sort((a, b) => a.homes - b.homes),
  };
}

// Looks for one fact that cleanly separates the liked homes from the passed ones.
export function pattern(c: Criteria, liked: Home[], passed: Home[]) {
  if (!liked.length || !passed.length) return null;
  const facts = [["lot_sqft", "lot size", 100], ["living_sqft", "living space", 100], ["estimated_value", "estimated value", 10000], ["year_built", "year built", 5]] as const;
  let best: { gap: number; rule: Criteria; says: string } | null = null;
  for (const [col, name, step] of facts) {
    const L = liked.map((h) => h[col]), P = passed.map((h) => h[col]);
    if ([...L, ...P].some((x) => x == null)) continue;
    const up = Math.min(...L) - Math.max(...P), down = Math.min(...P) - Math.max(...L);
    const gap = Math.max(up, down) / (col === "year_built" ? 100 : Math.max(...L, ...P));
    if (gap < 0.1 || (best && gap <= best.gap)) continue;
    const isUp = up > 0;
    const edge = isUp ? Math.floor(Math.min(...L) / step) * step : Math.ceil(Math.max(...L) / step) * step;
    const shown = col === "year_built" ? String(edge) : col === "estimated_value" ? usd(edge) : `${num(edge)} sq ft`;
    const key = `${isUp ? "min" : "max"}_${col === "estimated_value" ? "value" : col}`;
    best = { gap, rule: { ...c, [key]: edge }, says: `The liked and passed homes split on ${name}: every liked home is ${shown} or ${isUp ? "more" : "less"}, and no passed home is.` };
  }
  if (!best) return null;
  return { says: best.says, suggested_criteria: best.rule, homes_left: countMany([rules(best.rule)], boxOf(best.rule))[0] };
}

/** Homes at a street address. "123 Main St #4B, Oak Park" and "123 Main St Unit 4B" both work. */
export function findAddress(query: string): Home[] {
  const [first, ...more] = trim(noUnit(query)).split(",").map((x) => x.trim()), town = more.at(-1);
  if (!/^\d+\s+\S/.test(first)) return [];
  const street = tidy(first).replace(/\bPkwy\b/, "Pky"), other = tidy(first);
  for (const s of new Set([other, street])) {
    // the address index only helps an exact prefix, so ask for a range
    const rows = db.prepare("SELECT * FROM homes WHERE address >= ? COLLATE NOCASE AND address < ? COLLATE NOCASE ORDER BY address COLLATE NOCASE LIMIT 60").all(s, s + "\u{10FFFF}") as Home[];
    // "12 Oak St 1" must not answer with "12 Oak St 10"
    const whole = rows.filter((h) => h.address.length === s.length || h.address[s.length] === " ");
    const inTown = town ? whole.filter((h) => norm(h.city ?? "") === norm(town)) : whole;
    if (whole.length) return (inTown.length ? inTown : whole).slice(0, 5);
  }
  return [];
}

// A place name or address in the county, turned into something to search by.
export async function findPlace(query: string) {
  const q = trim(query);
  if (/^\d+\s+\S/.test(q) && !/\s(and|at)\s|[&\/]/i.test(q)) {
    const homes = findAddress(query), [at] = homes.length ? [null] : await locate([query]);
    return { kind: "address" as const, homes, areas: at ? [{ label: query, latitude: at.latitude, longitude: at.longitude, kind: at.rough ? "Address, within about a block" : "Address, placed from the homes beside it" }] : [] };
  }
  const corner = /\s(and|at)\s|[&\/]/i.test(q) ? (await locate([query]))[0] : null;
  if (corner) return { kind: "area" as const, exact: true, homes: [], areas: [{ label: q, latitude: corner.latitude, longitude: corner.longitude, kind: "Street corner, within about a block" }] };
  const all = db.prepare("SELECT place AS label, latitude, longitude, homes, kind FROM places ORDER BY homes DESC").all() as any[];
  for (const n of [q, q.split(",")[0], q.replace(/[\s,]+chicago$/i, ""), query.trim()].map(norm)) {
    const hit = all.filter((p) => norm(p.label) === n);
    if (hit.length) return { kind: "area" as const, exact: true, homes: [], areas: hit };
  }
  const n = norm(q.split(",")[0]);
  // part of a name, never the reverse: "Garfield" may offer East Garfield Park, but "South Englewood" must not become Englewood
  return { kind: "area" as const, exact: false, homes: [], areas: n.length > 2 ? all.filter((p) => ` ${norm(p.label)} `.includes(` ${n} `)).slice(0, 5) : [] };
}

/** Every home that still fits, in one pass, for the export. */
export function* everyMatch(c: Criteria, limit: number): Generator<Home> {
  const rs = rules(c);
  yield* db.prepare(`SELECT * FROM homes WHERE ${where(rs)} ORDER BY ${c.near ? milesSql(c.near) : "city, chicago_neighborhood, address"} LIMIT ?`).iterate(...argsOf(rs), limit) as Iterable<Home>;
}
