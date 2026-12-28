// Walks the whole journey against a running server, the way ChatGPT would. Run: npm test
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { spawn, type ChildProcess } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const port = 8799;
let proc: ChildProcess, client: Client;
const call = async (name: string, args: any, session?: string) => {
  if (name === "search_homes") args = { wishes: [], ...args };
  const t = performance.now(), r = (await client.callTool({ name, arguments: args, ...(session ? { _meta: { "openai/session": session } } : {}) })) as any;
  return { ...r, data: r.structuredContent, ms: performance.now() - t };
};
before(async () => {
  proc = spawn(process.execPath, ["--experimental-strip-types", "server.ts"], { env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ok) => proc.stdout!.on("data", (d) => String(d).includes("MCP server on") && ok()));
  client = new Client({ name: "journey-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
});
after(async () => { await client.close(); proc.kill(); });

const kiln = { near: { label: "Logan Square", latitude: 41.9231, longitude: -87.7093 }, radius_miles: 2, kind: "house", min_bedrooms: 3, garage: true, basement: "unfinished" };

test("the workflow is in the first 512 characters of the server instructions", () => {
  const first = client.getInstructions()!.slice(0, 512);
  for (const word of ["search_homes", "show_homes", "STOP", "learn_from_reactions", "20 likely matches", "results"]) assert.ok(first.includes(word), word);
});

test("every tool is read-only, so ChatGPT need not ask before each step", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["explain_limits", "export_maybes", "find_place", "learn_from_reactions", "search_homes", "show_homes"]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});

test("card addresses from earlier versions still open", async () => {
  const show = (await client.listTools()).tools.find((t) => t.name === "show_homes")!;
  assert.equal((show._meta as any).ui.resourceUri, "ui://nespresso/homes.html", "this address must not change");
  for (const v of ["", "-v1", "-v2", "-v3"]) assert.match(((await client.readResource({ uri: `ui://nespresso/homes${v}.html` })).contents[0] as any).text, /<!doctype html>/i);
});

test("ask, sample, react, refine, results", async () => {
  const s = await call("search_homes", { criteria: kiln, purpose: "sample" });
  const counts = s.data.homes_left_after_each_step.map((x: any) => x.homes);
  assert.equal(counts[0], 1438630);
  assert.ok(counts.every((c: number, i: number) => !i || c <= counts[i - 1]), "each step narrows");
  assert.equal(s.data.homes.length, 4);
  for (const h of s.data.homes) assert.ok(h.miles_away <= 2 && h.bedrooms >= 3 && h.garage_cars > 0 && h.basement.endsWith("unfinished"));

  const ids = s.data.homes.map((h: any) => h.id);
  const shown = await call("show_homes", { stage: "sample", home_ids: ids, criteria: kiln, reading: "Kiln: garage and unfinished basement" });
  assert.ok(shown.data.homes.every((h: any) => h.checks.every((c: any) => c.meets === "yes")));

  const sorted = [...s.data.homes].sort((a: any, b: any) => b.lot_sqft - a.lot_sqft).map((h: any) => h.id);
  const learned = await call("learn_from_reactions", { criteria: kiln, liked_ids: sorted.slice(0, 1), passed_ids: sorted.slice(1) });
  assert.ok(learned.data.suggestion.homes_left > 0);

  const f = await call("search_homes", { criteria: learned.data.suggestion.suggested_criteria, purpose: "list", size: 6, liked_ids: sorted.slice(0, 1), passed_ids: sorted.slice(1) });
  assert.equal(f.data.matches, learned.data.suggestion.homes_left);
  const fin = f.data.homes.map((h: any) => h.id);
  assert.equal(fin[0], sorted[0], "the liked home leads the list");
  assert.ok(!fin.some((id: string) => sorted.slice(1).includes(id)), "passed homes stay out");

  const r = await call("show_homes", {
    stage: "results", home_ids: fin, criteria: kiln,
    findings: [{ home_id: fin[0], wish: "Good light", verdict: "yes", note: "South-facing", source_url: "https://example.com/a" }, { home_id: fin[1], wish: "Good light", verdict: "yes", note: "Trust me" }],
    listings: [{ home_id: fin[2], status: "for_sale", price: 900000, source_url: "https://example.com/b" }, { home_id: fin[1], status: "for_sale" }],
  });
  assert.equal(r.data.homes[0].id, fin[2], "for sale comes first");
  const second = r.data.homes.find((h: any) => h.id === fin[1]);
  assert.equal(second.listing, null, "no link, no for-sale label");
  assert.equal(second.checks.at(-1).meets, "unknown", "no link, no finding");
  assert.equal(r.data.homes.find((h: any) => h.id === fin[0]).checks.at(-1).source, "Researched");
});

test("a home never comes back while refining, even if ChatGPT forgets to say so, and likes make the list", async () => {
  const chat = "chat-1", seen = new Set<string>(), liked: string[] = [], passed: string[] = [];
  for (let round = 0; round < 4; round++) {
    const s = await call("search_homes", { criteria: kiln, purpose: "sample" }, chat);
    const ids = s.data.homes.map((h: any) => h.id);
    assert.equal(ids.length, 4);
    for (const id of ids) { assert.ok(!seen.has(id), `round ${round + 1} repeated ${id}`); seen.add(id); }
    await call("show_homes", { stage: "sample", home_ids: ids, criteria: kiln }, chat);
    const learned = await call("learn_from_reactions", { criteria: kiln, liked_ids: ids.slice(0, 1), passed_ids: ids.slice(1) }, chat);
    assert.match(learned.data.next_step, /20 likely matches/);
    assert.equal(learned.data.ready_for_list, round > 0);
    assert.equal(learned.data.liked.length, round + 1, "likes add up over rounds");
    liked.push(ids[0]); passed.push(...ids.slice(1));
  }
  const again = await call("show_homes", { stage: "sample", home_ids: liked, criteria: kiln }, chat);
  assert.ok(again.isError, "liked homes can't be dealt again");

  const list = await call("search_homes", { criteria: { ...kiln, min_lot_sqft: 4000 }, purpose: "list" }, chat);
  const listed = list.data.homes.map((h: any) => h.id);
  assert.equal(new Set(listed).size, 20);
  for (const id of liked) assert.ok(listed.includes(id), "every like is on the list");
  for (const id of passed) assert.ok(!listed.includes(id), "no pass is on the list");
  const shown = await call("show_homes", { stage: "results", home_ids: listed.slice(0, 4), criteria: kiln }, chat);
  assert.equal(shown.data.homes.length, 20, "the rest of the list is added");
  assert.equal(shown.data.homes.filter((h: any) => h.liked).length, 4);

  const more = await call("search_homes", { criteria: { ...kiln, min_lot_sqft: 4000 }, purpose: "list", more: true }, chat);
  assert.ok(more.data.homes.length === 20 && !more.data.homes.some((h: any) => listed.includes(h.id) || passed.includes(h.id)));
  const elsewhere = () => call("search_homes", { criteria: { area: "Evanston" }, purpose: "list" }, chat);
  assert.ok((await elsewhere()).isError, "dropping every filter at once is questioned");
  const other = await elsewhere();
  assert.ok(other.data.homes.every((h: any) => h.area === "Evanston"), "likes don't follow the user to a different place");
  const stranger = await call("search_homes", { criteria: kiln, purpose: "sample" }, "chat-2");
  assert.ok(stranger.data.homes.some((h: any) => seen.has(h.id)), "conversations don't share memory");
});

test("lowest value on the block really is the lowest", async () => {
  const s = await call("search_homes", { criteria: { area: "Oak Park", lowest_value_on_block: true }, purpose: "sample" });
  assert.ok(s.data.matches > 50);
  const db = new DatabaseSync(new URL("../data/build/homes.sqlite", import.meta.url).pathname, { readOnly: true });
  for (const h of s.data.homes) {
    assert.equal(h.area, "Oak Park");
    const [, number, street] = h.address.match(/^(\d+) (.*)$/), from = Math.floor(number / 100) * 100;
    const row = db.prepare("SELECT min(estimated_value) AS low FROM homes WHERE city = 'Oak Park' AND home_type <> 'Condo' AND address LIKE '% ' || ? AND CAST(address AS INTEGER) BETWEEN ? AND ? AND address = CAST(address AS INTEGER) || ' ' || ?").get(street, from, from + 99, street) as any;
    assert.equal(h.estimated_value, row.low, h.address);
  }
});

test("blank records are set aside as unknown, not dropped silently", async () => {
  const s = await call("search_homes", { criteria: { area: "Loop", kind: "condo", min_bedrooms: 2 }, purpose: "sample" });
  assert.ok(s.data.set_aside_as_unknown > s.data.matches);
  const l = await call("search_homes", { criteria: { area: "Logan Square", kind: "any", min_bedrooms: 3 }, purpose: "sample" });
  assert.ok(l.data.set_aside_as_unknown < 10000, "homes elsewhere are not unknown, just elsewhere");
});

const corners = ["75th St & Racine Ave", "75th St & Halsted St", "83rd St & Halsted St", "83rd St & Racine Ave"];
test("a neighborhood that isn't on file is never swapped for a similar one, and an outline finds it", async () => {
  const f = await call("find_place", { query: "South Englewood" });
  assert.equal(f.data.places.length, 0);
  assert.match(f.data.next_step, /outline/);
  const no = await call("search_homes", { criteria: { area: "South Englewood" }, purpose: "sample" });
  assert.ok(no.isError && /outline/.test(no.content[0].text));
  const s = await call("search_homes", { criteria: { outline: { label: "South Englewood", corners } }, purpose: "sample" });
  assert.ok(s.data.matches > 500 && s.data.matches < 5000);
  const ids = s.data.homes.map((h: any) => h.id), set = s.data.places_checked[0].set;
  const shown = await call("show_homes", { stage: "sample", home_ids: ids, criteria: { outline: { label: "South Englewood", set } } });
  for (const h of shown.data.homes) assert.ok(h.latitude > 41.74 && h.latitude < 41.76 && h.longitude > -87.656 && h.longitude < -87.642, h.address);
  const again = await call("search_homes", { criteria: { outline: { label: "South Englewood", set } }, purpose: "sample" });
  assert.equal(again.data.matches, s.data.matches, "the set id stands in for the corners");
  assert.ok((await call("search_homes", { criteria: { outline: { label: "x", set: "pnope" } }, purpose: "sample" })).isError);
});

test("many places in one search: counts how many were checked and which couldn't be placed", async () => {
  // homes on file, so this test needs no outside service
  const spots = ["3150 W Schubert Ave, Chicago", "41.8527, -87.6320", "Dempster St & Chicago Ave, Evanston"];
  const s = await call("search_homes", { criteria: { close_to: [{ label: "test spots", miles: 0.19, places: [...spots, "Nowhere in particular"] }] }, purpose: "sample" });
  const one = s.data.places_checked[0];
  assert.equal(one.checked, 3); assert.deepEqual(one.not_found, ["Nowhere in particular"]);
  assert.match(s.data.homes_left_after_each_step[1].step, /one of 3 places checked/);
  let sum = 0;
  for (const place of spots) sum += (await call("search_homes", { criteria: { close_to: [{ label: "one", miles: 0.19, places: [place] }] }, purpose: "sample" })).data.matches;
  assert.equal(s.data.matches, sum, "the same homes as three separate searches");
  const db = new DatabaseSync(new URL("../data/build/homes.sqlite", import.meta.url).pathname, { readOnly: true });
  const near = db.prepare("SELECT count(*) c FROM homes WHERE 69 * sqrt((latitude - 41.8527) * (latitude - 41.8527) + (longitude + 87.6320) * (longitude + 87.6320) * ?) <= 0.19").get(Math.cos((41.8527 * Math.PI) / 180) ** 2) as any;
  assert.equal((await call("search_homes", { criteria: { close_to: [{ label: "one", miles: 0.19, places: ["41.8527, -87.6320"] }] }, purpose: "sample" })).data.matches, near.c);
});

test("sample cards come before the matches, unless the user asked to skip them", async () => {
  const early = await call("search_homes", { criteria: kiln, purpose: "list" }, "skipper");
  assert.equal(early.data.homes.length, 4); assert.match(early.data.next_step, /stage "sample"/);
  assert.equal((await call("search_homes", { criteria: kiln, purpose: "list", user_asked_for_matches: true }, "skipper-2")).data.homes.length, 20);
  assert.equal((await call("search_homes", { criteria: kiln, purpose: "list", liked_ids: [early.data.homes[0].id] }, "after-restart")).data.homes.length, 20);
});

test("cards only show homes confirmed on every wish the records can't check", async () => {
  const chat = "pool", wishes = ["Swimming pool", "For sale now"], c = { area: "Greater Grand Crossing", min_bedrooms: 3 }, url = "https://example.com/a";
  const s = await call("search_homes", { criteria: c, wishes, purpose: "sample" }, chat), ids = s.data.homes.map((h: any) => h.id);
  assert.equal(ids.length, 12, "a pool of candidates to research");
  assert.match(s.data.next_step, /Don't show cards yet/);
  const blocked = await call("show_homes", { stage: "sample", home_ids: ids, criteria: c, wishes }, chat);
  assert.ok(blocked.isError && /No cards were shown/.test(blocked.content[0].text), "no research, no cards");

  const pool = (home_id: string, verdict = "yes", source_url: string | undefined = url) => ({ home_id, wish: "swimming pool", verdict, note: "Listing mentions a pool", ...(source_url ? { source_url } : {}) });
  const sale = (home_id: string, status = "for_sale") => ({ home_id, status, price: 300000, source_url: url });
  const send = () => call("show_homes", { stage: "sample", home_ids: ids.slice(0, 5), criteria: c, wishes,
    findings: [pool(ids[0]), pool(ids[1], "yes", ""), pool(ids[2], "no"), pool(ids[3]), pool(ids[4])], listings: [sale(ids[0]), sale(ids[1]), sale(ids[2]), sale(ids[3], "recently_sold")] }, chat);
  const tries = [await send(), await send()];
  for (const [n, t] of tries.entries()) assert.ok(t.isError && t.content[0].text.includes(`1 home is confirmed`) && t.content[0].text.includes(`try ${n + 1} of 3`));
  const batch = (t: any) => t.content[0].text.match(/\d{14}/g);
  assert.equal(new Set([...ids, ...batch(tries[0]), ...batch(tries[1])]).size, 36, "each try brings 12 new homes");
  const show = await send();
  assert.deepEqual(show.data.homes.map((h: any) => h.id), [ids[0]], "no link, a no, a sold home and a missing listing all stay out");
  assert.equal(show.data.left_out, 4);
  assert.ok(show.data.homes[0].checks.every((x: any) => x.meets === "yes") && show.data.homes[0].checks.length === 5);
  assert.match(show.data.next_step, /request is rare/);

  const wrongPlace = (await call("find_place", { addresses: ["3150 W Schubert Ave, Chicago"], criteria: c }, chat)).data.found[0];
  assert.equal(wrongPlace.fits_criteria, false);
  assert.ok((await call("show_homes", { stage: "sample", home_ids: [wrongPlace.id], criteria: c, findings: [pool(wrongPlace.id)], listings: [sale(wrongPlace.id)] }, chat)).isError, "research can't override the records");

  // confirmed later, never shown: it comes back first, and ruled-out homes don't come back
  await call("show_homes", { stage: "sample", home_ids: [ids[4], ids[5]], criteria: c, findings: [pool(ids[5])], listings: [sale(ids[4])] }, chat);
  const next = await call("search_homes", { criteria: c, wishes, purpose: "sample", liked_ids: [ids[0]] }, chat), again = next.data.homes.map((h: any) => h.id);
  assert.equal(again[0], ids[4], "the lone confirmed home was held back and leads the next round");
  for (const id of [ids[0], ids[2], ids[3]]) assert.ok(!again.includes(id));

  const anyway = await call("show_homes", { stage: "sample", home_ids: again.slice(1, 5), criteria: c, user_accepts_unconfirmed: true }, chat);
  assert.equal(anyway.data.homes.length, 4);
  assert.ok(anyway.data.homes.every((h: any) => h.checks.some((x: any) => x.meets === "unknown")), "marked unknown, not passed off as meeting it");
  const list = await call("search_homes", { criteria: c, wishes, purpose: "list" }, chat);
  assert.deepEqual(list.data.homes.slice(0, 2).map((h: any) => h.id), [ids[0], ids[4]], "the liked home, then the confirmed one");
});

test("research goes on until 3 homes are confirmed, and earlier finds are kept", async () => {
  const chat = "three", wishes = ["Swimming pool"], c = { area: "Greater Grand Crossing", min_bedrooms: 3 };
  const ids = (await call("search_homes", { criteria: c, wishes, purpose: "sample" }, chat)).data.homes.map((h: any) => h.id);
  const found = (home_id: string, verdict = "yes") => ({ home_id, wish: "Swimming pool", verdict, note: "Pool", source_url: "https://example.com/p" });
  const show = (home_ids: string[], findings: any[]) => call("show_homes", { stage: "sample", home_ids, criteria: c, findings }, chat);
  assert.ok((await show(ids.slice(0, 2), [found(ids[0]), found(ids[1])])).isError, "two isn't enough");
  const enough = await show([ids[2]], [found(ids[2])]);
  assert.deepEqual(new Set(enough.data.homes.map((h: any) => h.id)), new Set(ids.slice(0, 3)), "the first two weren't sent again but are shown");
  for (let i = 3; i < 5; i++) assert.match((await show([ids[i]], [found(ids[i], "no")])).content[0].text, /Keep going now/);
  assert.match((await show([ids[5]], [found(ids[5], "no")])).content[0].text, /Stop searching/, "then it gives up and says so");
});

test("a bad photo isn't held against the home", async () => {
  const learn = async (reasons: string | undefined, chat: string) => {
    const ids = (await call("search_homes", { criteria: kiln, purpose: "list", user_asked_for_matches: true }, chat)).data.homes.sort((a: any, b: any) => b.lot_sqft - a.lot_sqft).map((h: any) => h.id);
    return call("learn_from_reactions", { criteria: kiln, liked_ids: ids.slice(0, 1), passed_ids: ids.slice(-1), reasons }, chat);
  };
  assert.ok((await learn("yard", "photo-1")).data.suggestion);
  const photo = await learn("bad photo", "photo-2");
  assert.ok(!photo.data.suggestion && /says nothing about the homes/.test(JSON.stringify(photo)));
  assert.ok((await learn("too small, bad photo", "photo-3")).data.suggestion, "another reason still counts");
  const again = await call("learn_from_reactions", { criteria: kiln, liked_ids: [], passed_ids: photo.data.passed.map((h: any) => h.id) }, "photo-2");
  assert.ok(!again.data.suggestion, "it stays out in later rounds too");
});

test("a criterion ChatGPT forgets is flagged, and dropped only on purpose", async () => {
  const chat = "forgetful", wishes = ["Swimming pool"], { garage, ...without } = kiln, find = (criteria: any, w = wishes) => call("search_homes", { criteria, wishes: w, purpose: "sample" }, chat);
  assert.ok(!(await find(kiln)).isError);
  const flagged = await find(without);
  assert.ok(flagged.isError && /garage: true/.test(flagged.content[0].text) && !/min_bedrooms/.test(flagged.content[0].text));
  assert.ok(!(await find({ ...kiln, min_bedrooms: 4 })).isError, "putting it back goes through, and changing a number isn't dropping it");
  assert.ok(/wish: Swimming pool/.test((await find(kiln, [])).content[0].text));
  assert.ok(!(await find(kiln, ["Pool in the yard"])).isError, "rewording a wish isn't dropping it");
  assert.ok(!(await find({ ...without, near: undefined, radius_miles: undefined, area: "Evanston", garage: true })).isError, "moving somewhere else isn't dropping the place");
  assert.ok((await find({ area: "Evanston" })).isError);
  const meant = await find({ area: "Evanston" });
  assert.ok(!meant.isError && meant.data.homes_left_after_each_step.length === 2, "the same call again confirms it");

  // the cards are held to the last search, whatever ChatGPT sends with them
  const c2 = "forgetful-2", s = await call("search_homes", { criteria: kiln, purpose: "sample" }, c2), shown = await call("show_homes", { stage: "sample", home_ids: s.data.homes.map((h: any) => h.id), criteria: {} }, c2);
  assert.equal(shown.data.homes[0].checks.length, 5);
  assert.ok((await call("export_maybes", { criteria: {} }, c2)).isError);
});

test("the shortlist export holds what the cards show, with listing and source links", async () => {
  const chat = "shortlist", wishes = ["Good light"], s = await call("search_homes", { criteria: kiln, wishes, purpose: "list", user_asked_for_matches: true }, chat), ids = s.data.homes.map((h: any) => h.id);
  const shown = await call("show_homes", { stage: "results", home_ids: ids, criteria: kiln, findings: [{ home_id: ids[1], wish: "Good light", verdict: "yes", note: 'Sunny, "bright" rooms', source_url: "https://example.com/light" }], listings: [{ home_id: ids[2], status: "for_sale", price: 650000, source_url: "https://example.com/listing" }] }, chat);
  const res = await fetch(`${shown.data.list_export_url}?liked=${ids[3]}`), rows = (await res.text()).replace(/^\uFEFF/, "").trim().split("\r\n");
  assert.match(res.headers.get("content-disposition")!, /^attachment; filename="camelot-shortlist\.csv"$/);
  assert.equal(rows.length, 21);
  for (const c of shown.data.homes[0].checks) assert.ok(rows[0].includes(c.criterion), c.criterion);
  assert.ok(rows[1].startsWith("1,,For sale,650000,https://example.com/listing,"), "same order as the screen, for sale first");
  const lit = rows.find((r) => r.endsWith(ids[1]))!;
  assert.ok(lit.includes('"Yes: Sunny, ""bright"" rooms",https://example.com/light') && lit.includes("6 of 6"));
  assert.ok(rows.find((r) => r.endsWith(ids[3]))!.includes(",Liked,"));
  assert.ok(rows.find((r) => r.endsWith(ids[4]))!.includes("Unknown: Not checked yet"));
});

test("listings match to homes in one call, and a for-sale tag sticks", async () => {
  const m = await call("find_place", { addresses: ["3150 West Schubert Ave, Chicago, IL 60647", "600 N Dearborn St #601, Chicago, IL 60654", "1 Made Up Way, Chicago"] });
  assert.deepEqual(m.data.found.map((h: any) => h.address), ["3150 W Schubert Ave", "600 N Dearborn St 601"]);
  assert.equal(m.data.not_on_file.length, 1);
  const id = m.data.found[0].id, show = (listings?: any) => call("show_homes", { stage: "results", home_ids: [id], criteria: {}, ...(listings ? { listings } : {}) }, "tags");
  await show([{ home_id: id, status: "for_sale", price: 500000, source_url: "https://example.com/x" }]);
  assert.equal((await show()).data.homes[0].listing.status, "for_sale");
});

test("export holds every maybe: likes first, passes left out", async () => {
  const chat = "export", s = await call("search_homes", { criteria: kiln, purpose: "sample" }, chat), [a, b] = s.data.homes.map((h: any) => h.id);
  const x = await call("export_maybes", { criteria: kiln, liked_ids: [a], passed_ids: [b] }, chat);
  const res = await fetch(x.data.download_url), rows = (await res.text()).trim().split("\r\n");
  assert.match(res.headers.get("content-disposition")!, /camelot-maybes\.csv/);
  assert.equal(rows.length - 1, x.data.matches - 1, "all matches but the one passed on");
  assert.ok(rows[1].startsWith("Liked,") && rows[1].endsWith(a)); assert.ok(!rows.some((r) => r.endsWith(b)));
  assert.equal((await fetch(x.data.download_url.replace(/.{6}\.csv$/, "000000.csv"))).status, 404);
  const c = s.data.homes[2].id, later = await (await fetch(`${x.data.download_url}?passed=${c}`)).text();
  assert.ok(!later.includes(c), "a pass made on the cards counts before it is sent to the chat");
  const big = await call("export_maybes", { criteria: { kind: "house" } });
  assert.match(big.data.next_step, /first 50,000/);
  const t = performance.now(); assert.equal((await (await fetch(big.data.download_url)).text()).trim().split("\r\n").length, 50001); console.log(`  50,000-home export: ${Math.round(performance.now() - t)} ms`);
});

test("a bedroom search means single homes unless the user asks for buildings", async () => {
  const c = { area: "Greater Grand Crossing", min_bedrooms: 3 };
  const s = await call("search_homes", { criteria: c, purpose: "sample" });
  assert.ok(s.data.homes.length === 4 && s.data.homes.every((h: any) => !h.whole_building_counts));
  const any = await call("search_homes", { criteria: { ...c, kind: "any" }, purpose: "sample" });
  assert.ok(any.data.matches > s.data.matches);
  console.log(`  Greater Grand Crossing, 3+ bedrooms: ${s.data.matches} single homes, ${any.data.matches} with buildings`);
});

test("explain_limits counts what a change would open up", async () => {
  const c = { ...kiln, max_value: 700000 };
  const w = await call("explain_limits", { criteria: c });
  const up = w.data.loosen.find((x: any) => x.change.startsWith("Go up"));
  const check = await call("search_homes", { criteria: { ...c, max_value: 775000 }, purpose: "sample" });
  assert.equal(up.change, "Go up $75,000 to $775,000");
  assert.equal(up.homes, check.data.matches);
});

test("places: address, neighborhood, suburb, ZIP, outside the county", async () => {
  assert.equal((await call("find_place", { query: "3150 West Schubert Avenue, Chicago, IL 60647" })).data.homes[0].address, "3150 W Schubert Ave");
  assert.equal((await call("find_place", { query: "Logan Square, Chicago" })).data.places[0].label, "Logan Square");
  assert.equal((await call("find_place", { query: "Evanston" })).data.places[0].label, "Evanston");
  assert.equal((await call("find_place", { query: "60647" })).data.places[0].label, "60647");
  assert.equal((await call("find_place", { query: "Brooklyn Heights" })).data.places.length, 0);
});

test("odd input is refused or handled, never crashes", async () => {
  assert.ok((await call("search_homes", { criteria: { near: { label: "NYC", latitude: 40.7, longitude: -74 } }, purpose: "sample" })).isError);
  assert.ok((await call("show_homes", { stage: "sample", home_ids: ["00000000000000"], criteria: {} })).isError);
  assert.ok((await call("search_homes", { criteria: { area: "x' OR 1=1 --" }, purpose: "sample" })).isError);
  assert.equal((await call("search_homes", { criteria: { ...kiln, min_bedrooms: 23 }, purpose: "list" })).data.homes.length, 0);
});

test("fast enough for a chat", async () => {
  const cases: [string, any][] = [["search_homes", { criteria: kiln, purpose: "sample" }], ["search_homes", { criteria: { kind: "house", max_value: 400000, garage: true }, purpose: "sample" }], ["explain_limits", { criteria: { kind: "house", max_value: 400000 } }]];
  for (const [name, args] of cases) { const { ms } = await call(name, args); console.log(`  ${name} ${args.criteria.near ? "near a point" : "whole county"}: ${Math.round(ms)} ms`); assert.ok(ms < 5000); }
});
