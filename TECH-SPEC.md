# Camelot Tech Spec

How Camelot works under the hood, and how it guides the LLM. For the user research and product decisions, see the [walkthrough](https://github.com/danielhenry1/homes-plugin/blob/main/WALKTHROUGH.md). For setup, see the [README](https://github.com/danielhenry1/homes-plugin#readme).

## The shape of it

Camelot is one MCP server plus a set of cards that render inside ChatGPT. The work splits three ways.

| Who | What they do |
| --- | --- |
| ChatGPT | Turns the prompt into criteria, researches the web, talks to the user |
| Camelot's server | Searches 1,438,630 homes, remembers the chat, tells ChatGPT what to do next, refuses bad calls |
| Camelot's cards | Like / pass, photos, map and export |

It's TypeScript on Node, with a read-only SQLite file, hosted on Fly.io. Photos and maps come from Google.

## How Camelot guides the LLM

There are no native ChatGPT skills here. I wanted Camelot to work on any plan, even free, so all of the guidance lives in the server. ChatGPT gets it in three places, and the server backs it up with hard checks.

### 1. Instructions, read on connecting

These hold the order of the steps and the rules that apply throughout. OpenAI [recommends](https://developers.openai.com/plugins/build/mcp-server.md) putting what matters most in the first 512 characters, so the whole flow fits there:

> Steps, in order: 1) search_homes purpose "sample": the records narrow the homes. 2) Web-research the candidates for every wish records can't check. 3) show_homes stage "sample" with only homes confirmed on ALL wishes, then STOP for likes and passes.

The key idea is splitting a request in two. **Criteria** are what the records can check, like bedrooms. **Wishes** are everything else, like a pool. "Room for a kiln" becomes a garage and an unfinished basement, and ChatGPT has to say so.

### 2. Tool descriptions, read when choosing a tool

Each of the six tools says when to use it.

| Tool | When ChatGPT uses it |
| --- | --- |
| `find_place` | The user names a place, or a listing address needs matching to a home |
| `search_homes` | The user wants homes, by any mix of criteria |
| `show_homes` | Homes are ready to show, as cards or on a map |
| `learn_from_reactions` | The user liked or passed on homes |
| `explain_limits` | There are too many or too few homes |
| `export_maybes` | The user wants a spreadsheet of everything that fits |

### 3. Tool results, read at every step

This does most of the work. Every successful result ends with a next step, written for what just happened. ChatGPT gets it right when it needs it, instead of having to remember a long prompt.

| Step | Tool | What the result tells ChatGPT |
| --- | --- | --- |
| Search | `search_homes` | "Don't show cards yet." Research the wishes first, in this turn |
| Show cards | `show_homes` | "Then stop and wait." Keep the reply short, since the cards already explain themselves |
| Learn | `learn_from_reactions` | Share the pattern, ask before making it a must, then offer "20 likely matches" |
| Find matches | `search_homes` | Check up to 6 of the top homes online, then show the results |
| Show matches | `show_homes` | Say what's for sale and what's still unknown, then offer more homes or an export |

### 4. Hard checks, for when guidance isn't enough

LLMs skip steps. When one breaks a rule that matters, the server steps in and says how to fix it.

| If ChatGPT... | The server... |
| --- | --- |
| Shows cards without research | Refuses, and names the wishes to confirm |
| Confirms fewer than 3 homes | Sends up to 12 more to check, for up to 3 tries, then shows what it has or says none were found |
| Makes a claim without a link | Marks it unknown |
| Forgets a criterion between rounds | Stops the search and names what's missing. Sending the same call again confirms it was on purpose |
| Jumps straight to the matches | Goes back to the sample step, unless the user asked to skip it |
| Forgets what the user has seen | Keeps seen homes out of new cards, and passes out of the matches |

Here's a real one from a test run, where only one home was confirmed to have a pool:

> No cards were shown yet: 1 home is confirmed on everything, and a useful round needs at least 3. This is try 1 of 3. Keep going now, in this turn, without asking the user.

The user can always override the bar. If a wish can't be confirmed, they can ask to see homes anyway, with that wish marked unknown.

### The cards guide too

ChatGPT puts cards above its reply, so the coaching goes in the cards: how the request was read, how many homes fit and what to do next. Tapping "Keep refining" or "Show me 20 likely matches" sends the picks back as a chat message, which starts the next step.

## Under the hood

- **Search.** Each criterion becomes a SQL rule, and the server counts what's left after each one. A blank record counts as unknown, not as a no.
- **Places.** ChatGPT finds the addresses, the server measures. One search can take up to 150 addresses, or an outline of a neighborhood.
- **Learning.** It looks for one fact that splits likes from passes: lot size, living space, estimated value or year built. It's a simple comparison, not a model.
- **Memory.** Likes, passes and research are kept per chat, under ChatGPT's anonymous id. It's in memory only, so a restart clears it, and scaling past one server needs a real session store.

## Known limits

- **It can't force good research.** The server checks that a finding has a link, not that the page supports it.
- **No login.** Anyone with the address can search. Google photos and maps are each capped at 300 a day.

- **Tests stop at the server.** 22 automated tests walk the full journey, hard checks included, but they play the part of ChatGPT. How well ChatGPT follows the guidance has to be tested by hand.
