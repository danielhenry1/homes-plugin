// Aerial photos from the USGS, which are public domain, so keeping a copy is allowed.
// The service can take 10 to 20 seconds per photo, so they are fetched as soon as a home is picked, before its card is shown.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Home } from "./homes.ts";

const dir = fileURLToPath(new URL("../data/build/aerial/", import.meta.url));
mkdirSync(dir, { recursive: true });
const pending = new Map<string, Promise<Buffer | null>>();
let running = 0;
const queue: (() => void)[] = [];

async function download(h: Home): Promise<Buffer | null> {
  if (running >= 6) await new Promise<void>((go) => queue.push(go));
  running++;
  try {
    const R = 6378137, lat = (h.latitude * Math.PI) / 180;
    const x = (R * h.longitude * Math.PI) / 180, y = R * Math.log(Math.tan(Math.PI / 4 + lat / 2));
    const half = Math.min(90, Math.max(32, Math.sqrt((h.lot_sqft ?? 4000) / 10.76) * 1.3)) / Math.cos(lat); // metres shown above and below the home
    const url = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?" +
      new URLSearchParams({ bbox: [x - half * 1.6, y - half, x + half * 1.6, y + half].map((v) => v.toFixed(1)).join(","), bboxSR: "3857", imageSR: "3857", size: "640,400", format: "jpg", f: "image" });
    const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return null;
    const image = Buffer.from(await res.arrayBuffer());
    writeFileSync(`${dir}${h.id}.part`, image);
    renameSync(`${dir}${h.id}.part`, `${dir}${h.id}.jpg`);
    return image;
  } catch {
    return null;
  } finally {
    running--;
    queue.shift()?.();
  }
}

export function aerial(h: Home): Promise<Buffer | null> {
  const file = `${dir}${h.id}.jpg`;
  if (existsSync(file)) return Promise.resolve(readFileSync(file));
  let job = pending.get(h.id);
  if (!job) pending.set(h.id, (job = download(h).finally(() => pending.delete(h.id))));
  return job;
}
