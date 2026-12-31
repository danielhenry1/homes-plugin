# Camelot: product walkthrough

Find any home, for any reason.

## What I heard

I informally interviewed five recent home buyers.

| Takeaway | In their words | In this version? |
|---|---|---|
| What mattered didn't fit a filter | "How do you search for a house that has 'place for [name] to put his kiln'?" | Yes |
| They learned their preferences through trial and error | "I didn't know how much I cared about trees in the yard until we started comparing" | Yes |
| The search outgrew aggregators | "There was a lot that just never made it to Zillow." | Yes, homes are included whether or not they're listed |
| Speed mattered once something was listed | "I thought booking within 30 min of the showing going live would be enough, but no." | No, it needs live listings. See [what's next](#7-what-id-do-next) |

## Baseline decisions

### A database plus an LLM

A database can go broad, an LLM allows for customization. Together they can be both exhaustive and specific.

1. **ChatGPT** translates a prompt into objective and subjective search criteria
2. **The database** returns an exhaustive list of homes that meet the objective criteria
3. **ChatGPT** researches only the few that are left standing to give users a list

### Focus on product experience, not completeness or infrastructure

This demo only covers Cook County (Chicago and suburbs). The county publishes strong public data, so cleaning went quickly and the time went into the product. I know how gnarly geography and public data can be from Numeral, and wanted to focus this build on product experience.

Further, I used a simple SQLite database. At scale, we would have to upgrade this, probably to something with native geography tooling like PostGIS.

## The product

The user flow is fairly straightforward

| Step | Who does it | What happens |
|---|---|---|
| 1. Prompt | You | Say what you want in your own words |
| 2. Objective refine | Camelot | Checks the records and shows how many homes are left after each criterion |
| 3. Subjective refine | ChatGPT | Researches what the records can't answer, with a link for each finding |
| 4. User refine | You | Like or pass on up to four homes that meet every criterion |
| 5. Display results | Camelot | Present a map and export of homes that fit |

**Getting more precise is part of the flow.** People know what they want when they see it, and refining had to be fast and fun. You like or pass on a few cards, and can say what put you off in one tap. "Bad photo" is one of the options, and it never counts against the home itself. Camelot looks for what separates your likes from your passes, suggests a rule, and asks before using it.

**Maps and images are built in.** Cards show Google Street View, and results sit on a map you can move around and search again from. Images and visuals are necessary for subjective preference building.

**Any tier of ChatGPT works** I put the instructions and flow in Camelot vs ChatGPT Skills to ensure it works on a free tier.

**The cards explain themselves.** ChatGPT always places cards above its reply. So the cards open with how the request was read, how many homes fit and what to do next, and the reply underneath stays short.

**Exhaustive for the search, human for the choice.** You can ask for **20 likely matches** to look through, or **export all maybes**: every home that still fits, minus the ones you passed on.


## 5. Where I steered the build

While Claude did a lot of the legwork, I made sure the product experience was hand-designed. These are a few key decisions I made that along the way.

| What I saw or asked | What changed |
|---|---|
| How does this beat ChatGPT's own search? | The core idea: a baseline dataset, so it can be precise and exhaustive |
| How should we scope this? | Focusing on one city allows for effort to go into product vs data cleaning |
| Is the first city we picked really the best one? | Moved from Austin to Chicago for its data, then widened to all of Cook County, because we got the full county for free |
| Refining should be fun and fast | Use like / pass cards for snap decisions|
| Don't build our own list of places | Just enable multi-point search, let the LLM handle the customization of e.g. "find all public libraries" |
| We need pricing data. Try the last sale plus appreciation | Create an estimated value for each home, with appreciation measured township by township |
| Can we build for all users? | Pushed to build not through ChatGPT skills |
| Homes I'd already seen kept coming back | The server remembers what you've seen, liked and passed on in each chat |
| We need good pictures | Tried USGS, then upgraded to Google Street View |
| Handle natural geography queries | Use LLM to do geography translation - no misses on misspellings or specific asks |
| Cards showed homes that might not meet every wish | Users need to trust the search works for them from the first pass. Reordered the flow: research comes before the cards |
| Does refining run a new search? | It does, and asking exposed that a criterion could silently drop out. The server now stops and names what's missing |


## 4. Three examples

The counts below come from running these searches on the server. In ChatGPT they can shift a little, depending on how it reads the request and which places it finds.

### The kiln: turning a feeling into facts

> *"A 3-bedroom house near my brother in Logan Square, with somewhere to put a kiln."*

No listing site has a kiln filter. ChatGPT reads it as a garage and an unfinished basement, and says so, so you can correct it.

| Step | Homes left |
|---|---|
| All of Cook County | 1,438,630 |
| Within 2 miles of Logan Square | 54,044 |
| Houses and townhouses | 15,807 |
| 3+ bedrooms | 12,692 |
| Has a garage | 11,118 |
| Unfinished basement | 3,685 |

**The follow-up:** *"What's holding my search back?"* Add a $700,000 budget and 1,859 homes fit. Going from 2 miles to 3 opens up 2,895 more. Adding $75,000 opens up only 228. Distance matters far more than money here.

### The pool: many places in one search

> *"I want to walk to a public pool. Any pool, I'm not picky. 3-bedroom house, under $500,000."*

"Near a pool" is a multi-location search. ChatGPT looks up the addresses and Camelot measures every home against all of them in one search. Results say how many places were checked, so a short list can't pass for a complete one.

| Step | Homes left |
|---|---|
| All of Cook County | 1,438,630 |
| Within half a mile of one of 78 public pools | 168,931 |
| Houses and townhouses | 76,867 |
| 3+ bedrooms | 58,425 |
| Estimated at $500,000 or less | 38,280 |

The 78 are the indoor and outdoor pools in the Chicago Park District's [public facilities list](https://data.cityofchicago.org/d/5yyk-qt9y). In a chat, coverage depends on how many ChatGPT finds. "Under $500,000" uses our estimated value, not an asking price.

### The sister: I'll know it when I see it

> *"I can't describe my dream home, but I'll know it when I see it. A house within a mile of my sister in Logan Square."*

Almost no criteria, so the cards do the work. 4,150 houses fit. In my test run, the first four cards were from 1879, 1902, 2011 and 2024. Like the two old ones and pass on the two new ones, and the server notices before you've said it:

> *"The liked and passed homes split on year built: every liked home is 1905 or less, and no passed home is."*

Make that a rule and 2,028 houses are left. Then finish either way: 20 likely matches on a map, or all 2,028 in a spreadsheet.

It's a guess from a few taps, so ChatGPT asks first. It can spot patterns in lot size, living space, estimated value and year built. It can't yet see "character" in a photo.

## 6. Limits, risks and how I'd measure it

**Known limits**

- **One county.** The experience carries over to others. The data cleaning doesn't, because every county publishes differently.
- **No listings feed.** For-sale status depends on what ChatGPT finds on the web. This could definitely be improved.
- **Missing records.** 74% of Chicago condos have no bedroom count. They're counted separately as unknown, not quietly dropped.
- **Rough values.** Tested against 2026 sales, the typical miss was 10 to 11% for condos and 16 to 17% for houses. Good enough to filter by budget, not to price a home.
- **Links aren't proof.** The server checks that a finding has a link, not that the page supports it.
- **ChatGPT runs the steps.** The server can refuse a bad call, but it can't force a thorough web search.
- **Short memory.** Likes and export links are lost when the server restarts.

**Fair housing.** "Good neighborhood" can turn into steering by race, religion or family status. There's no filter for who lives somewhere, and ChatGPT is told to stick to facts about the home and place.

**Privacy.** People live in these homes and didn't list them. Owner names were never loaded, and ChatGPT is told not to help work out who lives in a home or whether it's empty.

**How I'd measure success.** None of this is tracked yet.

| Question | Measure |
|---|---|
| Does it find homes people want? | Share of searches that end in a like, a list or an export |
| Does refining work? | Like rate in the second round compared with the first |
| Can people trust it? | Share of researched findings whose link supports the claim, checked by hand |
| Is it worth coming back to? | People who return to a search within a week |

## 7. What I'd do next

1. **Watch the market for you.** Agents that search often for new entries, beyond the standard listing sites, then notify you and help schedule viewings. This is the third thing buyers told me about, and it needs saved searches and accounts first.
2. **Strengthen the database.** See which subjective wishes come up most, and what people tap under "What put you off?", then turn the common ones into real signals. Estimated value is the first I'd improve. Today those answers go to ChatGPT and aren't saved, so this starts with asking permission to keep them.
3. **Make deep research cheaper.** Validating a long list of homes one web search at a time gets expensive. Beyond a better database, I'd reuse findings between users and test search tools such as Exa, Firecrawl and Perplexity on cost per confirmed home.
4. **Look beyond OpenAI's models.** The LLM's part here isn't that complex: turn a request into criteria, then read web pages. I expect open source models could come close, and I'd test that on a fixed set of requests. The harder problem would be distribution, since ChatGPT is where the users already are.
5. **Add more counties,** starting where public data is strong and people are asking.

