# Camelot

A ChatGPT plugin that finds any home in Cook County, Illinois (Chicago and its suburbs), for any reason, whether or not it's for sale.

Ask *"a 3-bedroom house near Logan Square with somewhere to put a kiln"*. The server checks all 1,438,630 homes against the records, ChatGPT researches what records can't answer, you swipe through a few that pass both, and then you get 20 likely matches.

**Start with the [product walkthrough](WALKTHROUGH.md)** for the decisions, three example searches, the limits and what's next. This page covers trying it and how it's built.

## Try it in ChatGPT

1. Open [Plugins](https://chatgpt.com/plugins), select the plus button, then **Add custom MCP server**.
2. Name it Camelot, paste `https://cook-county-homes.fly.dev/mcp` and choose **No authentication**.
3. Accept the risk warning if you're comfortable with it, select **Create as a plugin**, and install it.
4. In a new chat, type `@`, pick Camelot, and ask for a home.

It was built and tested on a free ChatGPT account. If you don't see the option to add a server, your account or workspace may not allow it.

Some to try:

- *A 3-bedroom house near Logan Square, with somewhere to put a kiln.*
- *A 3-bedroom house under $500,000, walking distance to any public pool.*
- *I can't describe my dream home, but I'll know it when I see it. A house within a mile of Logan Square.*

At any point, ask for **20 likely matches** or to **export all maybes**.

## Run it yourself

Needs Node.js 22.13 or later, [DuckDB](https://duckdb.org), sqlite3 (included with macOS) and [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).

```bash
./demo.sh
```

The first run builds the database from `data/homes.parquet`, which takes under a minute. It then prints a Server URL. Add it to ChatGPT with the steps above.

## Turn on Street View

Without a key, cards show blurry aerial photos. For street photos, create a Google Maps API key with only the **Street View Static API** and **Maps Static API** enabled, put it in `.env` (see `.env.example`), and restart. Google requires billing to be set up. The server stops at 300 photos and 300 maps a day, inside Google's free 10,000 of each a month; change that with `GOOGLE_DAILY_LIMIT`.

## How it fits together

| Piece | Job |
|---|---|
| `server.ts` | The six tools, and the instructions ChatGPT reads on connecting |
| `src/homes.ts` | Every question asked of the data |
| `src/geo.ts` | Turns addresses, street corners and outlines into points on the ground |
| `src/memory.ts` | Which homes each conversation has seen, liked and passed on |
| `src/google.ts` | Street View and Google's map, when a key is set |
| `src/aerial.ts` | Aerial photos from the USGS, kept after the first fetch |
| `public/homes-widget.html` | The like / pass cards, and the map and results |
| `data/` | The homes, and the scripts that built them ([details](data/README.md)) |

| Tool | What it does |
|---|---|
| `find_place` | Turns an address, street corner, neighborhood, suburb or ZIP code into a point, and matches a batch of listing addresses to homes |
| `search_homes` | Applies the criteria, counts what's left at each step, picks a few homes. Can measure from up to 150 addresses at once, or search inside an outline |
| `explain_limits` | Shows what loosening each criterion would open up |
| `show_homes` | Shows like / pass cards, or the list on a map |
| `learn_from_reactions` | Finds what separates likes from passes, suggests a rule, and offers the likely matches |
| `export_maybes` | Makes a spreadsheet of every home that still fits, minus passes. The likely matches and the cards also have a button that exports just the homes on screen, with every check and its source |

- **No skill needed.** The order of steps lives in the server's instructions and in each tool's result, so it works on accounts without skills.
- **It remembers the conversation, not the person.** The server keeps the homes seen, liked and passed on under ChatGPT's anonymous conversation id, in memory only, so homes don't repeat and likes reach the list. A restart clears it.
- **ChatGPT finds the places, the server measures.** For "near a McDonald's" or a neighborhood the records don't name, ChatGPT looks up addresses or boundary streets and sends them in one search. Results say how many places were checked. Addresses that aren't homes on file are looked up with the US Census Bureau's free service; only the address is sent.
- **Every card meets every criterion.** Wishes the records can't check, such as a pool or being for sale, are researched before any card is shown. The server leaves out homes without a confirmed, linked finding for each one, unless the user asks to see them anyway.
- **Criteria can't slip away.** ChatGPT resends them each round. If one goes missing, the server names it and holds the search until ChatGPT puts it back or sends the same call again to confirm.
- **Aims for at least three cards.** With fewer confirmed, the server sends ChatGPT 12 more homes to research, up to three tries in all.
- **Claims need a source.** A web finding or for-sale label without a link is shown as unknown.

## Host it

`Dockerfile` builds everything a host needs, including the database, from what is in this repo. No large upload is needed. Set these on the host:

| Variable | Value |
|---|---|
| `GOOGLE_MAPS_API_KEY` | The Google key, as a secret |
| `PUBLIC_URL` | The public address, such as `https://homes.example.com`, with no slash at the end |
| `PORT` | Most hosts set this. Otherwise 8080 |

- **Size:** the database is about 780 MB on disk. Plan for 1 GB of memory and 3 GB of disk.
- **One copy only.** Likes, passes, research and export links live in memory, so a second copy wouldn't see them, and a restart or sleep clears them.
- **The address is open.** ChatGPT connects without a login, so anyone with the address can search and use up the day's photos. The Google key never leaves the server, but the server's own daily cap resets when it restarts. If your Google account allows it, also set a daily quota of 300 on both APIs in [Google Cloud](https://console.cloud.google.com/google/maps-apis/quotas), which holds whatever happens to the server. The demo runs on the server's cap alone.

## Test it

```bash
npm test
```

This walks the journey against a real server. To see the cards without ChatGPT, run `npm start` and `npm run preview`, then open http://localhost:8791/?stage=sample or `?stage=results`.

## Troubleshoot

`logs/camelot.log` lists every request, how long it took and what failed. Watch it live with `tail -f logs/camelot.log`.

**"Couldn't open Show homes" in ChatGPT.** ChatGPT opens its own stored copy of the card, so this can happen with nothing wrong in the log. Remove the plugin in ChatGPT and add it again with a new ending on the address, such as `/mcp/2`. Don't change the card's address (`WIDGET` in `server.ts`).

## Limits

- Cook County only. Apartment buildings with more than six units aren't included.
- The records don't say what's for sale. ChatGPT looks that up on the web.
- 74% of Chicago condos have no bedroom count on record. They're counted as unknown.
- The server checks that a web finding has a link, not that the page supports it.
- Estimated values are rough: half land within about 10% of the sale price for condos and 17% for houses.

More on limits, fair housing and privacy is in the [walkthrough](WALKTHROUGH.md#6-limits-risks-and-how-id-measure-it).
