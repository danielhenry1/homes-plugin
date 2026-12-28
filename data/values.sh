#!/usr/bin/env bash
# Usage: data/values.sh [folder holding the raw CSVs, default: the folder above the repo]
# Downloads the two county value files if missing, then adds value columns to data/homes.parquet and data/sample.csv.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
raw="$(cd "${1:-$here/../..}" && pwd)"
portal=https://datacatalog.cookcountyil.gov/resource
fetch() { [ -s "$raw/$1" ] || { curl -sf -G "$portal/$2.csv" --data-urlencode "\$select=$3" --data-urlencode "\$where=$4" --data-urlencode '$limit=5000000' -o "$raw/$1.part" && mv "$raw/$1.part" "$raw/$1"; }; }
fetch Assessor_-_Assessed_Values_2025.csv uzyt-m557 'pin,year,class,nbhd,mailed_tot,certified_tot,board_tot' 'year=2025 AND class like "2%"' &
fetch Assessor_-_Parcel_Sales_2012_on.csv wvhk-k5uv 'pin,sale_date,sale_price,class,nbhd,township_code,is_multisale,num_parcels_sale,deed_type,sale_filter_same_sale_within_365,sale_filter_less_than_10k,sale_filter_deed_type' 'sale_date >= "2012-01-01"' &
wait
db="$here/build/homes.duckdb"
[ -s "$db" ] || { echo "Run data/clean.sh first"; exit 1; }
duckdb "$db" -c "DROP TABLE IF EXISTS valued; DROP TABLE IF EXISTS backtest;"
duckdb "$db" -cmd "SET VARIABLE raw_dir = '$raw';" < "$here/values.sql"
duckdb "$db" -c "COPY (SELECT * FROM valued ORDER BY id) TO '$here/homes.parquet' (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL 15);" \
  -c "COPY (SELECT * FROM valued ORDER BY hash(id) LIMIT 1000) TO '$here/sample.csv' (HEADER);"
duckdb "$db" < "$here/values_check.sql"
