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
  for (const word of ["search_homes", "show_homes", "STOP", "learn_from_reactions", "list of 20", "results"]) assert.ok(first.includes(word), word);
});

test("every tool is read-only, so ChatGPT need not ask before each step", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["explain_limits", "find_place", "learn_from_reactions", "search_homes", "show_homes"]);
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
  assert.equal(r.data.homes.find((h: any) => h.id === fin[0]).checks.at(-1).source, "Our read");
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
    assert.match(learned.data.next_step, /list of 20 homes/);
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

  const more = await call("search_homes", { criteria: kiln, purpose: "list", more: true }, chat);
  assert.ok(more.data.homes.length === 20 && !more.data.homes.some((h: any) => listed.includes(h.id) || passed.includes(h.id)));
  const other = await call("search_homes", { criteria: { area: "Evanston" }, purpose: "list" }, chat);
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
  assert.equal((await call("search_homes", { criteria: { area: "x' OR 1=1 --" }, purpose: "sample" })).data.matches, 0);
  assert.equal((await call("search_homes", { criteria: { ...kiln, min_bedrooms: 23 }, purpose: "list" })).data.homes.length, 0);
});

test("fast enough for a chat", async () => {
  const cases: [string, any][] = [["search_homes", { criteria: kiln, purpose: "sample" }], ["search_homes", { criteria: { kind: "house", max_value: 400000, garage: true }, purpose: "sample" }], ["explain_limits", { criteria: { kind: "house", max_value: 400000 } }]];
  for (const [name, args] of cases) { const { ms } = await call(name, args); console.log(`  ${name} ${args.criteria.near ? "near a point" : "whole county"}: ${Math.round(ms)} ms`); assert.ok(ms < 5000); }
});
