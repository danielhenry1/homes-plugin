#!/usr/bin/env bash
# Usage: data/clean.sh [percent, default 100] [folder holding the raw CSVs, default: the folder above the repo]
# Writes data/homes.parquet (all homes) and data/sample.csv (1,000 random rows). Needs the duckdb command line tool.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
pct="${1:-100}"
raw="$(cd "${2:-$here/../..}" && pwd)"
out="$here/build"
mkdir -p "$out"
rm -f "$out/homes.duckdb"
duckdb "$out/homes.duckdb" -cmd "SET VARIABLE sample_pct = $pct; SET VARIABLE raw_dir = '$raw';" < "$here/clean.sql"
duckdb "$out/homes.duckdb" -c "COPY (SELECT * FROM homes ORDER BY id) TO '$here/homes.parquet' (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL 15);"
duckdb "$out/homes.duckdb" -c "COPY (SELECT * FROM homes ORDER BY hash(id) LIMIT 1000) TO '$here/sample.csv' (HEADER);"
duckdb "$out/homes.duckdb" < "$here/check.sql"
