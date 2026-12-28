// Read-only questions about the homes file. Nothing here changes any state.
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const file = process.env.HOMES_DB ?? fileURLToPath(new URL("../data/build/homes.sqlite", import.meta.url));
const db = new DatabaseSync(file, { readOnly: true });
db.exec("PRAGMA mmap_size = 1000000000; PRAGMA cache_size = -200000;");

export type Point = { label: string; latitude: number; longitude: number };
export type Criteria = {
  near?: Point;
  radius_miles?: number;
  area?: string;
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
type Rule = { key: string; label: string; sql: string; args: (string | number)[]; worked_out?: boolean; show: (h: Home) => string | null };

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

export function rules(c: Criteria): Rule[] {
  const out: Rule[] = [];
  const add = (key: string, label: string, sql: string, args: (string | number)[], show: Rule["show"], worked_out = false) => out.push({ key, label, sql, args, show, worked_out });
  const known = (v: any, text: (v: any) => string) => (v == null ? null : text(v));
  if (c.near) {
    const p = c.near, r = c.radius_miles ?? DEFAULT_MILES, dLat = r / 69, dLon = dLat / Math.cos((p.latitude * Math.PI) / 180);
    add("radius_miles", `Within ${r} mile${r === 1 ? "" : "s"} of ${p.label}`, `latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ? AND ${milesSql(p)} <= ?`,
      [p.latitude - dLat, p.latitude + dLat, p.longitude - dLon, p.longitude + dLon, r], (h) => `${milesBetween(h, p).toFixed(1)} miles, straight line`, true);
  }
  if (c.area) add("area", `In ${c.area}`, "(chicago_neighborhood LIKE ? ESCAPE '\\' OR city LIKE ? ESCAPE '\\' OR zip = ?)", [c.area.trim(), c.area.trim(), c.area.trim()], (h) => h.chicago_neighborhood ?? h.city);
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
const boxOf = (c: Criteria) => rules({ near: c.near, radius_miles: c.radius_miles });

export function count(c: Criteria) {
  const rs = rules(c), box = rs[0]?.key === "radius_miles" ? [rs[0]] : [];
  const counts = rs.length ? countMany(rs.map((_, i) => rs.slice(0, i + 1)), box) : [];
  return { funnel: [{ step: "All of Cook County", homes: total }, ...rs.map((r, i) => ({ step: r.label, homes: counts[i] }))], matches: counts.at(-1) ?? total };
}

export function search(c: Criteria, pick: number, opts: { exclude?: string[]; liked?: Home[]; ranked?: boolean } = {}) {
  const rs = rules(c), all = where(rs), args = argsOf(rs), exclude = opts.exclude ?? [];
  const { funnel, matches } = count(c);
  // SQL's third answer, neither yes nor no: a field the criteria need is blank for this home
  const box = rs[0]?.key === "radius_miles" ? [rs[0]] : [];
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
    homes = db.prepare(`SELECT * FROM homes WHERE ${all} ${skip} ORDER BY ${parts.join(" + ") || nearFirst}, id LIMIT ?`).all(...args, ...exclude, pick) as Home[];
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
  const widest = c.near ? boxOf({ near: c.near, radius_miles: (c.radius_miles ?? DEFAULT_MILES) + 1 }) : [];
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

// A place name or address in the county, turned into a point.
export function findPlace(query: string) {
  const q = query.trim().replace(/,?\s*(chicago|il|illinois|usa)\b\.?/gi, "").replace(/\s+\d{5}(-\d{4})?$/, "").replace(/,+\s*$/, "").trim();
  if (/^\d+\s+\S/.test(q)) {
    const short: Record<string, string> = { street: "St", avenue: "Ave", boulevard: "Blvd", road: "Rd", drive: "Dr", court: "Ct", place: "Pl", lane: "Ln", terrace: "Ter", parkway: "Pkwy", north: "N", south: "S", east: "E", west: "W" };
    const street = q.split(",")[0].replace(/\b[a-z]+\b\.?/gi, (w) => short[w.toLowerCase().replace(".", "")] ?? w.replace(".", "")).trim();
    const town = q.split(",")[1]?.trim();
    // the address index only helps an exact prefix, so ask for a range
    const rows = db.prepare(`SELECT * FROM homes WHERE address >= ? COLLATE NOCASE AND address < ? COLLATE NOCASE ${town ? "AND city LIKE ?" : ""} LIMIT 5`).all(...[street, street + "\u{10FFFF}", ...(town ? [town] : [])]) as Home[];
    return { kind: "address" as const, homes: rows };
  }
  const name = q.split(",")[0].trim() || query.trim();
  const rows = db.prepare(
    `SELECT place AS label, latitude, longitude, homes, kind FROM places WHERE place LIKE ? ESCAPE '\\' ORDER BY (place = ? COLLATE NOCASE) DESC, homes DESC LIMIT 5`,
  ).all(like(name), name) as any[];
  return { kind: "area" as const, areas: rows };
}
