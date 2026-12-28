# Cook County homes data

One row per home, 1,438,630 homes: 1,067,924 houses and small buildings, and 370,706 condos.

| File | What it is |
|---|---|
| `homes.parquet` | Every home, all columns |
| `sample.csv` | 1,000 random rows, readable on GitHub |
| `clean.sh` | Runs everything: `data/clean.sh`, or `data/clean.sh 1` for a 1% test |
| `clean.sql` | The joins and cleaning rules |
| `check.sql` | Sanity checks printed after each run |
| `values.sh`, `values.sql` | Downloads county values and sales, then adds the value columns |
| `values_check.sql` | Tests the estimates against 2026 sales |
| `sqlite.sh` | Turns `homes.parquet` into the SQLite file the server reads |

## Rebuild

Needs [DuckDB](https://duckdb.org). Export these four files from the [Cook County data portal](https://datacatalog.cookcountyil.gov) as CSV into the folder above the repo:

- Assessor - Residential Single and Multi-Family Improvement Characteristics
- Assessor - Residential Condominium Unit Characteristics
- Assessor - Parcel Addresses
- Assessor - Parcel Universe (Current)

The raw files are not in the repo. Run `clean.sh`, then `values.sh`, then `sqlite.sh`.

## How it is cleaned

- Files join on the 14-digit parcel number (`id`).
- A house spread over several parcels becomes one row. With several buildings on one parcel, the largest is the home and the rest are counted in `extra_buildings`.
- Parking spaces, common areas, tax-exempt buildings, records without a usable address or location, and implausible house sizes are dropped.
- Implausible condo sizes and bedroom counts become blank.
- Owner, buyer, seller and mailing names are never loaded.

## How values are estimated

`county_value` is the county's 2025 assessment times 10, because homes are assessed at 10% of market value. `estimated_value` goes further:

1. For each township and year, take the middle ratio of sale price to county value. That shows how prices moved there, with condos and houses kept apart.
2. If the home sold since 2012, take its last sale price and move it forward by its township's change since then.
3. If it didn't, or the result is far from the county's figure (often a teardown or gut rehab), use the county value times the township's current ratio.

Tested on 2026 sales using only sales through 2025. County values are the 2025 ones.

| | Sales tested | Typical miss | Within 20% | County value alone |
|---|---|---|---|---|
| Condos, sold before | 9,253 | 10.3% | 78% | 21.6% |
| Condos, no earlier sale | 5,429 | 10.7% | 77% | 17.8% |
| Houses, sold before | 14,142 | 16.7% | 56% | 29.5% |
| Houses, no earlier sale | 15,612 | 15.7% | 60% | 23.1% |

Homes with an earlier sale come out low, by 6% for condos and 10% for houses. `houses` includes two-flats and small buildings.

`block_value_rank` ranks houses and small buildings by estimated value within the same street and hundred-block, lowest first. Condos are left out.

## Know before searching

- **Blank means unknown.** 173,300 condos have no bedroom count, 161,079 of them in Chicago (74% of Chicago condos).
- `bedrooms_total` and the bath totals cover the whole building for two-flats and larger. Check `units`.
- The county fills missing house bath counts with 1.
- Suburbs show the school district; Chicago shows the assigned school.
- `walkability_score` is the regional planning agency's score, not Walk Score, and can be negative.
- Not included: listing status, interior condition, apartment buildings with more than six units.
