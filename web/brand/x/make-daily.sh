#!/usr/bin/env bash
# Daily X data card: pulls live numbers from pinnedca.xyz and renders x/daily-YYYY-MM-DD.png
# Usage (Git Bash, from anywhere):  bash trueca/web/brand/x/make-daily.sh
set -euo pipefail
X="$(cd "$(dirname "$0")" && pwd)"; WEB="$(cd "$X/../.." && pwd)"
API=https://pinnedca.xyz
DAY=$(date -u +%Y-%m-%d)
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"

curl -s -m 20 "$API/api/recent?limit=12" > "$X/recent.json"
curl -s -m 20 "$API/api/activity" > "$X/.activity.json"
curl -s -m 20 "$API/api/collisions?hours=24&limit=8" > "$X/.collisions.json"
node -e '
const fs=require("fs"),x=process.argv[1],day=process.argv[2];
const a=JSON.parse(fs.readFileSync(x+"/.activity.json"));
let c=JSON.parse(fs.readFileSync(x+"/.collisions.json")); c=Array.isArray(c)?c:(c.items||c.list||[]);
const d={date:new Date(day).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric"}).toUpperCase(),
  launches24h:a.launches24h,copies24h:a.copies24h,
  top:c.slice(0,3).map(t=>({ticker:t.ticker,contracts:t.contracts,official:t.official||null}))};
fs.writeFileSync(x+"/daily.json",JSON.stringify(d,null,1)); console.log(JSON.stringify(d));
' "$X" "$DAY"
rm -f "$X/.activity.json" "$X/.collisions.json"

cd "$WEB"
python -m http.server 8977 --bind 127.0.0.1 >/dev/null 2>&1 & SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
sleep 2
OUT="$(cygpath -w "$X")\\daily-$DAY.png"
"$EDGE" --headless=new --disable-gpu --hide-scrollbars --force-prefers-reduced-motion --force-device-scale-factor=1 \
  --window-size=1600,900 --virtual-time-budget=5000 --screenshot="$OUT" http://127.0.0.1:8977/brand/x-daily.html 2>&1 | grep written
