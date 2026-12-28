#!/usr/bin/env bash
# Starts Nespresso and a temporary public address for ChatGPT. Ctrl+C stops both.
set -euo pipefail
cd "$(dirname "$0")"
port="${PORT:-8790}"
[ -d node_modules ] || npm install
[ -s data/build/homes.sqlite ] || data/sqlite.sh
log="$(mktemp)"
trap 'kill $(jobs -p) 2>/dev/null; rm -f "$log"' EXIT
PORT="$port" npm start &
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$port" >"$log" 2>&1 &
for _ in $(seq 60); do
  url="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" | head -1 || true)"
  [ -n "$url" ] && break
  sleep 0.5
done
[ -n "${url:-}" ] || { echo "No public address yet. cloudflared said:"; tail -5 "$log"; exit 1; }
printf '\nServer URL for ChatGPT:\n\n  %s/mcp\n\nKeep this window open and the laptop awake. The address changes each time this starts.\n\n' "$url"
wait
