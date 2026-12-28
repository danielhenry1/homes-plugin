import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { aerial } from "./src/aerial.ts";
import { checks, count, findPlace, getHomes, HOMES_TOTAL, milesBetween, pattern, search, whatIf, type Criteria, type Home } from "./src/homes.ts";

const WIDGET = "ui://nespresso/homes-v1.html";
const widgetHtml = readFileSync(new URL("./public/homes-widget.html", import.meta.url), "utf8");
const COUNTY = "Cook County, Illinois (Chicago and its suburbs)";

// ChatGPT reads this alongside the tool descriptions. The first 512 characters matter most, so the order of steps comes first.
const INSTRUCTIONS = `Nespresso finds homes in ${COUNTY}, for sale or not. Steps: 1) search_homes with every wish turned into criteria. 2) Same turn: show_homes stage "sample", then STOP and wait for likes and passes. 3) learn_from_reactions, ask the user to confirm its suggestion, wait. 4) search_homes purpose "finalists". 5) Search the web for up to 4 finalists. 6) show_homes stage "results" with what you found.

Turning wishes into criteria: say in one line how you read a vague wish, e.g. "room for a kiln" = garage and unfinished basement. Keep what records can't answer (light, charm, layout) for step 5. Pass the full criteria every time; nothing is remembered between calls.

For sale first: the records don't say what is for sale. In step 5, make one web search for current listings that fit the criteria, look up promising addresses with find_place, and include those homes in show_homes. Then check the finalists for listing status and past listings, which often describe the inside. Only report what a page says, with its link. Finding nothing is normal for a home that isn't for sale: report "unclear", never guess.

Wording: "estimated value" is a rough calculation, never a price. Blank records mean unknown, not no.

Outside ${COUNTY}: say it isn't covered and offer to search there. Don't filter or describe areas by who lives there (race, religion, family status and so on); use facts about the home and place. Don't help work out who lives in a home or whether it is empty.`;

const Criteria = z.object({
  near: z.object({ label: z.string().describe("Short name, e.g. Logan Square"), latitude: z.number().min(41).max(43), longitude: z.number().min(-89).max(-87) }).optional().describe("Point to search around. Use find_place for an address, neighborhood or suburb."),
  radius_miles: z.number().min(0.1).max(40).optional().describe("Straight-line miles from near. Default 2."),
  area: z.string().optional().describe("Only homes inside this Chicago neighborhood, suburb or ZIP code, by exact name. Use near instead for 'close to'."),
  kind: z.enum(["house", "detached_house", "condo", "multi_unit", "any"]).optional().describe("house includes townhouses. multi_unit is two-flats up to six units; its bedroom counts cover the whole building."),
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

  registerAppResource(server, "homes", WIDGET, {}, async () => ({
    contents: [{
      uri: WIDGET,
      mimeType: RESOURCE_MIME_TYPE,
      text: widgetHtml.replace("__ORIGIN__", origin),
      _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [origin, "https://basemap.nationalmap.gov"] } } },
    }],
  }));

  const tool = (name: string, config: any, run: (args: any) => any) =>
    registerAppTool(server, name, { annotations: READ_ONLY, ...config, _meta: config._meta ?? {} }, async (args: any) => {
      const started = performance.now();
      try {
        const out = await run(args);
        console.log(`${new Date().toISOString()} ${name} ${Math.round(performance.now() - started)}ms${out.isError ? " refused" : ""}`);
        return out;
      } catch (error) {
        console.error(`${name} failed:`, error);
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
      purpose: z.enum(["sample", "finalists"]).describe("sample: a few homes that differ, to learn the user's taste. finalists: the best matches, to research."),
      liked_ids: z.array(HomeId).max(20).optional().describe("Homes the user liked. Finalists are ranked by similarity to them."),
      exclude_ids: z.array(HomeId).max(100).optional().describe("Homes already shown or passed on"),
    },
  }, ({ criteria, purpose, liked_ids, exclude_ids }) => {
    const sample = purpose === "sample";
    const { funnel, matches, unknown, homes } = search(criteria, sample ? 4 : 6, { exclude: exclude_ids, liked: sample ? undefined : getHomes(liked_ids ?? []) });
    homes.forEach((h) => void aerial(h));
    const next = !homes.length
      ? "Nothing matches. Call explain_limits with the same criteria and offer the user the change that opens up the most homes."
      : sample
        ? `Now call show_homes with stage "sample", these ids and the same criteria. Tell the user how you read their wishes and that ${matches.toLocaleString("en-US")} homes fit.${matches > 5000 || matches < 15 ? " You may also call explain_limits to suggest a useful change." : ""}`
        : `Now search the web: once for current listings that fit, then for up to 4 of these homes by address (for sale now? past listings? the wishes records can't answer?). Then call show_homes with stage "results". ${Math.max(0, matches - homes.length).toLocaleString("en-US")} more homes fit if the user wants to go wider.`;
    return reply({
      homes_left_after_each_step: funnel, matches,
      set_aside_as_unknown: unknown, unknown_note: unknown ? "These homes might fit, but a record needed to tell is blank." : undefined,
      homes: homes.map((h) => brief(h, criteria.near)),
    }, next);
  });

  tool("explain_limits", {
    title: "What is limiting the search",
    description: "Use this when there are too few or too many homes, or the user asks what is holding the search back or what a bigger budget or area would open up. Counts homes after loosening or adding one criterion at a time.",
    inputSchema: { criteria: Criteria },
  }, ({ criteria }) => reply(whatIf(criteria), "Tell the user the one or two most useful changes in a sentence each, with the numbers. Don't change the criteria until they agree."));

  tool("show_homes", {
    title: "Show homes",
    description: 'Use this after search_homes to show homes to the user as cards. stage "sample" shows like / pass cards; stage "results" shows the researched list on a map, homes for sale first. Don\'t call it twice in one turn.',
    inputSchema: {
      stage: z.enum(["sample", "results"]),
      home_ids: z.array(HomeId).min(1).max(12).describe("sample: 3 to 5. results: every home worth showing, best first."),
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
      })).max(12).optional().describe("results only: listing status you confirmed on the web"),
    },
    _meta: { ui: { resourceUri: WIDGET }, "openai/outputTemplate": WIDGET, "openai/toolInvocation/invoking": "Laying out homes", "openai/toolInvocation/invoked": "Homes ready" },
  }, ({ stage, home_ids, criteria, reading, findings = [], listings = [] }) => {
    const homes = getHomes(home_ids);
    if (!homes.length) return problem("None of those ids are in the records. Use ids from search_homes or find_place.");
    homes.forEach((h) => void aerial(h));
    const rank: Record<string, number> = { for_sale: 0, pending: 1 };
    const cards = homes.map((h) => {
      const l = listings.find((x: any) => x.home_id === h.id), link = httpUrl(l?.source_url);
      // a claim that a home is on the market needs a page behind it
      const listing = l && (link || l.status === "not_listed") ? { status: l.status, price: l.price, source_url: link } : null;
      return {
        ...brief(h, criteria.near),
        latitude: h.latitude, longitude: h.longitude,
        listing,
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
      { stage, reading, matches, funnel, center: criteria.near ?? null, homes: cards },
      stage === "sample"
        ? "The user can like or pass on each card. Also list the homes in your reply as a short numbered list (address, one telling fact), in case the cards don't load, and ask which feel right. Then stop and wait. Their answer goes to learn_from_reactions."
        : "Summarize in two or three sentences: the strongest home and why, and what stayed unknown. Say anything marked no. Offer to go wider with search_homes, passing the ids already shown as exclude_ids.",
    );
  });

  tool("learn_from_reactions", {
    title: "Learn from likes and passes",
    description: "Use this when the user has liked or passed on homes, by tapping cards or in words. Finds what separates the two groups and suggests a change to the criteria.",
    inputSchema: { criteria: Criteria, liked_ids: z.array(HomeId).max(20), passed_ids: z.array(HomeId).max(40), reasons: z.string().max(500).optional().describe("Anything the user said about why") },
  }, ({ criteria, liked_ids, passed_ids, reasons }) => {
    const liked = getHomes(liked_ids), passed = getHomes(passed_ids);
    const found = pattern(criteria, liked, passed);
    const facts = { liked: liked.map((h) => brief(h, criteria.near)), passed: passed.map((h) => brief(h, criteria.near)), reasons };
    if (!liked.length) return reply({ ...facts, suggestion: null }, "Nothing was liked. Ask one question about what felt off, then search again with different criteria and purpose sample, excluding these homes.");
    if (found) return reply({ ...facts, suggestion: found }, `Tell the user what you noticed and ask whether to make it a must (${found.homes_left.toLocaleString("en-US")} homes would be left). It is a guess from a few homes, so their stated reasons win. Then stop and wait. Once they answer, call search_homes with purpose "finalists" and liked_ids.`);
    return reply({ ...facts, suggestion: null }, `No single fact separates them. ${reasons ? "Go by the user's reasons." : "Ask one short question about what they liked, then stop and wait."} Then call search_homes with purpose "finalists" and liked_ids.`);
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

  if (path === "/mcp" && ["POST", "GET", "DELETE"].includes(req.method ?? "")) {
    const server = createNespresso(origin);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error("MCP request failed:", error);
      if (!res.headersSent) res.writeHead(500).end("Internal server error");
    }
    return;
  }
  res.writeHead(404).end("Not found");
}).listen(port, "127.0.0.1", () => console.log(`Nespresso MCP server on http://localhost:${port}/mcp, ${HOMES_TOTAL.toLocaleString("en-US")} homes`));
