# Cook County homes data

One row per home, 1,438,630 homes: 1,067,924 houses and small buildings, and 370,706 condos.

| File | What it is |
|---|---|
| `homes.parquet` | Every home, all columns |
| `sample.csv` | 1,000 random rows, readable on GitHub |
| `clean.sh` | Runs everything: `data/clean.sh`, or `data/clean.sh 1` for a 1% test |
| `clean.sql` | The joins and cleaning rules |
| `check.sql` | Sanity checks printed after each run |

## Rebuild

Needs [DuckDB](https://duckdb.org). Export these four files from the [Cook County data portal](https://datacatalog.cookcountyil.gov) as CSV into the folder above the repo:

- Assessor - Residential Single and Multi-Family Improvement Characteristics
- Assessor - Residential Condominium Unit Characteristics
- Assessor - Parcel Addresses
- Assessor - Parcel Universe (Current)

The raw files are not in the repo.

## How it is cleaned

- Files join on the 14-digit parcel number (`id`).
- A house spread over several parcels becomes one row. With several buildings on one parcel, the largest is the home and the rest are counted in `extra_buildings`.
- Parking spaces, common areas, tax-exempt buildings, records without a usable address or location, and implausible house sizes are dropped.
- Implausible condo sizes and bedroom counts become blank.
- Owner and mailing names are never loaded.

## Know before searching

- **Blank means unknown.** 173,300 condos have no bedroom count, 161,079 of them in Chicago (74% of Chicago condos).
- `bedrooms_total` and the bath totals cover the whole building for two-flats and larger. Check `units`.
- The county fills missing house bath counts with 1.
- Suburbs show the school district; Chicago shows the assigned school.
- `walkability_score` is the regional planning agency's score, not Walk Score, and can be negative.
- Not included: price, listing status, interior condition, apartment buildings with more than six units.
