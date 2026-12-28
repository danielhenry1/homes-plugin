import { createServer } from "node:http";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { aerial } from "./src/aerial.ts";
import { googleOn, map as googleMap, street } from "./src/google.ts";
import { react, recall, type Memory } from "./src/memory.ts";
import { checks, count, findPlace, getHomes, HOMES_TOTAL, DEFAULT_MILES, milesBetween, pattern, search, whatIf, type Criteria, type Home } from "./src/homes.ts";

// Keep this address fixed. ChatGPT opens its own stored copy of the card, and pointing it at a new address can leave it with none.
const WIDGET = "ui://nespresso/homes.html";
const OLD_WIDGETS = [1, 2, 3].map((v) => `ui://nespresso/homes-v${v}.html`);
const widgetHtml = readFileSync(new URL("./public/homes-widget.html", import.meta.url), "utf8");

// logs/nespresso.log: what was asked for, how long it took and what failed. No search details, so nothing personal ends up here.
const logDir = new URL("./logs/", import.meta.url);
mkdirSync(logDir, { recursive: true });
const log = (text: string) => { const line = `${new Date().toISOString()} ${text}`; console.log(line); try { appendFileSync(new URL("nespresso.log", logDir), line + "\n"); } catch {} };

const COUNTY = "Cook County, Illinois (Chicago and its suburbs)";

// ChatGPT reads this alongside the tool descriptions. The first 512 characters matter most, so the order of steps comes first.
const INSTRUCTIONS = `Nespresso finds homes in ${COUNTY}, for sale or not. Steps: 1) search_homes purpose "sample". 2) Same turn: show_homes stage "sample", then STOP for likes and passes. 3) learn_from_reactions; offer another round or "a list of 20 homes", then wait. Repeat 1-3 as wanted. 4) For the list: search_homes purpose "list", web-search the top 4, then show_homes stage "results". The list is the goal: steer there once taste is clear.

Turning wishes into criteria: say in one line how you read a vague wish, e.g. "room for a kiln" = garage and unfinished basement. Keep what records can't answer (light, charm, layout) for step 4. Pass the full criteria every time, and every like and pass so far.

For sale first: the records don't say what is for sale. In step 4, make one web search for current listings that fit the criteria, look up promising addresses with find_place, and include those homes in show_homes. Then check the top 4 for listing status and past listings, which often describe the inside. Only report what a page says, with its link. Finding nothing is normal for a home that isn't for sale: report "unclear", never guess.

Wording: "estimated value" is a rough calculation, never a price. Blank records mean unknown, not no.

Outside ${COUNTY}: say it isn't covered and offer to search there. Don't filter or describe areas by who lives there (race, religion, family status and so on); use facts about the home and place. Don't help work out who lives in a home or whether it is empty.`;

const Criteria = z.object({
  near: z.object({ label: z.string().describe("Short name, e.g. Logan Square"), latitude: z.number().min(41).max(43), longitude: z.number().min(-89).max(-87) }).optional().describe("Point to search around. Use find_place for an address, neighborhood or suburb."),
  radius_miles: z.number().min(0.1).max(40).optional().describe("Straight-line miles from near. Default 2."),
  area: z.string().optional().describe("Only homes inside this Chicago neighborhood, suburb or ZIP code, by exact name. Use near instead for 'close to'."),
  kind: z.enum(["house", "detached_house", "condo", "multi_unit", "any"]).optional().describe("house includes townhouses. multi_unit is two-flats up to six units; its bedroom counts cover the whole building. If left out of a search with bedrooms, whole buildings are skipped; use any to include them."),
  min_bedrooms: z.number().int().min(0).optional(),
  max_bedrooms: z.number().int().min(0).optional(),
  min_full_baths: z.number().int().min(1).optional(),
  min_value: z.number().optional().describe("Lowest estimated value in dollars"),
  max_value: z.number().optional().describe("Highest estimated value in dollars. Use for budget."),
  min_lot_sqft: z.number().optional().describe("Use for yard size. A typical Chicago lot is about 3,100 sq ft."),
  max_lot_sqft: z.number().optional(),
  min_living_sqft: z.number().optional(),
  max_living_sqft: z.number().optional(),
  min_year_built: z.number().int().optional(),
  max_year_built: z.number().int().optional(),
  garage: z.boolean().optional().describe("true = must have a garage"),
  basement: z.enum(["any", "unfinished"]).optional().describe("Must have a basement; unfinished suits workshops and studios"),
  central_air: z.boolean().optional(),
  fireplace: z.boolean().optional(),
  second_building: z.boolean().optional().describe("true = a second building on the lot, such as a coach house"),
  outside_flood_zone: z.boolean().optional(),
  max_airport_noise_db: z.number().optional().describe("55 or less is fairly quiet"),
  school: z.string().optional().describe("Part of the assigned Chicago school's name, or the suburban district's name"),
  lowest_value_on_block: z.boolean().optional().describe("true = the lowest estimated value among 5+ houses on its block"),
});
const HomeId = z.string().regex(/^\d{14}$/).describe("14-digit id from an earlier result");
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const brief = (h: Home, near?: Criteria["near"]) => ({
  id: h.id as string,
  address: h.address as string,
  area: h.chicago_neighborhood ? `${h.chicago_neighborhood}, Chicago` : (h.city ?? "Cook County"),
  zip: h.zip,
  type: h.home_type,
  bedrooms: h.bedrooms_total, full_baths: h.full_baths_total, half_baths: h.half_baths_total,
  living_sqft: h.living_sqft, lot_sqft: h.lot_sqft, year_built: h.year_built,
  basement: h.basement, garage_cars: h.garage_cars, exterior: h.exterior,
  estimated_value: h.estimated_value, estimate_from: h.estimate_from,
  last_sale: h.last_sale_price ? { price: h.last_sale_price, date: h.last_sale_date } : null,
  whole_building_counts: (h.units ?? 2) > 1,
  ...(near ? { miles_away: Math.round(milesBetween(h, near) * 10) / 10 } : {}),
});

const reply = (data: Record<string, unknown>, next: string) => ({
  structuredContent: { ...data, next_step: next },
  content: [{ type: "text" as const, text: next }],
});
const problem = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
const httpUrl = (u?: string) => (u && /^https?:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i.test(u) ? u : undefined);

function createNespresso(origin: string) {
  const server = new McpServer({ name: "nespresso", title: "Nespresso", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  // ChatGPT keeps using the card address it saw when the plugin was last refreshed, so older addresses must keep working
  for (const uri of [WIDGET, ...OLD_WIDGETS]) registerAppResource(server, uri === WIDGET ? "homes" : `homes-v${uri.match(/\d+/)![0]}`, uri, {}, async () => ({
    contents: [{
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: widgetHtml.replace("__ORIGIN__", origin).replace("__PHOTOS__", googleOn ? "street" : "aerial"),
      _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: googleOn ? [origin] : [origin, "https://basemap.nationalmap.gov"] } } },
    }],
  }));

  const tool = (name: string, config: any, run: (args: any, memory: Memory) => any) =>
    registerAppTool(server, name, { annotations: READ_ONLY, ...config, _meta: config._meta ?? {} }, async (args: any, extra: any) => {
      const started = performance.now();
      try {
        const out = await run(args, recall(extra?._meta?.["openai/session"]));
        log(`tool ${name} ${Math.round(performance.now() - started)}ms${out.isError ? ` refused: ${out.content[0].text}` : ""}`);
        return out;
      } catch (error) {
        log(`tool ${name} FAILED ${(error as Error)?.stack ?? error}`);
        return problem("Something went wrong on the Nespresso server. Tell the user, and try once more with simpler criteria.");
      }
    });

  tool("find_place", {
    title: "Find a place",
    description: `Use this when the user names an address, neighborhood, suburb or ZIP code in ${COUNTY} and you need its location, or to match a street address you found online to a home id. Not for places outside the county.`,
    inputSchema: { query: z.string().min(2).max(120) },
  }, ({ query }) => {
    const found = findPlace(query);
    if (found.kind === "address") return found.homes.length
      ? reply({ homes: found.homes.map((h) => ({ ...brief(h), latitude: h.latitude, longitude: h.longitude })) }, "Use the coordinates as near in search_homes, or the id in show_homes. If several match, pick by city or ask.")
      : reply({ homes: [] }, "No exact match in the records. Check the spelling, or use the coordinates of that street if you know them and say they are approximate.");
    return found.areas!.length
      ? reply({ places: found.areas }, "Use the coordinates as near for 'close to', or the name as area for 'inside'.")
      : reply({ places: [] }, `Not a neighborhood, suburb or ZIP code in the records. If it is a landmark in ${COUNTY} and you know its coordinates, use those. If it is elsewhere, tell the user it isn't covered.`);
  });

  tool("search_homes", {
    title: "Search every home",
    description: `Use this when the user wants to find homes in ${COUNTY} by any mix of place, size, value, age or features. Checks all ${HOMES_TOTAL.toLocaleString("en-US")} homes, for sale or not, and returns how many are left after each criterion plus a few to show. Always call show_homes afterwards.`,
    inputSchema: {
      criteria: Criteria,
      purpose: z.enum(["sample", "list"]).describe("sample: 4 homes that differ, never ones already seen, to learn the user's taste. list: the full list, liked homes first, then the closest matches to them."),
      size: z.number().int().min(5).max(25).optional().describe("list only: how many homes. Default 20."),
      more: z.boolean().optional().describe("list only: true = the next homes after a list already shown"),
      liked_ids: z.array(HomeId).max(60).optional().describe("Every home the user has liked so far"),
      passed_ids: z.array(HomeId).max(100).optional().describe("Every home the user has passed on so far"),
      exclude_ids: z.array(HomeId).max(200).optional().describe("Any other homes already shown"),
    },
  }, ({ criteria, purpose, size = 20, more, liked_ids, passed_ids, exclude_ids = [] }, memory) => {
    react(memory, liked_ids, passed_ids);
    const liked = getHomes([...memory.liked]);
    let found, homes: Home[], next: string;
    if (purpose === "sample") {
      found = search(criteria, 4, { exclude: [...new Set([...memory.shown, ...exclude_ids])] });
      homes = found.homes;
      memory.list = [];
      next = homes.length
        ? `Now call show_homes with stage "sample", these ids and the same criteria. Tell the user how you read their wishes and that ${found.matches.toLocaleString("en-US")} homes fit.${found.matches > 5000 || found.matches < 15 ? " You may also call explain_limits to suggest a useful change." : ""}`
        : found.matches
          ? 'The user has seen every home that fits. Offer to make the list from these with purpose "list", or call explain_limits to open the search up.'
          : "Nothing matches. Call explain_limits with the same criteria and offer the user the change that opens up the most homes.";
    } else {
      // liked homes belong on the list even if a later rule would drop them, unless the search has moved somewhere else
      const near = criteria.near, reach = 2 * (criteria.radius_miles ?? DEFAULT_MILES);
      const same = (h: Home) => (!near || milesBetween(h, near) <= reach) && (!criteria.area || [h.chicago_neighborhood, h.city, h.zip].some((x) => x?.toLowerCase() === criteria.area.trim().toLowerCase()));
      const keep = more ? [] : liked.filter(same).slice(0, size);
      const exclude = new Set([...memory.passed, ...keep.map((h) => h.id), ...exclude_ids, ...(more ? [...memory.listed, ...memory.liked] : [])]);
      found = search(criteria, Math.max(1, size - keep.length), { exclude: [...exclude], liked, ranked: true });
      homes = [...keep, ...found.homes].slice(0, size);
      memory.list = homes.map((h) => h.id);
      memory.list.forEach((id) => memory.listed.add(id));
      next = homes.length
        ? 'Now search the web: once for current listings that fit, then for up to 4 of these homes by address, starting from the top (for sale now? past listings? the wishes records can\'t answer?). Then call show_homes with stage "results". Tell the user you are doing this, since it takes a moment.'
        : "There are no more homes that fit. Call explain_limits and offer the change that opens up the most homes.";
    }
    if (!googleOn && purpose === "sample") homes.forEach((h) => void aerial(h));
    return reply({
      homes_left_after_each_step: found.funnel, matches: found.matches,
      set_aside_as_unknown: found.unknown, unknown_note: found.unknown ? "These homes might fit, but a record needed to tell is blank." : undefined,
      homes: homes.map((h) => ({ ...brief(h, criteria.near), ...(memory.liked.has(h.id) ? { liked: true } : {}) })),
    }, next);
  });

  tool("explain_limits", {
    title: "What is limiting the search",
    description: "Use this when there are too few or too many homes, or the user asks what is holding the search back or what a bigger budget or area would open up. Counts homes after loosening or adding one criterion at a time.",
    inputSchema: { criteria: Criteria },
  }, ({ criteria }) => reply(whatIf(criteria), "Tell the user the one or two most useful changes in a sentence each, with the numbers. Don't change the criteria until they agree."));

  tool("show_homes", {
    title: "Show homes",
    description: 'Use this after search_homes to show homes to the user as cards. stage "sample" shows like / pass cards; stage "results" shows the list on a map, homes for sale first. Don\'t call it twice in one turn.',
    inputSchema: {
      stage: z.enum(["sample", "results"]),
      home_ids: z.array(HomeId).min(1).max(25).describe("sample: the ids from search_homes. results: the homes you researched or found for sale, best first. The rest of the current list is added for you."),
      only_these: z.boolean().optional().describe("results only: true = show just home_ids, not the rest of the list"),
      criteria: Criteria.describe("The same criteria used in search_homes, so each card can show how the home measures up"),
      reading: z.string().max(300).optional().describe("One short sentence on how you read the user's vague wishes"),
      findings: z.array(z.object({
        home_id: HomeId,
        wish: z.string().max(80).describe("The user's wish this is about, e.g. Good light"),
        verdict: z.enum(["yes", "no", "unclear"]),
        note: z.string().max(240).describe("What the source says, in your own words"),
        source_url: z.string().optional().describe("Page this came from. Without one the finding is shown as unknown."),
      })).max(60).optional().describe("results only: what your web research found"),
      listings: z.array(z.object({
        home_id: HomeId,
        status: z.enum(["for_sale", "pending", "recently_sold", "not_listed"]),
        price: z.number().optional(),
        source_url: z.string().optional().describe("The listing page. Required for for_sale and pending."),
      })).max(25).optional().describe("results only: listing status you confirmed on the web"),
    },
    _meta: { ui: { resourceUri: WIDGET }, "openai/outputTemplate": WIDGET, "openai/toolInvocation/invoking": "Laying out homes", "openai/toolInvocation/invoked": "Homes ready" },
  }, ({ stage, home_ids, only_these, criteria, reading, findings = [], listings = [] }, memory) => {
    const sample = stage === "sample";
    let homes = getHomes(sample || only_these ? home_ids : [...home_ids, ...memory.list]);
    if (!homes.length) return problem("None of those ids are in the records. Use ids from search_homes or find_place.");
    if (sample) {
      homes = homes.filter((h) => !memory.liked.has(h.id) && !memory.passed.has(h.id));
      if (!homes.length) return problem('The user has already reacted to all of these. Call search_homes again with purpose "sample" for new ones.');
      homes.forEach((h) => memory.shown.add(h.id));
      if (!googleOn) homes.forEach((h) => void aerial(h));
    }
    const rank: Record<string, number> = { for_sale: 0, pending: 1 };
    const cards = homes.map((h) => {
      const l = listings.find((x: any) => x.home_id === h.id), link = httpUrl(l?.source_url);
      // a claim that a home is on the market needs a page behind it
      const listing = l && (link || l.status === "not_listed") ? { status: l.status, price: l.price, source_url: link } : null;
      return {
        ...brief(h, criteria.near),
        latitude: h.latitude, longitude: h.longitude,
        listing, liked: memory.liked.has(h.id),
        checks: [
          ...checks(criteria, h),
          ...findings.filter((f: any) => f.home_id === h.id).map((f: any) => {
            const url = httpUrl(f.source_url), sure = f.verdict !== "unclear" && url;
            return { criterion: f.wish, meets: sure ? f.verdict : "unknown", detail: sure || f.verdict === "unclear" ? f.note : "No source to back this up", source: sure ? "Our read" : "Unknown", source_url: url };
          }),
        ],
      };
    });
    if (stage === "results") cards.sort((a, b) => (rank[a.listing?.status ?? ""] ?? 2) - (rank[b.listing?.status ?? ""] ?? 2));
    const { funnel, matches } = count(criteria);
    return reply(
      { stage, reading, matches, funnel, center: criteria.near ?? null, liked_so_far: memory.liked.size, homes: cards },
      stage === "sample"
        ? "The user can like or pass on each card. The cards may not have opened, so don\'t mention cards being above. List the homes in your reply as a short numbered list (address, one telling fact) and ask which they like, by tapping or by number. Then stop and wait. Their answer goes to learn_from_reactions, unless they ask for the list."
        : "Summarize in two or three sentences: the strongest home and why, and what stayed unknown. Say anything marked no. Offer to research more homes on this list, or to find more with search_homes purpose list and more true.",
    );
  });

  tool("learn_from_reactions", {
    title: "Learn from likes and passes",
    description: "Use this when the user has liked or passed on homes, by tapping cards or in words, and hasn't asked for the list yet. Finds what separates likes from passes, suggests a change to the criteria, and says when to offer the list. If the user asks for the list, skip this and call search_homes with purpose list.",
    inputSchema: { criteria: Criteria, liked_ids: z.array(HomeId).max(60), passed_ids: z.array(HomeId).max(100), reasons: z.string().max(500).optional().describe("Anything the user said about why") },
  }, ({ criteria, liked_ids, passed_ids, reasons }, memory) => {
    react(memory, liked_ids, passed_ids);
    memory.rounds++;
    // judge on every reaction in this conversation, not only the latest round
    const liked = getHomes([...memory.liked]), passed = getHomes([...memory.passed]);
    const suggestion = pattern(criteria, liked, passed);
    const facts = { liked: liked.map((h) => brief(h, criteria.near)), passed: passed.map((h) => brief(h, criteria.near)), reasons, suggestion };
    if (!liked.length) return reply(facts, "Nothing has been liked yet. Ask one question about what felt off, then search again with changed criteria and purpose sample.");
    const size = Math.min(20, suggestion?.homes_left ?? count(criteria).matches);
    const offer = `"If you feel calibrated, I can find you a list of ${size} homes."`;
    const ready = liked.length >= 2 || memory.rounds >= 2;
    return reply({ ...facts, ready_for_list: ready },
      `${suggestion ? `Tell the user what you noticed and ask whether to make it a must (${suggestion.homes_left.toLocaleString("en-US")} homes would be left). It is a guess from a few homes, so their stated reasons win. ` : reasons ? "Go by the user's reasons. " : "Say in one line what the liked homes have in common. "}` +
      `Then ${ready ? `recommend moving on: ${offer} Another round of cards is the alternative` : `offer both: another round of cards, or ${offer}`}. Mention that their likes go on the list. Stop and wait. Another round: search_homes purpose "sample". The list: search_homes purpose "list".`);
  });

  return server;
}

const port = Number(process.env.PORT ?? 8787);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS", "Access-Control-Allow-Headers": "content-type, mcp-session-id, mcp-protocol-version, last-event-id", "Access-Control-Expose-Headers": "Mcp-Session-Id" };

createServer(async (req, res) => {
  const host = /^[a-z0-9.:-]+$/i.test(req.headers.host ?? "") ? req.headers.host! : `localhost:${port}`;
  const origin = process.env.PUBLIC_URL ?? `${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}`;
  const path = new URL(req.url ?? "/", "http://x").pathname;
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  if (req.method === "GET" && path === "/") return void res.writeHead(200, { "content-type": "text/plain" }).end("Nespresso is running. The MCP endpoint is /mcp.");

  const photo = path.match(/^\/aerial\/(\d{14})\.jpg$/);
  if (req.method === "GET" && photo) {
    const [home] = getHomes([photo[1]]), image = home && (await aerial(home));
    return void (image ? res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=604800" }).end(image) : res.writeHead(404).end());
  }

  const view = path.match(/^\/street\/(\d{14})\.jpg$/);
  if (req.method === "GET" && (view || path === "/map.png")) {
    const [home] = view ? getHomes([view[1]]) : [];
    const got = view ? home && (await street(home)) : await googleMap(new URL(req.url!, "http://x").searchParams);
    if (!got) log(`no Google ${view ? "photo" : "map"} for ${view?.[1] ?? "the results"}`);
    return void (got ? res.writeHead(200, { "content-type": got.type, "cache-control": "no-store" }).end(got.image) : res.writeHead(404).end());
  }

  // the optional ending lets the same server be added to ChatGPT again as a new connection, e.g. /mcp/2
  if (/^\/mcp(\/[\w-]{1,20})?$/.test(path) && ["POST", "GET", "DELETE"].includes(req.method ?? "")) {
    const server = createNespresso(origin);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      let body: any;
      if (req.method === "POST") {
        const parts: Buffer[] = [];
        let size = 0;
        for await (const part of req) { if ((size += part.length) > 1_000_000) return void res.writeHead(413).end("Too large"); parts.push(part); }
        try { body = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return void res.writeHead(400).end("Not JSON"); }
        for (const m of [body].flat()) if (m?.method && m.method !== "tools/call") log(`${m.method}${m.params?.uri ? ` ${String(m.params.uri).slice(0, 80)}` : ""}${m.params?.clientInfo ? ` from ${String(m.params.clientInfo.name).slice(0, 40)}` : ""}`);
        let checked = false;
        for (const way of ["write", "end"] as const) {
          const send = (res[way] as any).bind(res);
          (res as any)[way] = (chunk: any, ...rest: any[]) => {
            if (chunk && typeof chunk !== "function" && !checked) {
              checked = true;
              const text = (typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")).slice(0, 400);
              if (res.statusCode >= 400 || /"error":\{"code"/.test(text)) log(`ANSWERED WITH ERROR ${res.statusCode} ${text}`);
            }
            return send(chunk, ...rest);
          };
        }
      }
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      log(`request FAILED ${(error as Error)?.stack ?? error}`);
      if (!res.headersSent) res.writeHead(500).end("Internal server error");
    }
    return;
  }
  res.writeHead(404).end("Not found");
}).listen(port, "127.0.0.1", () => console.log(`Nespresso MCP server on http://localhost:${port}/mcp, ${HOMES_TOTAL.toLocaleString("en-US")} homes, ${googleOn ? "Street View" : "aerial"} photos`));
