# 평일 08:00 KST 아침 브리핑 스케줄러

알림 전용입니다. 이 스크립트는 주문을 내지 않습니다. Apple Watch 전용 앱은 없고, iPhone으로 보낸 APNs가 잠금 화면에서 페어링된 워치로 미러링됩니다.

## 시각

| 시각 | 동작 |
|---|---|
| 07:55 | `GET /api/health`. 실패하고 `BRIEFING_SERVER_START_CMD`가 있으면 그 명령으로 서버를 깨운 뒤 다시 확인합니다. |
| 08:00 | `POST /api/alerts/briefing/morning`으로 브리핑을 만들고 푸시합니다. |
| 08:10 | 08:00이 실패했을 때만 1차 재시도 |
| 08:25 | 아직 실패면 2차 재시도. 그것도 실패하면 `오늘 브리핑 실패` 한 줄만 푸시합니다. |

주말에는 건너뜁니다. 평일 휴장은 `BRIEFING_CLOSED_DATES=YYYY-MM-DD,...`에 넣은 날짜만 휴장으로 처리합니다. 거래소 휴장 달력이 없으면 평일을 휴장으로 추정하지 않습니다.

## Mac launchd

1. 서버가 `http://127.0.0.1:3001`에서 떠 있는지 확인합니다. 다른 주소면 plist의 `BRIEFING_BASE_URL`을 바꿉니다.
2. `.env`에 `APP_API_KEY`와 `ALERT_CHECK_SECRET`을 넣습니다. 값은 plist에 적지 않습니다.
3. 템플릿의 경로를 바꿉니다.

```bash
REPO="$HOME/Desktop/alpha-trading-system-gemini"
sed -e "s#__REPO_ROOT__#$REPO#g" -e "s#__HOME__#$HOME#g" \
  scripts/morning-briefing/com.alpha.morning-briefing.plist.template \
  > "$HOME/Library/LaunchAgents/com.alpha.morning-briefing.plist"
mkdir -p "$HOME/Library/Logs/alpha-morning-briefing"
launchctl bootout "gui/$(id -u)/com.alpha.morning-briefing" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.alpha.morning-briefing.plist"
```

수동 확인:

```bash
BRIEFING_NOW=2026-11-26T08:00:00+09:00 ./scripts/morning-briefing/run-morning-briefing.sh
```

`BRIEFING_SERVER_START_CMD`는 비워 두는 것이 기본입니다. 로컬 서버를 직접 띄울 때만 설정합니다.

## 서버 설정

| 변수 | 기본 |
|---|---|
| `BRIEFING_PARTIAL_PROFIT_PCT` | `0.15` (+15% 분할익절) |
| `BRIEFING_HOLDINGS_SOURCE` | `config` |
| `BRIEFING_HOLDINGS` | 삼성전자 8주, SK하이닉스 2주 |
| `BRIEFING_AVG_PRICES` | 비움. 넣은 종목만 손익 계산 |
| `BRIEFING_LLM_NEWS` | `false` |
| `BRIEFING_PUSH_ON_CLOSED` | `false` |

`BRIEFING_HOLDINGS_SOURCE=kb`는 잔고 조회가 연결되기 전까지 `KB_BALANCE_NOT_WIRED`로 비워 둡니다. 수량을 만들어 넣지 않습니다.

## API

- `GET /api/alerts/briefing/latest` — 저장된 최신 브리핑. 앱 대시보드가 읽습니다.
- `GET /api/alerts/briefing/morning?date=YYYY-MM-DD` — 그 날짜 파일. 없으면 생성합니다.
- `POST /api/alerts/briefing/morning` — `{ "push": true, "force": false }`. 운영에서는 `ALERT_CHECK_SECRET`과 `x-briefing-secret`이 필요합니다.
- 실패 알림만 보낼 때 `{ "failureNotice": true }`.
