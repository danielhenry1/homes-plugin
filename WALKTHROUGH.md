# Camelot Walkthrough

Find any home, for any reason.

## Pain Points: User Interviews

I informally interviewed five recent home buyers, and found a few recurring pain points:

#### What matters to home buyers doesn’t fit in a filter

*“How do you search for a house that has ‘place for Griffin to put his kiln’?”*

#### Home buyers learned their preferences through trial and error

*“I didn’t know how much I cared about trees in the yard until we started searching”*

*“I thought I loved the house, but I really just loved the stone entryway”*

#### The search outgrew aggregators

*“There was a lot that just never made it to Zillow.”*

*“I ended up buying a for sale by owner home I drove past on the way to dinner”*

## Baseline decisions

### A database plus an LLM can solve the above pain points through search

An LLM enables a search to go beyond standard filters (pain point 1)

A database means every home on record gets checked, listed or not (pain point 3)

The LLM + Camelot interface helps users express and define their preferences (pain point 2)

### Focus on product experience, not completeness or infrastructure

This demo only covers Cook County (Chicago and suburbs). The county publishes strong public data, so cleaning went quickly and the time went into the product. I know how gnarly geography and public data can be from Numeral, and wanted to focus this build on product experience.

Further, I used a simple SQLite database, hosted on Fly.io. At scale, we would have to upgrade this, probably to something with native geography tooling like PostGIS.

## The product

The user flow is fairly straightforward:

![Product flow: the user prompts, Camelot search translates the prompt, searches the database and validates a sample, then the user refines, which loops back to the search or leads on to finding many matches and displaying results](docs/product-flow.png)

| Step | Who does it | What happens |
| --- | --- | --- |
| User Prompts | User | Say what you’re looking for, anything! |
| Translate prompt | ChatGPT | Camelot instructs the LLM to parse the prompt into specific criteria |
| Objective criteria search | Camelot | Checks the database records and filters against all objective criteria (location, budget, bedrooms, bathrooms) |
| Subjective criteria validation | ChatGPT | Researches what the database can’t answer. Camelot only counts a finding as confirmed if it comes with a link |
| User refine | User | Like or pass on homes that meet every criterion |
| Find many matches | Camelot | Once the user has validated their preferences, searches again to display a longer list of homes |
| Display results | Camelot | Presents a map and export of homes that fit |

## Key decisions and product choices

#### **Getting more precise is part of the flow**

People know what they want when they see it. “Like” or “Pass” on a card with key facts and images of the home makes this fast and fun. This is iterative information that gets passed back into Camelot.

#### Focus just on one county

As discussed above, I wanted to focus on the product experience, not data scraping and cleaning.

#### Help the user help themselves

Camelot has built-in coaching to help users refine their searches. It shows what’s limiting a search, what a change would open up, and what your likes have in common.

#### Images and maps matter

You learn a lot about a home from the visuals. I put in some effort to upgrade from simple USGS aerial photos to the Google Street View API. Still very much MVP, but gives a sense of the home to the user

#### Geography driven search

Our search is generally driven by geography. (Lat/Long, addresses, neighborhoods). All users I talked to started with location. 

#### Multi-point search

Within the constraint of geography search, I wanted to leverage the creativity of the LLM and breadth of user prompts. I added multi-point search to allow for queries like “I want a home near a really good grocery store.” Instead of trying to build out a database of all really good grocery stores (and restaurants, and schools, and…), I decided to stay focused on homes and let the LLM translate that search criteria into a set of addresses, and query all of them in one go.

#### Don’t overwhelm the user *or* the LLM

The objective search can return a lot of homes. Running the subjective search on all the results would blow through an LLM usage cap. And, anyways, human users aren’t going to be able to internalize a result that is hundreds of entries long. So ChatGPT researches about a dozen candidates at a time, you react to up to four cards, and the final list is 20 homes. You can always export the full set of objective results, up to 50,000 homes.

#### Build within constraints

There are limits to working within ChatGPT. For example, the “like / pass” cards *have* to come at the top of the LLM’s response. This was burying some of the explanation / coaching. I can’t change the ordering, so I updated the card content to include more of the coaching.

Further, I wanted Camelot to work without a paid plan, so I didn’t build any native ChatGPT skills, and kept all the instructions within Camelot.

*A few more key decisions I made*

| What I saw or asked | What changed |
| --- | --- |
| We need pricing data. Try the last sale plus appreciation | Create an estimated value for nearly every home, with appreciation measured township by township |
| How does this beat ChatGPT’s own search? | The core idea: a baseline dataset, so it can be precise and exhaustive |
| Is the first city we picked really the best one? | Moved from Austin to Chicago for its data, then widened to all of Cook County, because we got the full county for free |
| Homes I’d already seen kept coming back | The server remembers what you’ve seen, liked and passed on in each chat |
| Cards showed homes that might not meet every wish | Users need to trust the search works for them from the first pass. Reordered the flow: research comes before the cards |
| Does refining run a new search? | It does, and asking exposed that a criterion could silently drop out. The server now stops and names what’s missing |

## Three examples

Run these yourself! These are good examples to feel how Camelot works

### The kiln: turning a feeling into facts

> *“A 3-bedroom house near my brother in Logan Square, with somewhere to put a kiln.”*
> 

I haven’t found a listing site with a kiln filter. ChatGPT reads it as a garage and an unfinished basement, and says so, so you can correct it.

| Step | Homes left |
| --- | --- |
| All of Cook County | 1,438,630 |
| Within 2 miles of Logan Square | 54,044 |
| Houses and townhouses | 15,807 |
| 3+ bedrooms | 12,692 |
| Has a garage | 11,118 |
| Unfinished basement | 3,685 |

### The pool: many places in one search

> *“I want to walk to a public pool. Any pool, I’m not picky. 3-bedroom house, under $500,000.”*
> 

“Near a pool” is a multi-location search. ChatGPT looks up the addresses and Camelot measures every home against all of them in one search.

| Step | Homes left |
| --- | --- |
| All of Cook County | 1,438,630 |
| Within half a mile of one of 78 public pools | 168,931 |
| Houses and townhouses | 76,867 |
| 3+ bedrooms | 58,425 |
| Estimated at $500,000 or less | 38,280 |
| *You like the one card with a big yard, and pass on the other three:* lot of 9,000 sq ft or more | 425 |
| *You ask for the matches:* the closest to the home you liked | 20 |

The budget is the last thing the prompt gives us, and 38,280 homes is still far too many. From there, your reactions do the narrowing:

1. **Four cards.** They’re picked to differ in lot size. In my test run, the lots were 3,095, 3,723, 4,375 and 9,066 sq ft.
2. **One like.** Like the 9,066 sq ft lot and pass on the rest, and Camelot spots the split: *“every liked home is 9,000 sq ft or more, and no passed home is.”* ChatGPT asks before making it a rule.
3. **The list.** ChatGPT checks the web for homes that are for sale, then shows 20 likely matches on a map. Or export all 425.

You can also just ask what would narrow it down. From 38,280, two full baths leaves 10,291 and a lot of 5,000 sq ft leaves 7,076. Indoor pools only, for swimming all winter, leaves 15,277.

The 78 are the indoor and outdoor pools in the Chicago Park District’s facilities data, last updated in 2022. In a chat, coverage depends on how many ChatGPT finds. “Walk to” is read as half a mile in a straight line, and “under $500,000” uses our estimated value.

### The sister: I’ll know it when I see it

> *“I can’t describe my dream home, but I’ll know it when I see it. A house within a mile of my sister in Logan Square.”*
> 

Almost no criteria, so the cards do the work. 4,150 houses fit. In my test run, the first four cards were from 1879, 1902, 2011 and 2024. Like the two old ones and pass on the two new ones, and the server notices before you’ve said it:

> *“The liked and passed homes split on year built: every liked home is 1905 or less, and no passed home is.”*
> 

Make that a rule and 2,028 houses are left. Then finish either way: 20 likely matches on a map, or all 2,028 in a spreadsheet.

It’s a guess from a few taps, so ChatGPT asks first. It can spot patterns in lot size, living space, estimated value and year built. It can’t yet see “character” in a photo.

## **Known limits**

- **One county.** The experience carries over to others. The data cleaning doesn’t, because every county publishes differently.
- **No listings feed.** For-sale status depends on what ChatGPT finds through search. This could definitely be improved.
- **Missing records.** 74% of Chicago condos have no bedroom count. They’re counted separately as unknown, not quietly dropped.
- **Rough property values.** Tested against 2026 sales, the typical miss was 10 to 11% for condos and 16 to 17% for houses and small buildings. Good enough to filter by budget, not to price a home.

**How I’d measure success.** None of this is tracked yet.

| Question | Measure |
| --- | --- |
| Does it find homes people want? | Share of searches that end in a like, a list or an export |
| Does refining work? | Like rate in the second round compared with the first |
| Can people trust it? | Share of researched findings whose link supports the claim, checked by hand |
| Is it worth coming back to? | People who return to a search within a week |

## What I’d build next

1. **Strengthen the database.** See which subjective wishes come up most, and what people tap under “What put you off?”, then turn the common ones into real signals. Estimated value is the first I’d improve. Today those answers go to ChatGPT and aren’t saved, so this starts with asking permission to keep them.
2. **Make deep research cheaper.** Validating a long list of homes one web search at a time gets expensive. Beyond a better database, I’d reuse findings between users and test search tools such as Exa, Firecrawl and Perplexity on cost per confirmed home.
3. **Look beyond OpenAI’s models.** The LLM’s part here isn’t that complex: turn a request into criteria, then read web pages. I expect open source models could come close, and I’d test that on a fixed set of requests. The harder problem would be distribution, since ChatGPT is where the users already are.
4. **Add more counties,** once this is “working” in Chicago, starting where public data is strong and people are asking.
5. **Watch the market for you.** Agents that search often for new entries, beyond the standard listing sites, then notify you and help schedule viewings. Buyers told me speed matters once a home is listed. This needs saved searches and accounts first.
