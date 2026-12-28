-- Adds value columns to the homes: county assessed value, last sale, a rough estimate, and value rank on the block.
-- Run through values.sh, after clean.sh. Buyer and seller names are never downloaded.
--
-- How the estimate works:
--   1. In each township and year, compare what homes sold for with what the county says they are worth now.
--      The middle ratio shows how that area's prices have moved, without being skewed by which homes happened to sell.
--   2. Home with a usable sale:  last sale price x (area ratio now / area ratio in the sale year)
--   3. No usable sale, or one that disagrees wildly with the county (likely a teardown, gut rehab or partial sale):
--      county value x area ratio now
CREATE TEMP TABLE keys AS   -- a house can span several parcels: add their values together
SELECT DISTINCT lpad(pin, 14, '0') AS pin, lpad(coalesce(proration_key_pin, pin), 14, '0') AS home_key
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Residential_Single*.csv', all_varchar = true, header = true);

CREATE TEMP TABLE assessed AS   -- homes are assessed at 10% of market value; latest stage available wins
SELECT lpad(pin, 14, '0') AS pin, nbhd[1:2] AS township,
  10 * coalesce(nullif(board_tot::DOUBLE, 0), nullif(certified_tot::DOUBLE, 0), nullif(mailed_tot::DOUBLE, 0)) AS county_value
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Assessed_Values_2025.csv', all_varchar = true, header = true);

CREATE TEMP TABLE worth AS
WITH by_key AS (SELECT coalesce(k.home_key, a.pin) AS home_key, sum(county_value) AS county_value, any_value(township) AS township
                FROM assessed a LEFT JOIN keys k USING (pin) GROUP BY 1)
SELECT h.id, b.township, b.county_value
FROM homes h LEFT JOIN keys k ON k.pin = h.id JOIN by_key b ON b.home_key = coalesce(k.home_key, h.id)
WHERE b.county_value >= 10000;

CREATE TEMP TABLE sales AS
SELECT lpad(pin, 14, '0') AS id, sale_date::TIMESTAMP::DATE AS sold, year(sale_date::TIMESTAMP) AS yr, sale_price::DOUBLE AS price
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Parcel_Sales_2012_on.csv', all_varchar = true, header = true)
WHERE is_multisale = 'false' AND sale_filter_same_sale_within_365 = 'false' AND sale_filter_less_than_10k = 'false'
  AND sale_filter_deed_type = 'false' AND sale_price::DOUBLE >= 20000;

CREATE TEMP TABLE pairs AS
SELECT s.*, w.township, w.county_value, h.home_type = 'Condo' AS condo, s.price / w.county_value AS ratio
FROM sales s JOIN worth w USING (id) JOIN homes h USING (id);

CREATE TEMP TABLE area AS   -- condos and houses move differently; thin groups fall back to the whole county
WITH county AS (SELECT condo, yr, median(ratio) AS r FROM pairs GROUP BY ALL),
     town AS (SELECT township, condo, yr, median(ratio) AS r, count(*) AS n FROM pairs GROUP BY ALL),
     every AS (SELECT DISTINCT township FROM worth)
SELECT e.township, c.condo, c.yr, CASE WHEN t.n >= 40 THEN t.r ELSE c.r END AS r
FROM every e CROSS JOIN county c LEFT JOIN town t ON t.township = e.township AND t.condo = c.condo AND t.yr = c.yr;

CREATE OR REPLACE TEMP MACRO estimate(price, r_then, r_now, county_value) AS
  CASE WHEN price IS NOT NULL AND price * r_now / r_then BETWEEN 0.6 * county_value * r_now AND 1.7 * county_value * r_now
       THEN price * r_now / r_then ELSE county_value * r_now END;

-- Honesty check: guess 2026 sales using only what was known at the end of 2025
CREATE TABLE backtest AS
WITH t AS (SELECT id, max_by(price, sold) AS actual, any_value(county_value) AS county_value, any_value(township) AS township, any_value(condo) AS condo
           FROM pairs WHERE yr = 2026 GROUP BY id),
     p AS (SELECT id, max_by(price, sold) AS price, max(yr) AS yr FROM pairs WHERE yr <= 2025 GROUP BY id)
SELECT t.id, t.condo, t.actual, p.price IS NOT NULL AS had_sale, t.county_value, p.price AS earlier_price,
  estimate(p.price, th.r, nw.r, t.county_value) AS guess
FROM t LEFT JOIN p USING (id)
JOIN area nw ON nw.township = t.township AND nw.condo = t.condo AND nw.yr = 2025
LEFT JOIN area th ON th.township = t.township AND th.condo = t.condo AND th.yr = p.yr;

CREATE TABLE valued AS
WITH last AS (SELECT id, max_by(price, sold) AS price, max(sold) AS sold FROM pairs GROUP BY id),
e AS (
  SELECT h.*, w.county_value, l.price, l.sold, estimate(l.price, th.r, nw.r, w.county_value) AS est,
    l.price * nw.r / th.r AS from_sale,
    regexp_extract(h.address, '^(\d+)', 1)::BIGINT // 100 || ' ' || regexp_extract(h.address, '^\d+ (.*)$', 1) || '|' || coalesce(h.city, '') AS block
  FROM homes h LEFT JOIN worth w USING (id) LEFT JOIN last l USING (id)
  LEFT JOIN area nw ON nw.township = w.township AND nw.condo = (h.home_type = 'Condo') AND nw.yr = 2026
  LEFT JOIN area th ON th.township = w.township AND th.condo = (h.home_type = 'Condo') AND th.yr = year(l.sold)
)
SELECT * EXCLUDE (county_value, price, sold, est, from_sale, block),
  round(county_value)::INTEGER AS county_value, round(price)::INTEGER AS last_sale_price, sold AS last_sale_date,
  (round(est / 1000) * 1000)::INTEGER AS estimated_value,
  CASE WHEN est IS NULL THEN NULL WHEN est = from_sale THEN 'last sale' ELSE 'county assessment' END AS estimate_from,
  -- blocks compare houses and small buildings only; condo units are left out
  CASE WHEN home_type <> 'Condo' AND est IS NOT NULL THEN rank() OVER (PARTITION BY block, home_type = 'Condo' ORDER BY est) END AS block_value_rank,
  CASE WHEN home_type <> 'Condo' THEN count(est) OVER (PARTITION BY block, home_type = 'Condo') END AS block_homes
FROM e;
