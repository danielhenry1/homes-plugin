.mode box
SELECT count(*) AS homes, count(DISTINCT id) AS unique_ids, count(estimated_value) AS with_estimate, count(last_sale_price) AS with_sale,
  count(*) FILTER (estimate_from = 'last sale') AS from_sale, median(estimated_value) AS median_estimate FROM valued;
-- how close the method gets on 2026 sales it was not shown
SELECT CASE WHEN condo THEN 'Condos' ELSE 'Houses' END AS kind, had_sale, count(*) AS sales,
  round(100 * median(abs(guess / actual - 1)), 1) AS typical_miss_pct, round(100 * median(guess / actual - 1), 1) AS lean_pct,
  round(100 * avg((abs(guess / actual - 1) <= 0.2)::INT), 0) AS within_20_pct,
  round(100 * median(abs(county_value / actual - 1)), 1) AS county_value_alone_miss_pct FROM backtest GROUP BY 1, 2 ORDER BY 1, 2;
SELECT coalesce(chicago_neighborhood, city) AS area, median(estimated_value) AS median_estimate, count(*) AS homes FROM valued
WHERE home_type <> 'Condo' AND coalesce(chicago_neighborhood, city) IN ('Logan Square', 'Lincoln Park', 'Oak Park', 'Winnetka', 'Harvey', 'Englewood', 'Austin') GROUP BY 1 ORDER BY 2 DESC;
SELECT count(*) FILTER (block_value_rank = 1 AND block_homes >= 5) AS lowest_on_block, max(block_homes) AS biggest_block, median(block_homes) AS typical_block FROM valued;
