// Street View photos and maps from Google, on only when GOOGLE_MAPS_API_KEY is set in .env.
// They pass through this server so the key never reaches the browser. Google's terms don't allow keeping copies, so nothing
// is saved or fetched early. They also don't allow Street View next to another company's map, so the map switches to Google too.
import type { Home } from "./homes.ts";

const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
export const googleOn = !!key;
// Google gives 10,000 photos and 10,000 maps free each month, so 300 of each a day stays inside that and guards against a surprise bill.
const DAILY_LIMIT = Number(process.env.GOOGLE_DAILY_LIMIT ?? 300);
let day = "", used: Record<string, number> = {}, warned = false;

async function get(path: string, params: Record<string, string>): Promise<{ type: string; image: Buffer } | null> {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = {}; }
  if (!key || (used[path] ?? 0) >= DAILY_LIMIT) return null;
  used[path] = (used[path] ?? 0) + 1;
  try {
    const res = await fetch(`https://maps.googleapis.com/maps/api/${path}?${new URLSearchParams({ ...params, key })}`, { signal: AbortSignal.timeout(10000) });
    const type = res.headers.get("content-type") ?? "";
    if (res.ok && type.startsWith("image/")) return { type, image: Buffer.from(await res.arrayBuffer()) };
    if (res.status !== 404 && !warned) { warned = true; console.error(`Google said no (${res.status}):`, (await res.text()).slice(0, 300).replaceAll(key, "[key]")); }
  } catch { console.error("Google did not answer"); }
  return null;
}

export const street = (h: Home) => get("streetview", {
  size: "640x360", fov: "80", pitch: "5", source: "outdoor", return_error_code: "true",
  location: `${h.address}, ${h.city ?? "Cook County"}, IL ${h.zip ?? ""}`.trim(),
});

export function map(q: URLSearchParams) {
  const n = (k: string) => Number(q.get(k)), lat = n("lat"), lon = n("lon"), z = n("z"), w = n("w"), h = n("h");
  if (!(lat > 41 && lat < 43 && lon > -89 && lon < -87 && z >= 8 && z <= 17 && w >= 100 && w <= 640 && h >= 100 && h <= 400)) return Promise.resolve(null);
  return get("staticmap", { center: `${lat},${lon}`, zoom: String(Math.round(z)), size: `${Math.round(w)}x${Math.round(h)}`, scale: "2" });
}
