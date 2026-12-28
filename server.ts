import { createServer } from "node:http";
import { Readable } from "node:stream";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { aerial } from "./src/aerial.ts";
import { googleOn, map as googleMap, street } from "./src/google.ts";
import { confirmed, dropped, getExport, photoOnly, sameRequest, restore, note, standing, react, recall, saveExport, type Listing, type Memory } from "./src/memory.ts";
import { checks, count, everyMatch, findAddress, findPlace, getHomes, HOMES_TOTAL, DEFAULT_MILES, inArea, milesBetween, pattern, search, settle, whatIf, type Criteria, type Home } from "./src/homes.ts";

// Keep this address fixed, old name included. ChatGPT opens its own stored copy of the card, and pointing it at a new address can leave it with none.
const WIDGET = "ui://nespresso/homes.html";
const OLD_WIDGETS = [1, 2, 3].map((v) => `ui://nespresso/homes-v${v}.html`);
const widgetHtml = readFileSync(new URL("./public/homes-widget.html", import.meta.url), "utf8");

// logs/camelot.log: what was asked for, how long it took and what failed. No search details, so nothing personal ends up here.
const logDir = new URL("./logs/", import.meta.url);
mkdirSync(logDir, { recursive: true });
const log = (text: string) => { const line = `${new Date().toISOString()} ${text}`; console.log(line); try { appendFileSync(new URL("camelot.log", logDir), line + "\n"); } catch {} };

const COUNTY = "Cook County, Illinois (Chicago and its suburbs)";

// ChatGPT reads this alongside the tool descriptions. The first 512 characters matter most, so the order of steps comes first.
const INSTRUCTIONS = `Camelot finds homes in ${COUNTY}, for sale or not. Steps, in order: 1) search_homes purpose "sample": the records narrow the homes. 2) Web-research the candidates for every wish records can't check. 3) show_homes stage "sample" with only homes confirmed on ALL wishes, then STOP for likes and passes. 4) learn_from_reactions; offer another round or "20 likely matches". 5) If asked: search_homes purpose "list", show_homes stage "results".

Splitting a request: criteria is what the records can check. wishes is everything else the user asked for: a pool, being for sale, good light, a renovated kitchen. List every one, in a few words each. If criteria stand in for a vague wish, say so in one line ("room for a kiln" = garage and unfinished basement) and leave it out of wishes. Pass the full criteria and wishes every time, and every like and pass so far.

Research (step 2): do it in the same turn, before any card. Look for homes that have the wish as well as checking the candidates: search for listings, past listings and permits that mention it in that area, match the addresses with find_place (addresses plus criteria shows which fit the records), then check the candidates. Aim for 4 confirmed homes, and at least 3. Do about 5 web searches, then call show_homes with what you have, including every no and unclear. If fewer than 3 are confirmed it hands you more homes to check: do about 3 more searches and call it again. It stops asking after 3 tries. Don't pause to ask the user in between. Only report what a page says about that home, with its link. Never guess, and never count "probably". If nothing can be confirmed, say so and ask the user what to do. With no wishes, skip research and go straight to the cards.

Places: be exact. A neighborhood, suburb or ZIP code on file goes in area. For one not on file, such as South Englewood, never use a bigger or similarly named area: look up its boundary streets and pass outline. "Near a McDonald's" or any other kind of place: look up as many street addresses in the search area as you can, up to 150, and pass them all in close_to in one search, not one search each. Say how many you checked and that there may be others.

For sale: the records don't say what is for sale, so "for sale" is a wish and needs a current listing page. Even when it isn't a wish, report any listing you come across. In step 5, also check the top 6 matches for listing status and past listings, which often describe the inside.

All maybes: export_maybes gives a spreadsheet of every home that still fits, minus passes.

Wording: "estimated value" is a rough calculation, never a price. Blank records mean unknown, not no.

Outside ${COUNTY}: say it isn't covered and offer to search there. Don't filter or describe areas by who lives there (race, religion, family status and so on); use facts about the home and place. Don't help work out who lives in a home or whether it is empty.`;

// One or two cards teach little, so research goes on until 3 homes are confirmed or it has had this many tries.
const MIN_CARDS = 3, RESEARCH_ROUNDS = 3;

const Criteria = z.object({
  near: z.object({ label: z.string().describe("Short name, e.g. Logan Square"), latitude: z.number().min(41).max(43), longitude: z.number().min(-89).max(-87) }).optional().describe("Point to search around. Use find_place for an address, neighborhood or suburb."),
  radius_miles: z.number().min(0.1).max(40).optional().describe("Straight-line miles from near. Default 2."),
  area: z.string().optional().describe("Only homes inside this Chicago neighborhood, suburb or ZIP code, by exact name. Use near instead for 'close to'."),
  outline: z.object({
    label: z.string().max(80).describe("e.g. South Englewood"),
    corners: z.array(z.string().max(120)).min(3).max(60).optional().describe('In order around the edge. Street corners like "79th St & Halsted St" or "41.7506, -87.6443".'),
    set: z.string().max(20).optional().describe("The set id from an earlier result, instead of corners"),
  }).optional().describe("Only homes inside this outline. For a neighborhood that isn't on file, or an area on the map."),
  close_to: z.array(z.object({
    label: z.string().max(80).describe("What the places are, e.g. McDonald's"),
    miles: z.number().min(0.02).max(10).describe("Straight-line miles. 1,000 feet is 0.19."),
    places: z.array(z.string().max(160)).min(1).max(150).optional().describe('Every place to measure from: street addresses with the town, corners, or "latitude, longitude". Prefer addresses from a web page over coordinates from memory.'),
    set: z.string().max(20).optional().describe("The set id from an earlier result, instead of places"),
  })).max(4).optional().describe("Homes near at least one of many places, measured in one search. Each entry is a separate must."),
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
const Wishes = z.array(z.string().min(2).max(80)).max(8).describe('Everything the user asked for that criteria cannot express, a few words each, e.g. ["Swimming pool", "For sale now"]. Empty only if the records cover the whole request.');
const Findings = z.array(z.object({
  home_id: HomeId,
  wish: z.string().max(80).describe("The wish this is about, worded exactly as in wishes"),
  verdict: z.enum(["yes", "no", "unclear"]),
  note: z.string().max(240).describe("What the source says about this home, in your own words"),
  source_url: z.string().optional().describe("Page this came from. Without one it counts as unclear."),
})).max(100);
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

function createCamelot(origin: string) {
  const server = new McpServer({ name: "camelot", title: "Camelot", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  // ChatGPT keeps using the card address it saw when the plugin was last refreshed, so older addresses must keep working
  for (const uri of [WIDGET, ...OLD_WIDGETS]) registerAppResource(server, uri === WIDGET ? "homes" : `homes-v${uri.match(/\d+/)![0]}`, uri, {}, async () => ({
    contents: [{
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: widgetHtml.replace("__ORIGIN__", origin).replace("__PHOTOS__", googleOn ? "street" : "aerial"),
      _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: googleOn ? [origin] : [origin, "https://basemap.nationalmap.gov"] } } },
    }],
  }));

  const tool = (name: string, config: any, run: (args: any, memory: Memory, remembers: boolean) => any) =>
    registerAppTool(server, name, { annotations: READ_ONLY, ...config, _meta: config._meta ?? {} }, async (args: any, extra: any) => {
      const started = performance.now();
      try {
        const session = extra?._meta?.["openai/session"], memory = recall(session);
        let places: any[] = [];
        if (args.criteria) {
          const settled = await settle(args.criteria);
          if (settled.problem) { log(`tool ${name} needs a better location`); return problem(settled.problem); }
          args = { ...args, criteria: settled.criteria }; places = settled.sets;
        }
        const out = await run(args, memory, !!session);
        if (places.length && out.structuredContent) {
          out.structuredContent.places_checked = places;
          out.structuredContent.places_note = "Reuse these by passing set instead of places or corners. These are only the places you sent, so don't imply they are all there are.";
        }
        log(`tool ${name}${args.stage || args.purpose ? ` ${args.stage ?? args.purpose}` : ""}${args.wishes ? `, ${args.wishes.length} to research` : ""}${args.findings ? `, ${args.findings.length} findings` : ""} ${Math.round(performance.now() - started)}ms${out.isError ? ` refused: ${out.content[0].text}` : ""}`);
        return out;
      } catch (error) {
        log(`tool ${name} FAILED ${(error as Error)?.stack ?? error}`);
        return problem("Something went wrong on the Camelot server. Tell the user, and try once more with simpler criteria.");
      }
    });

  tool("find_place", {
    title: "Find a place",
    description: `Use this when the user names an address, neighborhood, suburb or ZIP code in ${COUNTY} and you need its location, or to match a street address you found online to a home id. Not for places outside the county.`,
    inputSchema: {
      query: z.string().min(2).max(120).optional().describe("One address, street corner, neighborhood, suburb or ZIP code"),
      addresses: z.array(z.string().max(160)).max(40).optional().describe("Many street addresses at once, such as listings you found, to match to home ids. Include unit numbers."),
      criteria: Criteria.optional().describe("With addresses: also says which of these homes fit the records' side of the request"),
    },
  }, async ({ query, addresses, criteria }) => {
    if (addresses?.length) {
      const matched = addresses.map((a: string) => ({ asked: a, homes: findAddress(a).map((h) => {
        if (!criteria) return brief(h);
        const off = checks(criteria, h).filter((c) => c.meets !== "yes");
        return { ...brief(h, criteria.near), fits_criteria: !off.length, ...(off.length ? { misses: off.map((c) => `${c.criterion}: ${c.meets === "unknown" ? "not in the records" : c.detail || "no"}`) } : {}) };
      }) }));
      return reply({ found: matched.filter((m: any) => m.homes.length === 1).map((m: any) => ({ asked: m.asked, ...m.homes[0] })), several: matched.filter((m: any) => m.homes.length > 1), not_on_file: matched.filter((m: any) => !m.homes.length).map((m: any) => m.asked) },
        "Use these ids in show_homes, with a listing entry for each one that is for sale and a finding for each wish the page confirms. For the sample cards, use only homes that fit the criteria. For several, pick by unit or town. Not on file usually means a new building or a different spelling: mention those by address only.");
    }
    if (!query) return problem("Pass query for one place, or addresses for several.");
    const found = await findPlace(query);
    if (found.homes.length) return reply({ homes: found.homes.map((h) => ({ ...brief(h), latitude: h.latitude, longitude: h.longitude })) }, "Use the coordinates as near in search_homes, or the id in show_homes. If several match, pick by city or ask.");
    if (found.kind === "address") return found.areas.length
      ? reply({ homes: [], places: found.areas }, "Not a home on file, but this is where the address is. Use the coordinates as near.")
      : reply({ homes: [], places: [] }, "No match for that address. Check the spelling and town, or use its coordinates if you know them and say they are approximate.");
    if (found.exact) return reply({ places: found.areas }, "Use the coordinates as near for 'close to', or the name as area for 'inside'.");
    return reply({ places: [], similar_names: found.areas }, `"${query}" isn't a place name on file. Don't use a similar name unless the user agrees it's what they meant. If it is a neighborhood in ${COUNTY}, look up its boundary streets and pass them to search_homes as outline. If it is a landmark, pass its address in close_to. If it is elsewhere, tell the user it isn't covered.`);
  });

  tool("search_homes", {
    title: "Search every home",
    description: `Use this when the user wants to find homes in ${COUNTY} by any mix of place, size, value, age or features. Checks all ${HOMES_TOTAL.toLocaleString("en-US")} homes, for sale or not, and returns how many are left after each criterion plus a few to show. With no wishes, call show_homes next. With wishes, research first.`,
    inputSchema: {
      criteria: Criteria,
      wishes: Wishes,
      purpose: z.enum(["sample", "list"]).describe("sample: homes that differ, never ones already seen, to learn the user's taste: 4 for the cards, or 12 to research first if there are wishes. list: the likely matches, liked homes first, then the closest to them. Only after the user has reacted to sample cards or asked for the matches."),
      size: z.number().int().min(5).max(25).optional().describe("list only: how many homes. Default 20."),
      user_asked_for_matches: z.boolean().optional().describe("list only: true if the user has asked to see the matches or to skip the sample cards"),
      more: z.boolean().optional().describe("list only: true = the next homes after a list already shown"),
      liked_ids: z.array(HomeId).max(60).optional().describe("Every home the user has liked so far"),
      passed_ids: z.array(HomeId).max(100).optional().describe("Every home the user has passed on so far"),
      exclude_ids: z.array(HomeId).max(200).optional().describe("Any other homes already shown"),
    },
  }, ({ criteria, wishes, purpose, size = 20, more, user_asked_for_matches, liked_ids, passed_ids, exclude_ids = [] }, memory, remembers) => {
    react(memory, liked_ids, passed_ids);
    const gone = dropped(memory, criteria, wishes);
    if (gone.length) return problem(`Nothing was searched yet, because this leaves out something from the last search: ${gone.join("; ")}. If the user didn't ask to drop it, send this again with it included. If they did, or this is a new search, send exactly the same call again and it will go through.`);
    if (!sameRequest(memory, criteria, wishes)) { memory.short = 0; memory.offered.clear(); }
    memory.criteria = criteria; memory.wishes = wishes;
    // ChatGPT sometimes jumps to the list, so deal sample cards first unless the user has seen some or asked to skip them
    const early = purpose === "list" && remembers && !user_asked_for_matches && !memory.shown.size && !memory.liked.size && !memory.passed.size;
    if (early) purpose = "sample";
    const liked = getHomes([...memory.liked]);
    let found, homes: Home[], next: string;
    if (purpose === "sample") {
      const seen = new Set([...memory.shown, ...exclude_ids]);
      // homes already researched: the confirmed ones are ready for cards, the others aren't worth checking twice
      const looked = [...new Set([...memory.findings.keys(), ...memory.listings.keys()])].filter((id) => !seen.has(id));
      const ready = wishes.length ? getHomes(looked.filter((id) => confirmed(memory, id))).filter((h) => checks(criteria, h).every((c) => c.meets === "yes")).slice(0, 4) : [];
      const settledNo = wishes.length ? looked.filter((id) => wishes.every((w: string) => standing(memory, id, w).note !== "Not checked yet") || wishes.some((w: string) => standing(memory, id, w).verdict === "no")) : [];
      found = search(criteria, wishes.length ? 12 : 4, { exclude: [...new Set([...seen, ...settledNo, ...ready.map((h) => h.id)])] });
      homes = [...ready, ...found.homes];
      if (wishes.length) homes.forEach((h) => memory.offered.add(h.id));
      memory.list = [];
      const opener = early ? "The user hasn't seen any cards yet, so these are for the sample cards, not the likely matches. " : "", many = found.matches.toLocaleString("en-US");
      next = homes.length
        ? wishes.length
          ? `${opener}Don't show cards yet. ${many} homes fit the records, which can't check: ${wishes.join("; ")}. ${ready.length ? `The first ${ready.length} here are already confirmed. ` : ""}Tell the user you are researching this, then do it now, in this turn: search the web for homes in this area that have it, match those addresses with find_place (addresses and criteria), and check these candidates too. Aim for at least 3 confirmed. Then call show_homes stage "sample" with every home you checked, a finding with a link for each wish${wishes.some((w: string) => /sale|market|listed/i.test(w)) ? ", and a listing entry for each home for sale" : ""}. Homes that aren't confirmed are left out.`
          : `${opener}Now call show_homes with stage "sample", these ids and the same criteria. Tell the user how you read their wishes and that ${many} homes fit.${found.matches > 5000 || found.matches < 15 ? " You may also call explain_limits to suggest a useful change." : ""}`
        : found.matches
          ? 'The user has seen every home that fits. Offer to make the likely matches from these with purpose "list", or call explain_limits to open the search up.'
          : "Nothing matches. Call explain_limits with the same criteria and offer the user the change that opens up the most homes.";
    } else {
      // liked homes belong on the list even if a later rule would drop them, unless the search has moved somewhere else
      const near = criteria.near, reach = 2 * (criteria.radius_miles ?? DEFAULT_MILES);
      const same = (h: Home) => (!near || milesBetween(h, near) <= reach) && (!criteria.area || inArea(h, criteria.area)) && checks({ outline: criteria.outline, close_to: criteria.close_to }, h).every((x) => x.meets === "yes");
      const proven = memory.wishes.length ? getHomes([...memory.findings.keys(), ...memory.listings.keys()]).filter((h) => !memory.liked.has(h.id) && !memory.passed.has(h.id) && confirmed(memory, h.id) && checks(criteria, h).every((c) => c.meets === "yes")) : [];
      const keep = more ? [] : [...liked.filter(same), ...proven].slice(0, size);
      const exclude = new Set([...memory.passed, ...keep.map((h) => h.id), ...exclude_ids, ...(more ? [...memory.listed, ...memory.liked] : [])]);
      found = search(criteria, Math.max(1, size - keep.length), { exclude: [...exclude], liked, ranked: true });
      homes = [...keep, ...found.homes].slice(0, size);
      memory.list = homes.map((h) => h.id);
      memory.list.forEach((id) => memory.listed.add(id));
      next = homes.length
        ? 'Now search the web: for current listings that fit (match their addresses with find_place addresses), then for up to 6 of these homes by address, starting from the top (for sale now? past listings? each of the wishes?). Then call show_homes with stage "results". Tell the user you are doing this, since it takes a moment.'
        : "There are no more homes that fit. Call explain_limits and offer the change that opens up the most homes.";
    }
    if (!googleOn && purpose === "sample") homes.forEach((h) => void aerial(h));
    return reply({
      homes_left_after_each_step: found.funnel, matches: found.matches,
      set_aside_as_unknown: found.unknown, unknown_note: found.unknown ? "These homes might fit, but a record needed to tell is blank." : undefined,
      wishes_to_research: wishes,
      homes: homes.map((h) => ({ ...brief(h, criteria.near), ...(wishes.length ? { confirmed: confirmed(memory, h.id) } : {}), ...(memory.liked.has(h.id) ? { liked: true } : {}), ...(memory.listings.has(h.id) ? { listing: memory.listings.get(h.id) } : {}) })),
    }, next);
  });

  tool("explain_limits", {
    title: "What is limiting the search",
    description: "Use this when there are too few or too many homes, or the user asks what is holding the search back or what a bigger budget or area would open up. Counts homes after loosening or adding one criterion at a time.",
    inputSchema: { criteria: Criteria },
  }, ({ criteria }) => reply(whatIf(criteria), "Tell the user the one or two most useful changes in a sentence each, with the numbers. Don't change the criteria until they agree."));

  tool("show_homes", {
    title: "Show homes",
    description: 'Use this after search_homes to show homes to the user as cards. stage "sample" shows like / pass cards, only for homes confirmed on every wish, so research first; stage "results" shows the likely matches on a map, homes for sale first and tagged. Don\'t call it twice in one turn.',
    inputSchema: {
      stage: z.enum(["sample", "results"]),
      home_ids: z.array(HomeId).min(1).max(25).describe("sample: the ids from search_homes. results: the homes you researched or found for sale, best first. The rest of the current list is added for you."),
      wishes: Wishes.optional().describe("The same wishes used in search_homes"),
      user_accepts_unconfirmed: z.boolean().optional().describe("sample only: true if the user was told a wish can't be confirmed and asked to see homes anyway. They are marked unknown."),
      only_these: z.boolean().optional().describe("results only: true = show just home_ids, not the rest of the list"),
      criteria: Criteria.describe("The same criteria used in search_homes, so each card can show how the home measures up"),
      reading: z.string().max(300).optional().describe("Always send this. It is shown at the top of the cards, which appear above your reply, so it is the first thing the user reads. One or two short, plain sentences. sample: how you read the request, including what stands in for a vague wish. results: the strongest home and why."),
      findings: Findings.optional().describe("What your web research found, one entry per home and wish. Needed for sample cards whenever there are wishes."),
      listings: z.array(z.object({
        home_id: HomeId,
        status: z.enum(["for_sale", "pending", "recently_sold", "not_listed"]),
        price: z.number().optional(),
        source_url: z.string().optional().describe("The listing page. Required for for_sale and pending."),
      })).max(25).optional().describe("Listing status you confirmed on the web"),
    },
    _meta: { ui: { resourceUri: WIDGET }, "openai/outputTemplate": WIDGET, "openai/toolInvocation/invoking": "Laying out homes", "openai/toolInvocation/invoked": "Homes ready" },
  }, ({ stage, home_ids, wishes, user_accepts_unconfirmed, only_these, criteria, reading, findings = [], listings = [] }, memory, remembers) => {
    // the last search decides what every card has to meet
    criteria = restore(memory, criteria);
    if (wishes && !(memory.criteria && memory.wishes.length)) memory.wishes = wishes;
    const sample = stage === "sample";
    let left_out = 0;
    // a claim that a home is on the market needs a page behind it; once given, it holds for the rest of the conversation
    for (const l of listings) { const link = httpUrl(l.source_url); if (link || l.status === "not_listed") memory.listings.set(l.home_id, { status: l.status, price: l.price, source_url: link }); }
    for (const f of findings) note(memory, f.home_id, { wish: f.wish, verdict: f.verdict, note: f.note, source_url: httpUrl(f.source_url) });
    const strict = sample && memory.wishes.length > 0 && !user_accepts_unconfirmed;
    // homes confirmed in an earlier try wait here until there are enough for a round of cards
    if (strict) home_ids = [...new Set([...home_ids, ...[...memory.findings.keys(), ...memory.listings.keys()].filter((id) => !memory.shown.has(id) && confirmed(memory, id))])];
    let homes = getHomes(sample || only_these ? home_ids : [...home_ids, ...memory.list]);
    if (!homes.length) return problem("None of those ids are in the records. Use ids from search_homes or find_place.");
    if (sample) {
      homes = homes.filter((h) => !memory.liked.has(h.id) && !memory.passed.has(h.id));
      if (!homes.length) return problem('The user has already reacted to all of these. Call search_homes again with purpose "sample" for new ones.');
      // every card has to meet every criterion, on record and researched, unless the user agreed to see unconfirmed ones
      const asked = homes.length;
      if (!user_accepts_unconfirmed) {
        homes = homes.filter((h) => confirmed(memory, h.id) && checks(criteria, h).every((c) => c.meets === "yes"));
        if (strict && remembers && homes.length < MIN_CARDS && memory.short < RESEARCH_ROUNDS - 1 && (homes.length || findings.length || listings.length)) {
          const ruledOut = [...memory.findings.keys(), ...memory.listings.keys()];
          const batch = search(criteria, 12, { exclude: [...new Set([...memory.shown, ...memory.offered, ...ruledOut, ...home_ids])] }).homes;
          if (batch.length) {
            memory.short++;
            batch.forEach((h) => memory.offered.add(h.id));
            return problem(`No cards were shown yet: ${homes.length} home${homes.length === 1 ? " is" : "s are"} confirmed on everything, and a useful round needs at least ${MIN_CARDS}. This is try ${memory.short} of ${RESEARCH_ROUNDS}. Keep going now, in this turn, without asking the user. Do about 3 more web searches with different words or sites for homes that have: ${memory.wishes.join("; ")}. Match addresses with find_place, and check these homes too: ${batch.map((h) => `${h.address}, ${h.city} (${h.id})`).join("; ")}. Then call show_homes again with every home you checked. Confirmed homes are remembered, so don't check them again. Never lower the bar to reach ${MIN_CARDS}.`);
          }
        }
        if (!homes.length && memory.short >= RESEARCH_ROUNDS - 1) return problem(`No cards were shown: after ${RESEARCH_ROUNDS} tries, no home is confirmed on everything (${memory.wishes.join("; ")}). Stop searching. Tell the user you looked thoroughly and the request is rare, say what came closest, and ask: loosen something, or see homes that fit the records with that wish marked unknown (user_accepts_unconfirmed).`);
        if (!homes.length) return problem(`No cards were shown: none of these ${asked} homes is confirmed on everything the user asked for${memory.wishes.length ? ` (${memory.wishes.join("; ")})` : ""}. If you haven't researched them, do that now and send a finding with a link for each wish. If you have, search the web once more for homes that have it, or tell the user plainly what couldn't be confirmed and ask: change or drop that wish, or see homes that fit the records with it marked unknown (user_accepts_unconfirmed).`);
      }
      left_out = asked - homes.length;
      homes.forEach((h) => memory.shown.add(h.id));
      memory.short = 0;
      if (!googleOn) homes.forEach((h) => void aerial(h));
    }
    const rank: Record<string, number> = { for_sale: 0, pending: 1 };
    const cards = homes.map((h) => {
      const listing: Listing | null = memory.listings.get(h.id) ?? null;
      return {
        ...brief(h, criteria.near),
        latitude: h.latitude, longitude: h.longitude,
        listing, liked: memory.liked.has(h.id),
        checks: [
          ...checks(criteria, h),
          ...[...memory.wishes, ...(memory.findings.get(h.id) ?? []).map((f) => f.wish).filter((w) => !memory.wishes.some((x) => x.toLowerCase() === w.toLowerCase()))].map((wish) => {
            const f = standing(memory, h.id, wish), sure = f.verdict !== "unclear";
            return { criterion: wish, meets: sure ? f.verdict : "unknown", detail: f.note, source: sure ? "Researched" : "Unknown", source_url: f.source_url };
          }),
        ],
      };
    });
    if (stage === "results") cards.sort((a, b) => (rank[a.listing?.status ?? ""] ?? 2) - (rank[b.listing?.status ?? ""] ?? 2));
    const { funnel, matches } = count(criteria);
    return reply(
      { stage, reading, wishes: memory.wishes, matches, funnel, center: criteria.near ?? null, liked_so_far: memory.liked.size, homes: cards, left_out, export_url: exportUrl(criteria, memory), list_export_url: exportUrl(criteria, memory, cards) },
      stage === "sample"
        ? `${left_out ? `${left_out} of the homes you sent weren't confirmed on everything, so they were left out. ` : ""}${memory.wishes.length && !user_accepts_unconfirmed ? `Say these ${cards.length} are confirmed on every wish and how you know. ${cards.length < MIN_CARDS ? "Say plainly that you looked thoroughly and could only confirm this many because the request is rare, and offer to loosen something. " : cards.length < 4 ? "Say plainly that these were all you could confirm. " : ""}` : ""}${user_accepts_unconfirmed ? "Say which wishes are unconfirmed for these homes. " : ""}` + "The cards already show how you read the request, how many homes fit, each home\'s details and what to do next, so don\'t repeat those or list the homes. Reply in two or three short sentences: anything above that you were told to say, one thing worth noticing across these homes, and that they can tap or just tell you which they like. If they say the cards didn\'t open, list the homes by number instead. Then stop and wait. Their answer goes to learn_from_reactions, unless they ask for the matches."
        : "The card already shows your reading, the map and every home, so don't list them. In two or three sentences: which are for sale, what stayed unknown, and anything marked no. Offer to research more of these, to find more with search_homes purpose list and more true, or to export: list_export_url downloads this list with everything shown, and export_maybes covers every home that fits.",
    );
  });

  const exportUrl = (criteria: Criteria, memory: Memory, cards?: any[]) => `${origin}/export/${saveExport(criteria, memory, cards)}.csv`;
  tool("export_maybes", {
    title: "Export all maybes",
    description: "Use this when the user wants to export, download or get a spreadsheet of all maybes: every home that still fits the criteria, plus their likes, minus the ones they passed on. Returns a download link.",
    inputSchema: { criteria: Criteria, liked_ids: z.array(HomeId).max(60).optional(), passed_ids: z.array(HomeId).max(100).optional() },
  }, ({ criteria, liked_ids, passed_ids }, memory) => {
    react(memory, liked_ids, passed_ids);
    const gone = dropped(memory, criteria);
    if (gone.length) return problem(`Nothing was exported yet, because this leaves out something from the last search: ${gone.join("; ")}. If the user didn't ask to drop it, send this again with it included. If they did, or this is a new search, send exactly the same call again and it will go through.`);
    const { matches } = count(criteria);
    if (!matches && !memory.liked.size) return reply({ matches }, "Nothing fits, so there is nothing to export. Call explain_limits and offer the most useful change.");
    return reply({ matches, liked: memory.liked.size, passed_on: memory.passed.size, download_url: exportUrl(criteria, memory) },
      `Give the user the link as "Download all maybes (CSV)". It opens in Excel, Numbers or Google Sheets. ${matches > EXPORT_ROWS ? `It holds the first ${EXPORT_ROWS.toLocaleString("en-US")} of ${matches.toLocaleString("en-US")} homes: say so and suggest narrowing the search.` : `Say it has about ${matches.toLocaleString("en-US")} homes.`}`);
  });

  tool("learn_from_reactions", {
    title: "Learn from likes and passes",
    description: "Use this when the user has liked or passed on homes, by tapping cards or in words, and hasn't asked for the matches yet. Finds what separates likes from passes, suggests a change to the criteria, and says when to offer the likely matches. If the user asks for the matches, skip this and call search_homes with purpose list.",
    inputSchema: { criteria: Criteria, liked_ids: z.array(HomeId).max(60), passed_ids: z.array(HomeId).max(100), reasons: z.string().max(500).optional().describe("Anything the user said about why") },
  }, ({ criteria, liked_ids, passed_ids, reasons }, memory) => {
    react(memory, liked_ids, passed_ids);
    criteria = restore(memory, criteria);
    memory.rounds++;
    const photo = photoOnly(memory, passed_ids, reasons), photoNote = photo ? "They passed because of a bad photo, which says nothing about the homes, so don't change the criteria or guess at their taste from those passes. " : "";
    // judge on every reaction in this conversation, not only the latest round
    const liked = getHomes([...memory.liked]), passed = getHomes([...memory.passed]);
    const suggestion = pattern(criteria, liked, passed.filter((h) => !memory.badPhoto.has(h.id)));
    const facts = { liked: liked.map((h) => brief(h, criteria.near)), passed: passed.map((h) => brief(h, criteria.near)), reasons, suggestion };
    if (!liked.length) return reply(facts, photo ? `${photoNote}Offer another round of cards: search_homes purpose "sample" with the same criteria and wishes.` : "Nothing has been liked yet. Ask one question about what felt off, then search again with changed criteria or wishes and purpose sample.");
    const size = Math.min(20, suggestion?.homes_left ?? count(criteria).matches);
    const offer = `"If you feel calibrated, I can show you ${size} likely matches."`;
    const ready = liked.length >= 2 || memory.rounds >= 2;
    return reply({ ...facts, ready_for_list: ready },
      `${photoNote}${suggestion ? `Tell the user what you noticed and ask whether to make it a must (${suggestion.homes_left.toLocaleString("en-US")} homes would be left). It is a guess from a few homes, so their stated reasons win. ` : photo ? "" : reasons ? "Go by the user's reasons. " : "Say in one line what the liked homes have in common. "}` +
      `Then ${ready ? `recommend moving on: ${offer} Another round of cards is the alternative` : `offer both: another round of cards, or ${offer}`}. Mention that their likes will be included. Stop and wait. Another round: search_homes purpose "sample". The matches: search_homes purpose "list".`);
  });

  return server;
}

const EXPORT_ROWS = 50_000;
const LISTED = { for_sale: "For sale", pending: "Sale pending", recently_sold: "Recently sold", not_listed: "No listing found" };
// Excel runs cells that start with these characters as formulas
const cell = (v: unknown) => { const t = v == null ? "" : String(v), s = typeof v === "string" && /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
function* exportRows(criteria: Criteria, memory: Memory): Generator<string> {
  yield "Your pick,Listing,Asking price,Listing link,Address,City,ZIP,Chicago neighborhood,Type,Bedrooms,Full baths,Half baths,Living sq ft,Lot sq ft,Year built,Basement,Garage cars,Estimated value (rough),Last sale price,Last sale date,Research notes,Map link,Parcel number\r\n";
  const row = (h: Home) => {
    const l = memory.listings.get(h.id);
    return [memory.liked.has(h.id) ? "Liked" : memory.listed.has(h.id) ? "Likely match" : "Maybe", l ? LISTED[l.status] : "Not checked", l?.price, l?.source_url, h.address, h.city, h.zip, h.chicago_neighborhood, h.home_type, h.bedrooms_total, h.full_baths_total, h.half_baths_total, h.living_sqft, h.lot_sqft, h.year_built, h.basement, h.garage_cars, h.estimated_value, h.last_sale_price, h.last_sale_date, (memory.findings.get(h.id) ?? []).map((f) => `${f.wish}: ${f.verdict}, ${f.note}`).join("; "), `https://www.google.com/maps/search/?api=1&query=${h.latitude},${h.longitude}`, h.id].map(cell).join(",") + "\r\n";
  };
  const first = getHomes([...memory.liked, ...memory.list]).filter((h) => !memory.passed.has(h.id)), done = new Set(first.map((h) => h.id));
  for (const h of first) yield row(h);
  for (const h of everyMatch(criteria, EXPORT_ROWS)) if (!done.has(h.id) && !memory.passed.has(h.id)) yield row(h);
}

// Just the homes on screen, with everything the cards show: one column per criterion, and its source where there is one.
function* shortlistRows(cards: any[], memory: Memory): Generator<string> {
  const names = [...new Set(cards.flatMap((h) => h.checks.map((c: any) => c.criterion as string)))];
  const linked = new Set(cards.flatMap((h) => h.checks.filter((c: any) => c.source_url).map((c: any) => c.criterion)));
  const near = cards.some((h) => h.miles_away != null), MEETS: Record<string, string> = { yes: "Yes", no: "No", unknown: "Unknown" };
  const line = (cells: unknown[]) => cells.map(cell).join(",") + "\r\n";
  yield line(["Number", "Your pick", "Listing", "Asking price", "Listing link", "Address", "Area", "ZIP", "Type", "Bedrooms", "Full baths", "Half baths", "Living sq ft", "Lot sq ft", "Year built", "Estimated value (rough)", "Estimate based on", "Last sale price", "Last sale date", ...(near ? ["Miles away, straight line"] : []), "Criteria met", ...names.flatMap((n) => (linked.has(n) ? [n, `${n}: source link`] : [n])), "Street View link", "Map link", "Parcel number"]);
  for (const [i, h] of cards.entries()) {
    const met = h.checks.filter((c: any) => c.meets === "yes").length;
    yield line([i + 1, memory.liked.has(h.id) ? "Liked" : memory.passed.has(h.id) ? "Passed" : "", h.listing ? LISTED[h.listing.status as keyof typeof LISTED] : "Not checked", h.listing?.price, h.listing?.source_url, h.address, h.area, h.zip, h.type, h.bedrooms, h.full_baths, h.half_baths, h.living_sqft, h.lot_sqft, h.year_built, h.estimated_value, h.estimate_from, h.last_sale?.price, h.last_sale?.date,
      ...(near ? [h.miles_away] : []), h.checks.length ? `${met} of ${h.checks.length}` : "",
      ...names.flatMap((n) => { const c = h.checks.find((x: any) => x.criterion === n), text = c ? MEETS[c.meets] + (c.detail ? `: ${c.detail}` : "") : ""; return linked.has(n) ? [text, c?.source_url] : [text]; }),
      `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${h.latitude},${h.longitude}`, `https://www.google.com/maps/search/?api=1&query=${h.latitude},${h.longitude}`, h.id]);
  }
}

const port = Number(process.env.PORT ?? 8787);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS", "Access-Control-Allow-Headers": "content-type, mcp-session-id, mcp-protocol-version, last-event-id", "Access-Control-Expose-Headers": "Mcp-Session-Id" };

// On a small host the first search reads the data off a slow disk, which took over 30 seconds. Do that before taking requests.
if (process.env.HOST) {
  const started = performance.now();
  search({ area: "Logan Square", min_bedrooms: 3 }, 4); whatIf({ area: "Evanston", kind: "house", garage: true });
  console.log(`warmed up in ${Math.round(performance.now() - started)}ms`);
}

createServer(async (req, res) => {
  const host = /^[a-z0-9.:-]+$/i.test(req.headers.host ?? "") ? req.headers.host! : `localhost:${port}`;
  const origin = process.env.PUBLIC_URL ?? `${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}`;
  const path = new URL(req.url ?? "/", "http://x").pathname;
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  if (req.method === "GET" && path === "/") return void res.writeHead(200, { "content-type": "text/plain" }).end("Camelot is running. The MCP endpoint is /mcp.");

  const file = path.match(/^\/export\/([\w-]{36})\.csv$/);
  if (req.method === "GET" && file) {
    const saved = getExport(file[1]);
    if (!saved) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("This export link has expired. Ask for the export again in ChatGPT.");
    // picks made on the cards but not sent to the chat yet
    const q = new URL(req.url!, "http://x").searchParams, ids = (k: string) => (q.get(k) ?? "").split(",").filter((x) => /^\d{14}$/.test(x)).slice(0, 25);
    react(saved.memory, ids("liked"), ids("passed"));
    log("export downloaded");
    res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="camelot-${saved.cards ? "shortlist" : "maybes"}.csv"`, "cache-control": "no-store", "x-robots-tag": "noindex" });
    // the leading mark tells Excel the file is UTF-8
    return void Readable.from((function* () { yield "\uFEFF"; let part = ""; for (const line of saved.cards ? shortlistRows(saved.cards, saved.memory) : exportRows(saved.criteria, saved.memory)) if ((part += line).length > 60_000) { yield part; part = ""; } yield part; })()).pipe(res);
  }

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
    const server = createCamelot(origin);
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
}).listen(port, process.env.HOST ?? "127.0.0.1", () => console.log(`Camelot MCP server on http://localhost:${port}/mcp, ${HOMES_TOTAL.toLocaleString("en-US")} homes, ${googleOn ? "Street View" : "aerial"} photos`));
// hosts stop a server with this signal before replacing it
process.on("SIGTERM", () => process.exit(0));
