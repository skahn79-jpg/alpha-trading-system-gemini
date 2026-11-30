#!/bin/bash
# Weekday morning briefing runner for Mac launchd.
# 07:55 healthcheck, 08:00 generate+push, 08:10 and 08:25 retries.
# After the final retry fails, send one line: 오늘 브리핑 실패.
# Alerts only. This script never places an order.

set -u

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

BASE="${BRIEFING_BASE_URL:-http://127.0.0.1:${PORT:-3001}}"
STATE_DIR="${BRIEFING_STATE_DIR:-$HOME/Library/Logs/alpha-morning-briefing}"
mkdir -p "$STATE_DIR"
STATE_FILE="$STATE_DIR/state.json"
SLOT_JS="$ROOT/scripts/morning-briefing/decide-slot.js"

healthcheck() {
  if curl -fsS --max-time 8 "$BASE/api/health" >/dev/null 2>&1; then
    echo "헬스체크 성공"
    return 0
  fi
  if [[ -n "${BRIEFING_SERVER_START_CMD:-}" ]]; then
    bash -lc "$BRIEFING_SERVER_START_CMD" >/dev/null 2>&1 &
    local i
    for i in 1 2 3 4 5; do
      sleep 3
      if curl -fsS --max-time 8 "$BASE/api/health" >/dev/null 2>&1; then
        echo "헬스체크 성공"
        return 0
      fi
    done
  fi
  echo "헬스체크 실패"
  return 1
}

post_briefing() {
  curl -sS --max-time 120 -X POST "$BASE/api/alerts/briefing/morning" \
    -H "Content-Type: application/json" \
    -H "X-App-Key: ${APP_API_KEY:-}" \
    -H "X-Briefing-Secret: ${ALERT_CHECK_SECRET:-${BRIEFING_TRIGGER_SECRET:-}}" \
    --data "$1"
}

briefing_ok() {
  node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      try {
        const body = JSON.parse(raw);
        const push = body.push || {};
        const closed = push.skipped === "market_closed";
        const delivered = body.ok === true && (push.ok === true || closed || push.skipped === "not_requested");
        if (!delivered) process.exit(1);
        process.stdout.write(body.marketClosed ? "휴장 생략\n" : "브리핑 저장\n");
      } catch {
        process.exit(1);
      }
    });
  '
}

SLOT="$(node "$SLOT_JS" --state "$STATE_FILE")"
ACTION="$(printf '%s\n' "$SLOT" | sed -n 's/^action=//p')"

case "$ACTION" in
  skip|noop)
    echo "슬롯 생략: $ACTION"
    exit 0
    ;;
  healthcheck)
    healthcheck
    exit $?
    ;;
  run|retry|retry_final)
    healthcheck || true
    RESP="$(post_briefing '{"push":true,"force":false}')" || RESP=""
    if printf '%s' "$RESP" | briefing_ok; then
      node "$SLOT_JS" --state "$STATE_FILE" --mark ok >/dev/null
      exit 0
    fi
    echo "브리핑 생성 실패"
    node "$SLOT_JS" --state "$STATE_FILE" --mark attempt >/dev/null
    if [[ "$ACTION" == "retry_final" ]]; then
      post_briefing '{"failureNotice":true}' >/dev/null || true
      node "$SLOT_JS" --state "$STATE_FILE" --mark failure >/dev/null
      echo "오늘 브리핑 실패"
      exit 1
    fi
    exit 1
    ;;
  *)
    echo "알 수 없는 슬롯"
    exit 0
    ;;
esac
