# Nespresso

A ChatGPT plugin that finds any home in Cook County, Illinois, for any reason, whether or not it's for sale.

Ask *"a 3-bedroom house near Logan Square with somewhere to put a kiln"*. ChatGPT works out what that means, the server checks all 1,438,630 homes, you swipe through a few, and ChatGPT researches the best matches.

## Run it

Needs Node.js 22.13 or later, [DuckDB](https://duckdb.org), sqlite3 (included with macOS) and [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).

```bash
./demo.sh
```

The first run builds the database from `data/homes.parquet`, which takes under a minute. It then prints a Server URL.

In ChatGPT, open [Plugins](https://chatgpt.com/plugins), select the plus button, then **Add custom MCP server**. Paste the URL and choose **No authentication**. In a new chat, type `@` and pick it.

## How it fits together

| Piece | Job |
|---|---|
| `server.ts` | The five tools, and the instructions ChatGPT reads on connecting |
| `src/homes.ts` | Every question asked of the data |
| `src/aerial.ts` | Aerial photos from the USGS, kept after the first fetch |
| `public/homes-widget.html` | The like / pass cards, and the map and results |
| `data/` | The homes, and the scripts that built them ([details](data/README.md)) |

| Tool | What it does |
|---|---|
| `find_place` | Turns an address, neighborhood, suburb or ZIP code into a point |
| `search_homes` | Applies the criteria, counts what's left at each step, picks a few homes |
| `explain_limits` | Shows what loosening each criterion would open up |
| `show_homes` | Shows like / pass cards, or researched results on a map |
| `learn_from_reactions` | Finds what separates likes from passes and suggests a rule |

- **No skill needed.** The order of steps lives in the server's instructions and in each tool's result, so it works on accounts without skills.
- **Nothing is stored about the user.** ChatGPT passes the criteria and likes on each call, so every tool is read-only.
- **Claims need a source.** A web finding or for-sale label without a link is shown as unknown.

## Test it

```bash
npm test
```

This walks the journey against a real server. To see the cards without ChatGPT, run `npm start` and `npm run preview`, then open http://localhost:8791/?stage=sample or `?stage=results`.

## Limits

- Cook County only.
- The records don't say what's for sale. ChatGPT looks that up on the web for the finalists.
- Estimated values are rough: half land within about 10% of the sale price for condos and 17% for houses.
