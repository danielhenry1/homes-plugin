-- Sanity checks printed after each run.
.mode box
SELECT count(*) AS homes, count(DISTINCT id) AS unique_ids, count(DISTINCT city) AS cities,
  count(*) FILTER (city = 'Chicago') AS chicago, count(*) FILTER (description IS NULL) AS no_description,
  count(*) FILTER (latitude NOT BETWEEN 41.4 AND 42.2 OR longitude NOT BETWEEN -88.3 AND -87.5) AS outside_county FROM homes;
SELECT home_type, count(*) AS homes, round(100 * avg((bedrooms_total IS NOT NULL)::INT), 1) AS pct_beds,
  round(100 * avg((living_sqft IS NOT NULL)::INT), 1) AS pct_sqft, median(living_sqft) AS median_sqft FROM homes GROUP BY 1 ORDER BY 2 DESC;
SELECT count(*) FILTER (city IS NULL) AS no_city, count(*) FILTER (zip IS NULL) AS no_zip, count(*) FILTER (elementary_school_or_district IS NULL) AS no_school,
  count(*) FILTER (walkability_score IS NULL) AS no_walk, count(*) FILTER (units IS NULL) AS unknown_units, min(year_built) AS oldest, max(year_built) AS newest FROM homes;
