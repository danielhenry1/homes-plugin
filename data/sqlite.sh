#!/usr/bin/env bash
# Turns data/homes.parquet into data/build/homes.sqlite, the file the server reads. Needs duckdb and sqlite3.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/build"; mkdir -p "$out"
rm -f "$out/homes.new.sqlite" "$out/homes.csv"
duckdb -c "COPY (SELECT * REPLACE (central_air::INT AS central_air, in_flood_zone::INT AS in_flood_zone) FROM '$here/homes.parquet') TO '$out/homes.csv' (HEADER false, NULLSTR '\\N');"
cols=$(duckdb -noheader -list -c "SELECT string_agg(column_name || CASE WHEN column_type = 'VARCHAR' THEN ' TEXT' WHEN column_type = 'DOUBLE' THEN ' REAL' ELSE ' INTEGER' END, ', ') FROM (DESCRIBE FROM '$here/homes.parquet')")
nulls=$(duckdb -noheader -list -c "SELECT string_agg(column_name || ' = nullif(' || column_name || ', ''\\N'')', ', ') FROM (DESCRIBE FROM '$here/homes.parquet')")
# one row per street number, so the server can place addresses that aren't homes, such as a shop, from the homes next to it
duckdb -c "COPY (SELECT num, street, city, zip, avg(latitude), avg(longitude) FROM (SELECT try_cast(split_part(address, ' ', 1) AS INT) AS num, regexp_replace(regexp_replace(address, '^\\S+ ', ''), '^(.* (St|Ave|Blvd|Rd|Dr|Ct|Pl|Ln|Ter|Pkwy|Pky|Cir|Way|Trl|Hwy|Sq|Plz|Pt|Walk)) .*\$', '\\1').regexp_replace(' Pky$', ' Pkwy') AS street, * EXCLUDE (address) FROM '$here/homes.parquet') WHERE num IS NOT NULL GROUP BY ALL) TO '$out/streets.csv' (HEADER false);"
sqlite3 "$out/homes.new.sqlite" <<SQL
CREATE TABLE homes ($cols);
.mode csv
.import '$out/homes.csv' homes
UPDATE homes SET $nulls;
CREATE UNIQUE INDEX homes_id ON homes(id);
CREATE INDEX homes_place ON homes(latitude, longitude);
CREATE INDEX homes_address ON homes(address COLLATE NOCASE);
CREATE TABLE places AS
  SELECT chicago_neighborhood AS place, 'Chicago neighborhood' AS kind, count(*) AS homes, avg(latitude) AS latitude, avg(longitude) AS longitude FROM homes WHERE chicago_neighborhood IS NOT NULL GROUP BY 1
  UNION ALL SELECT city, 'City or suburb', count(*), avg(latitude), avg(longitude) FROM homes WHERE city IS NOT NULL GROUP BY 1
  UNION ALL SELECT zip, 'ZIP code', count(*), avg(latitude), avg(longitude) FROM homes WHERE length(zip) = 5 GROUP BY 1 HAVING count(*) > 50;
CREATE TABLE streets (num INTEGER, street TEXT, city TEXT, zip TEXT, latitude REAL, longitude REAL);
.import '$out/streets.csv' streets
CREATE INDEX streets_street ON streets(street COLLATE NOCASE, num);
ANALYZE;
VACUUM;
SQL
rm "$out/homes.csv" "$out/streets.csv"
mv "$out/homes.new.sqlite" "$out/homes.sqlite"
sqlite3 "$out/homes.sqlite" "SELECT count(*) || ' homes, ' || count(estimated_value) || ' with an estimated value' FROM homes;"
