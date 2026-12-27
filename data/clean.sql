-- Cleans the four raw Cook County Assessor CSVs into one readable row per home.
-- Run through clean.sh. Raw files are only read; owner and mailing names are never loaded.
-- sample_pct (percent of homes kept) and raw_dir are set by clean.sh.

CREATE MACRO num(s) AS try_cast(replace(s, ',', '') AS INTEGER);
CREATE MACRO title(s) AS list_aggregate(list_transform(string_split(lower(trim(s)), ' '),
  w -> CASE WHEN w IN ('n','s','e','w') THEN upper(w) ELSE upper(w[1]) || w[2:] END), 'string_agg', ' ');

CREATE TEMP TABLE bldg AS
SELECT lpad(pin, 14, '0') AS pin,
       lpad(coalesce(proration_key_pin, pin), 14, '0') AS home_key,   -- one house spread over several parcels
       class, num(year_built) AS yr, num(building_sqft) AS sqft, num(land_sqft) AS land,
       num(num_bedrooms) AS beds, num(num_full_baths) AS fb, num(num_half_baths) AS hb,
       num(num_fireplaces) AS fireplaces, num(num_commercial_units) AS shops,
       * EXCLUDE (pin, class)
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Residential_Single*.csv', all_varchar = true, header = true)
WHERE hash(lpad(coalesce(proration_key_pin, pin), 14, '0')) % 10000 < getvariable('sample_pct') * 100;

-- condos: skip parking spaces and common areas; blank or impossible sizes/bedrooms become unknown (NULL)
CREATE TEMP TABLE condo AS
SELECT lpad(pin, 14, '0') AS pin, num(year_built) AS yr,
  CASE WHEN num(unit_sf) BETWEEN 250 AND 10000 AND NOT placeholder THEN num(unit_sf) END AS sqft,
  CASE WHEN num(num_bedrooms) BETWEEN 0 AND 6 AND NOT placeholder THEN num(num_bedrooms) END AS beds,
  CASE WHEN num(num_full_baths) BETWEEN 1 AND 7 AND NOT placeholder THEN num(num_full_baths) END AS fb,
  CASE WHEN num(num_half_baths) BETWEEN 0 AND 5 AND NOT placeholder THEN num(num_half_baths) END AS hb
FROM (SELECT *, coalesce(num(num_bedrooms) >= 8, false) AS placeholder   -- whole buildings entered as one unit
      FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Residential_Condominium*.csv', all_varchar = true, header = true))
WHERE is_parking_space = 'false' AND is_common_area = 'false' AND coalesce(cdu, '') <> 'GR'
  AND hash(lpad(pin, 14, '0')) % 10000 < getvariable('sample_pct') * 100;

CREATE TEMP TABLE place AS
SELECT lpad(pin, 14, '0') AS pin, latitude::DOUBLE AS lat, longitude::DOUBLE AS lon, trim(zip_code) AS zip,
       chicago_community_area_name AS area,
       regexp_replace(municipality_name, '^(CITY|VILLAGE|TOWN) OF ', '') AS muni, ward_num::INT AS ward,
       school_elementary_district_name AS elem, school_secondary_district_name AS high,
       cmap_walkability_total_score::DOUBLE AS walk, airport_noise_dnl::DOUBLE AS dnl, flood_fema_sfha = 'true' AS flood
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Parcel_Universe*.csv', all_varchar = true, header = true)
WHERE latitude IS NOT NULL AND lpad(pin, 14, '0') IN (SELECT pin FROM bldg UNION SELECT pin FROM condo);

CREATE TEMP TABLE addr AS
SELECT lpad(pin, 14, '0') AS pin, trim(property_address) AS address, upper(trim(property_city)) AS mail_city, left(trim(property_zip), 5) AS mail_zip
FROM read_csv(getvariable('raw_dir') || '/Assessor_-_Parcel_Addresses*.csv', all_varchar = true, header = true)
WHERE lpad(pin, 14, '0') IN (SELECT pin FROM bldg UNION SELECT pin FROM condo);

-- one row per home: the largest building is the home, others (coach houses) are counted
CREATE TEMP TABLE one AS
WITH lots AS (SELECT home_key, sum(l) AS lot FROM (SELECT home_key, pin, max(land) l FROM bldg GROUP BY ALL) GROUP BY 1),
     cnt  AS (SELECT home_key, count(DISTINCT card_num) - 1 AS extra FROM bldg GROUP BY 1)
SELECT b.*, lots.lot, cnt.extra FROM bldg b JOIN lots USING (home_key) JOIN cnt USING (home_key)
QUALIFY row_number() OVER (PARTITION BY home_key ORDER BY sqft DESC, (pin = home_key) DESC, pin, card_num) = 1;

CREATE TEMP TABLE merged AS
SELECT o.pin, class IN ('211','212') AS multi, false AS is_condo, class, type_of_residence AS story,
  CASE num_apartments WHEN 'Two' THEN 2 WHEN 'Three' THEN 3 WHEN 'Four' THEN 4 WHEN 'Five' THEN 5 WHEN 'Six' THEN 6 END AS units_raw,
  beds, fb, greatest(hb, 0) AS hb, sqft, lot, yr, ext_wall_material AS wall, basement_type, basement_finish,
  try_cast(regexp_extract(garage_size, '^[\d.]+') AS DOUBLE) AS garage,
  central_air = 'Central A/C' AS central_air, central_heating AS heating, fireplaces, extra
FROM one o
WHERE class IN ('202','203','204','205','206','207','208','209','210','211','212','234','278','295')
  AND sqft BETWEEN 400 AND 15000 AND beds BETWEEN 1 AND 24 AND fb >= 1
UNION ALL BY NAME
SELECT pin, false AS multi, true AS is_condo, beds, fb, hb, sqft, yr FROM condo;

CREATE TABLE homes AS
WITH k AS (
  SELECT m.*, p.* EXCLUDE (pin), a.address, a.mail_zip,
    CASE WHEN area IS NOT NULL THEN 'CHICAGO' WHEN muni IS NULL OR muni = 'UNINCORPORATED'
      THEN CASE WHEN mail_city IN ('UNKNOWN','UNIC') THEN NULL ELSE mail_city END ELSE muni END AS town,
    CASE WHEN multi THEN units_raw ELSE 1 END AS units,
    CASE WHEN is_condo THEN 'Condo' WHEN class = '212' THEN 'Mixed-use building (shop plus apartments)'
         WHEN class = '211' THEN coalesce(CASE units_raw WHEN 2 THEN 'Two-flat' WHEN 3 THEN 'Three-flat' ELSE units_raw || '-unit apartment building' END, 'Small apartment building')
         WHEN class IN ('210','295') THEN 'Townhouse or row house' WHEN class = '234' THEN 'Split-level house'
         WHEN story = '3 Story +' THEN 'House with 3 or more stories'
         WHEN story IS NULL OR story = 'Split Level' THEN 'House' ELSE replace(story, ' Story', '-story') || ' house' END AS home_type,
    CASE wall WHEN 'Masonry' THEN 'Brick or stone' WHEN 'Frame' THEN 'Wood frame' WHEN 'Frame + Masonry' THEN 'Wood frame and brick' ELSE wall END AS exterior,
    CASE basement_type WHEN 'Crawl' THEN 'Crawl space' WHEN 'Slab' THEN 'None (slab)' ELSE basement_type
      || CASE basement_finish WHEN 'Apartment' THEN ', apartment' WHEN 'Formal Rec Room' THEN ', finished' WHEN 'Unfinished' THEN ', unfinished' ELSE '' END END AS basement
  FROM merged m JOIN place p USING (pin) JOIN addr a USING (pin)
  WHERE regexp_matches(a.address, '^[1-9]\d* ')
), t AS (
  SELECT *, CASE WHEN area IS NOT NULL THEN title(area) || ', Chicago' ELSE coalesce(title(town), 'unincorporated Cook County') END AS spot,
    CASE WHEN beds = 0 THEN 'Studio' WHEN beds IS NOT NULL THEN beds || ' bedroom' || if(beds = 1, '', 's') END AS bed_t,
    fb || ' full bath' || if(fb = 1, '', 's') || CASE WHEN hb > 0 THEN ' plus ' || hb || ' half bath' || if(hb = 1, '', 's') ELSE '' END AS bath_t
  FROM k
)
SELECT pin AS id, title(address) AS address, title(town) AS city, coalesce(nullif(zip, ''), nullif(mail_zip, '')) AS zip, title(area) AS chicago_neighborhood, ward AS chicago_ward,
  round(lat, 6) AS latitude, round(lon, 6) AS longitude, home_type, units,
  beds AS bedrooms_total, fb AS full_baths_total, hb AS half_baths_total, sqft AS living_sqft, lot AS lot_sqft, yr AS year_built,
  exterior, basement, garage AS garage_cars, central_air, heating, fireplaces, extra AS extra_buildings,
  CASE WHEN elem LIKE 'CPS ELEMENTARY - %' THEN title(replace(elem, 'CPS ELEMENTARY - ', '')) ELSE title(elem) END AS elementary_school_or_district,
  CASE WHEN high LIKE 'CPS SECONDARY - %' THEN regexp_replace(title(replace(high, 'CPS SECONDARY - ', '')), ' Hs$', ' HS') ELSE title(high) END AS high_school_or_district,
  walk AS walkability_score, round(dnl, 1) AS airport_noise_db, flood AS in_flood_zone,
  home_type || ' in ' || spot || coalesce(', built ' || yr, '') || '. '
    || CASE WHEN bed_t IS NOT NULL AND bath_t IS NOT NULL THEN bed_t || ' and ' || bath_t WHEN bed_t IS NOT NULL THEN bed_t || ', baths not recorded'
            WHEN bath_t IS NOT NULL THEN bath_t || ', bedrooms not recorded' ELSE 'Bedrooms and baths not recorded' END
    || if(multi, ' across the whole building', '')
    || coalesce(', about ' || format('{:,}', sqft) || ' sq ft', ', size not recorded')
    || coalesce(' on a ' || format('{:,}', lot) || ' sq ft lot', '') || '.'
    || coalesce(' ' || exterior || ' exterior.', '')
    || CASE WHEN garage > 0 THEN ' ' || regexp_replace(garage::VARCHAR, '\.0$', '') || '-car garage.' WHEN garage = 0 THEN ' No garage.' ELSE '' END
    || if(coalesce(extra, 0) > 0, ' Has a second building on the lot.', '') AS description
FROM t;

