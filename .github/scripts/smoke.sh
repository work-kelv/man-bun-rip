#!/usr/bin/env bash
# CI check of a built app.   smoke.sh <app executable> <basic|advanced>
# Starts it in --server mode, checks the bundled tools, YouTube search and (Advanced) a real stem split.
set -euo pipefail
BIN="$1"; EDITION="$2"
LOG="$(mktemp)"
"$BIN" --server > "$LOG" 2>&1 &
PID=$!
stop() { kill "$PID" 2>/dev/null || true; sleep 2; }
trap stop EXIT

URL=""
for i in $(seq 1 90); do
  URL=$(grep -o 'http://127.0.0.1:[0-9]*/' "$LOG" | head -n1 || true)
  [ -n "$URL" ] && break
  sleep 1
done
cat "$LOG"
[ -n "$URL" ] || { echo "App did not start"; exit 1; }

curl -fsS "${URL}api/health" | tee health.json; echo
grep -q '"ffmpeg": *"[^"]' health.json || { echo "Bundled ffmpeg missing"; exit 1; }
grep -q '"deno": *"[^"]' health.json || { echo "Bundled deno missing"; exit 1; }
grep -q "\"edition\": *\"$EDITION\"" health.json || { echo "Wrong edition"; exit 1; }
curl -fsS "${URL}api/search?q=vulfpeck%20dean%20town" | head -c 300; echo
curl -fsS -o /dev/null "${URL}static/img/bassist-cutout.png"
curl -fsS "${URL}api/studio/status" | tee status.json; echo
[ "$EDITION" = basic ] && { grep -q '"available": *false' status.json; echo "OK (basic)"; exit 0; }
grep -q '"available": *true' status.json || { echo "Stem Studio unavailable"; exit 1; }

# A real split of a 20 s test tone (downloads the model the first time).
WAV="$RUNNER_TEMP/test.wav"
command -v cygpath >/dev/null && WAV="$(cygpath -m "$WAV")"
FFMPEG=$(python -c "import json; print(json.load(open('health.json'))['ffmpeg'])")
"$FFMPEG" -v error -y -f lavfi -i "sine=frequency=110:duration=20" -ac 2 -ar 44100 "$WAV"
ID=$(curl -fsS -X POST "${URL}api/stems" -H "Content-Type: application/json" \
  -d "{\"path\": \"$WAV\", \"title\": \"CI test\"}" | python -c "import json,sys; print(json.load(sys.stdin)['id'])")
STATUS=queued
for i in $(seq 1 120); do
  STATUS=$(curl -fsS "${URL}api/stems/$ID" | python -c "import json,sys; print(json.load(sys.stdin)['status'])")
  if [ "$STATUS" = done ] || [ "$STATUS" = error ]; then break; fi
  sleep 5
done
curl -fsS "${URL}api/stems/$ID" | head -c 600; echo
for d in "$HOME/Library/Application Support/Man Bun Rip" "${APPDATA:-/nonexistent}/Man Bun Rip"; do
  tail -n 30 "$d/Stem Studio/$ID/worker.log" 2>/dev/null || true
done
echo "--- app log"; cat "$LOG"
[ "$STATUS" = done ] || { echo "Split failed: $STATUS"; exit 1; }
echo "OK (advanced, split done)"
