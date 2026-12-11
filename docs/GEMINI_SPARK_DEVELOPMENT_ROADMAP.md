# Gemini Spark — 개발 로드맵

**2026-12-10 기준으로 합의한 0~8단계 구현이 `main`에 반영됐다.** 비운영 필수 검증 결과는 [운영 적용 전 필수 검증](#운영-적용-전-필수-검증)에 기록했다. 운영 배포는 보류 중이다.

[PR #14](https://github.com/skahn79-jpg/alpha-trading-system-gemini/pull/14)에서 iOS Simulator 러너를 `macos-15`로 교체했다. 머지 커밋 `e5a9a7e`의 `main` CI는 성공했으며, iOS Simulator는 37개 모두 통과했다. 웹 빌드와 Postgres 검사도 통과했다. [main CI 결과](https://github.com/skahn79-jpg/alpha-trading-system-gemini/actions/runs/48517039666)

---

## 1. 현재 기능

| 영역 | 있음 |
|------|------|
| 시세·일봉 | KIS `/api/quote`, `/api/chart`, `/api/analyze` |
| 기술점수 | `analyzeCandles` 0~100, 다수 지표 |
| 레거시 달력 7일 예측 | `predictor.js` (`LEGACY_7_CALENDAR_DAYS`) |
| 실적 점수 | DART `fundamentalScore` |
| 해설 | Gemini 프록시 |
| 선정 | featured signals, trade picks, 웹 스캔 |
| 알림 | 서버 + Telegram + APNs |
| 거시 | FRED mood |
| KB 조회 | 6 TR, 관리자 세션, 주문 차단 |
| iOS | 시세·분석 화면. KB 조회 네트워크 off |

---

## 2. 기능별 현재 상태

| 영역 | 상태 |
|------|------|
| 1·5·20·60거래일 예측 | 기간별 모델 구현. 비운영 표본 기준 충족으로 판정(사용자 실행 결과 기준) |
| 예측 로그 식별키 | 단계 1에서 UUID `predictionId` 도입. 레거시 `{code}-{date}` 읽기 호환 |
| `processMatured` targetClose | 단계 1에서 `targetTradingDate` 확정 종가만 사용. 없으면 `CALENDAR_PENDING` |
| 시장 국면 통합 | 매크로 mood만 |
| 외인·기관 수급 실데이터 | 없음 |
| ATR 손절·손익비 필드 | 스냅샷 지표로 참고값 산출. 자료가 없으면 결측 |
| 업종 상대강도 표준화 | 부분 |
| 뉴스 NLP | 없음 |
| 확률 보정 | 워크포워드의 분리된 구간에서 보정하고 OOS 결과에 적용 |
| 웹 백테스트 엔진 | 예측 로그 기반 워크포워드 및 보정 전후 지표 |
| 예측 영구 저장 | 운영 Postgres 가져오기 및 런타임 권한 검증 통과(사용자 보고 기준). 앱 연결 전환은 보류 |
| 장 종료 정기 보고 | 없음 |
| KB 시세 ↔ 분석 연결 | 없음 |
| 고고저 서버/iOS | 웹만 |
| 분봉 | 없음 |
| Spark 조회 API | 종목별 읽기 전용 GET과 전용 키·허용 목록 구현. 비운영 조회 검증 완료 |

---

## 3. 단계별 개발계획

### 단계 0 — 문서 및 스키마 확정 (완료)

- 산출물: 문서 4종
- 코드 변경: 문서만 (당시)

### 단계 1 — 예측 로그 식별키·채점 수정·로컬 StoragePort (완료)

단계 1에서 식별키·목표 거래일·채점 수정과 로컬 StoragePort를 구현했다. Postgres 외부 영속화는 단계 3에서 구현했다.

| 항목 | 상태 |
|------|------|
| `predictionId` UUID | 완료. 레거시 `{code}-{date}` 읽기 호환 |
| `baseTradingDate`, `horizonTradingDays`, `targetTradingDate` | 완료 |
| KRX 영업일 달력 (`lib/calendar/krx-calendar.js`) | 완료. 목록에 없으면 임의 계산 금지, `CALENDAR_PENDING` |
| 테스트 픽스처 `test/fixtures/krx-calendar.js` | 완료. **운영 캘린더 아님** |
| 레거시 `{code}-{date}` / `LEGACY_7_CALENDAR_DAYS` 분리 | 완료. SHORT와 합산 금지 |
| `processMatured`가 평가일 최신 종가 사용 중지 | 완료 |
| `targetTradingDate`의 `targetClose`만 사용 | 완료 |
| 해당 봉 없으면 `PENDING`. 목표일 없으면 `CALENDAR_PENDING` | 완료 |
| 로컬 StoragePort (`lib/storage/*`) | 완료. memory + JSON. 원자적 쓰기·파일 락(`TEMPORARY_STAGE1_POLICY`: retry 5ms, maxWait 30ms 후 STORE_BUSY. API 확률 유지, 해당 요청 로그 생략, 다음 동일 요청에서 재저장 가능. 주문과 무관. `Atomics.wait` 주 스레드 최대 약 30ms 차단 가능. 이번 단계 비동기 락/외부 저장소 확장 없음. 향후 Postgres 또는 비동기 저장 큐 교체 대상)·복구(죽은 PID만)·손상 JSON 거부 |
| 2000건 `slice(-2000)` 제거 | 완료 |
| 외부 저장소 | 단계 1 범위는 로컬 저장소. Postgres 구현은 단계 3 참조 |
| 6필드 중복키 + `unspecified` fallback | 완료. 구 로그 덮어쓰지 않음 |
| KST (`lib/calendar/kst.js`) | 완료. Intl Asia/Seoul. YYYY-MM-DD는 TZ 변환 없음 |
| 레거시 +7 다음 거래일 | 완료. 08-14→08-21, 토/일→08-24, 연말 12-24→2027-01-04 |
| 날짜·봉 검증 코드 | 완료. INVALID_* / CANDLE_NOT_FINAL / CALENDAR_PENDING / STORE_BUSY. 당일 isFinal 없으면 로그 미기록. `UNKNOWN`·`NOT_FINAL`은 로그·학습 제외(현재 미저장). `TIME_HEURISTIC`은 시각 판정 출처(KIS 공식 아님). 과거 확정봉(`HISTORICAL_DATE`) 허용. SGD/`trainFromHistory` 미변경. candle-meta는 opts 최상위, `predict()` 저장 레코드·반환 JSON에 `candleFinality`/`finalitySource`/`candleTradingDate`/`dataAsOf` 호환 확장. 이후 품질 점검은 `finalitySource`별 성과 분리. 락 경합 시 확률은 반환 |
| `MODEL_UPDATE_PENDING` 부분 성공 복구 | 완료. 가격 먼저, 모델 다음, EVALUATED는 복구 완료 후 |
| 아카이브 정책 | 구현·기본 비활성. predictor 자동 실행 없음 |


검증: 6필드가 같으면 덮어쓰지 않음. 다른 model/feature/horizonTradingDays는 별도 저장. 당일 미확정 봉은 로그 없음. 성과평가에 미래 `targetClose`를 쓰는 것은 정상. 피처에는 `dataAsOf` 이후 없음. 주문 차단 유지.

구현 파일: `predictor.js`, `lib/calendar/krx-calendar.js`, `lib/calendar/candle-meta.js`, `lib/storage/*`, `test/fixtures/krx-calendar.js`, `test/predictor-stage1.test.js`.

`/api/trading/*`와 `kb/broker.js`는 변경하지 않았다. `server.js`는 `/api/predict`와 selfTrain `predict`에 candle-meta opts만 전달한다. 신규 환경변수·자격증명 없음.

### 단계 2 — `processMatured` 채점 수정 (단계 1에 포함, 완료)

원래 단계 2 항목은 단계 1에서 구현되었다.

### 단계 3 — 예측 로그 외부 영속화

| 항목 | 담당 |
|------|------|
| Postgres 예측 로그·모델 저장 및 JSON 가져오기 | 구현 |
| 로컬 JSON은 단계 1에서 구현됨. 재배포 시 휘발은 여전 | — |

예측 로그와 모델은 한 행에 저장한다. 변경은 읽은 revision이 일치할 때만 한 번에 커밋한다. 동일 예측 생성이 경합하면 최대 세 번 확인한다. 채점이나 학습이 경합하면 해당 변경을 버리고 다음 호출에서 최신 상태로 다시 처리한다.

1. 기존 JSON에서 전환할 때는 JSON을 쓰는 앱을 중지하고 파일을 백업한다.
2. 초기화 권한이 있는 DB 연결을 `PREDICTION_MIGRATION_DATABASE_URL`로 지정한다. 기존 데이터를 가져오려면 `npm run prediction-store:init -- --from-json data/ai-predictions.json data/ai-model.json`을 실행한다. 모델 경로를 생략하면 예측 파일 옆의 `ai-model.json`을 사용하고, 그 파일이 없으면 모델 없이 가져온다. 새 저장소는 `npm run prediction-store:init -- --empty`로 초기화한다. 이미 초기화된 저장소에 재실행해도 기존 행을 보존한다.
3. 서버에서 `PREDICTION_DATABASE_URL`을 설정한다. 런타임 DB 역할에는 대상 스키마 사용 권한과 `prediction_store`의 SELECT·UPDATE 권한이 필요하다. 환경변수를 생략하면 기존 JSON 저장소를 사용한다. Postgres를 선택한 상태에서 DB 오류는 예측 API에 반환된다.
4. `npm run test:prediction-storage`로 로컬 계약을 검증한다. CI는 일회용 Postgres에서 JSON 가져오기, 재실행, 경합 중복 제거, 채점 및 모델 저장을 함께 확인한다.

오류 로그를 더 쌓은 뒤 기간별 모델을 확장하지 않는다.

### 단계 4 — 읽기 전용 스냅샷

| 항목 | 담당 |
|------|------|
| 장 종료 JSON (`dataAsOf`, `isFinal`, `marketSession`) | 앱 |
| OHLCV + 피처 + `featureFormulaVersion` | 앱 |
| 종목 화이트리스트, 자격증명 제외 | 운영 |

로컬 JSON 내보내기 명령을 사용한다.

```sh
node scripts/export-market-close-snapshot.js market-data.json allowed-symbols.json
```

- `market-data.json`의 최상위 필드는 `tradingDate`, `dataAsOf`, `series`다. `series`의 각 항목은 6자리 문자열 `symbol`과 `candles` 배열을 갖는다.
- 각 봉은 `date`, 숫자형 `open/high/low/close/volume`, 관측 시각 `dataAsOf`, 출처에서 확인한 `isFinal: true`와 `marketSession: "CLOSED"`를 갖는다. 타임스탬프는 초 단위 `YYYY-MM-DDTHH:mm:ss+09:00`을 사용한다. 종목별로 대상 거래일 봉을 포함해 최소 5개 봉을 제공한다.
- `allowed-symbols.json`은 운영자가 별도로 관리하는 6자리 종목 코드 문자열 배열이다. 허용 목록 밖 종목, 미확정 봉, 대상일 이후 봉이나 스냅샷 시각 이후 관측된 봉이 있으면 명령은 실패하고 stdout은 비어 있다.
- 출력에는 스냅샷 기준 시각 `dataAsOf`, 확정 상태, 피처 산식 버전, 종목별 대상일 OHLCV와 해당 봉의 관측 시각이 포함된다. 출력은 stdout으로 내보내며, 입력 파일과 저장소를 수정하지 않는다. 명령은 입력의 확정 표시와 관측 시각을 검증하지만 원천 시세의 진위까지 확인하지는 않는다.

정규장 IVU10140 1회 비교는 별도 지시. 파서 확정 전 수정 없음.

### 단계 5 — 1·5·20·60거래일 분석 구조

| 항목 | 담당 |
|------|------|
| horizon enum 고정 | 앱 + Spark |
| 국면·추세·모멘텀·거래량 축 병행 | Spark 제안 / 앱 |
| ATR 손절·손익비 표시 | 앱 |
| 업종 상대강도 | 앱 |

장 종료 스냅샷과 기존 KRX 캘린더 JSON을 입력해 분석 구조를 내보낸다.

```sh
node scripts/export-trading-horizon-analysis.js market-close.json krx-calendar.json
```

- `ULTRA_SHORT`, `SHORT`, `MEDIUM`, `LONG`은 각각 1·5·20·60거래일이다. 캘린더에서 확인할 수 없는 목표일은 `null`로 두고 달력 상태와 원인을 기록한다. 캘린더 파일을 생략하면 모든 목표일이 대기 상태다.
- 네 기간은 동일한 장 종료 관측값을 참조한다. 새 스냅샷은 기존 기술점수와 20일선 이격률·RSI·거래량 비율·ATR(14)·저항선을 함께 제공한다. 기존 스냅샷에 이 항목이 없으면 결측으로 표시한다.
- 손절 참고값은 종가 − 2 × ATR(14)이다. 기존 저항선이 종가보다 높고 손절 참고값이 유효할 때만 (저항선 − 종가) ÷ (종가 − 손절 참고값)을 제공한다. 이 값은 네 기간의 확률이나 목표가를 의미하지 않는다.
- 원천 데이터가 없는 시장 국면과 업종 상대강도는 `missingData`에 표시한다. 예측 로그 없이 내보내면 기간별 확률과 모델 버전은 `null`이다.

기존 `analyzeCandles` 점수는 삭제하지 않음.

### 단계 6 — 기간별 확률 모델

장 종료 스냅샷, 검증된 KRX 캘린더, 기존 예측 로그를 읽어 기간별 로지스틱 모델을 계산한다.

```sh
node scripts/export-trading-horizon-analysis.js market-close.json krx-calendar.json data/ai-predictions.json
node scripts/export-trading-horizon-analysis.js market-close.json krx-calendar.json --postgres
```

- `--postgres`는 기존 `PREDICTION_DATABASE_URL`과 저장소의 읽기 경로를 사용한다. 결과는 stdout으로 출력하며 로그와 기존 모델을 수정하지 않는다.
- 학습은 정확히 일치하는 기간·거래일 수·피처 버전별로 나눈다. 확정 목표일과 종가로 채점이 완료된 기록 중 목표일이 분석 기준 거래일보다 이르고, 채점이 `dataAsOf`까지 끝난 기록을 사용한다. 레거시 7일·기간 누락·미채점 행은 제외한다.
- 같은 종목·기간·기준 거래일의 중복 표본은 한 번만 사용한다. 유효 표본 20개 이상과 상승·비상승 사례가 모두 있어야 학습한다. 확정 목표일이나 유효 피처가 없으면 확률을 출력하지 않는다.
- 결과는 `analyses[].horizons[]`에 기록한다. 기존 최상위 `horizons`는 모든 종목에 공통인 일정이다. 모델 출력은 목표일 종가가 기준 종가보다 높을 확률과 그 보완 확률이며, 동가는 비상승에 포함된다. 표본 수는 검증 성과를 뜻하지 않으며, 워크포워드와 확률 보정은 단계 7에서 다룬다.

### 단계 7 — 백테스트 및 확률 보정

웹 백테스트 탭은 `GET /api/ai/backtest/:code?horizon=SHORT`에서 선택한 종목과 기간의 예측 로그를 검증한다. 서버는 현재 설정의 Postgres 또는 로컬 JSON 로그를 읽는다. 레거시 달력 7일 기록은 제외한다.

- 기존 워크포워드 엔진의 날짜 구간 생성기를 사용한다. 관측 거래일 최대 1,260개에서 겹치지 않는 완전한 평가 블록만 계산하며, 기간에 맞는 embargo를 둔다. 각 블록의 과거 구간을 모델 학습과 확률 보정으로 분리한다. 각각의 다음 구간이 열리기 전까지 채점이 완료된 라벨만 사용한다.
- 확률은 5개 고정 구간별 과거 관측 빈도로 보정한다. 표본이 있는 구간은 원본 평균에 표본 5개의 가중치를 둔다. 보정 데이터가 없는 확률 구간은 원본을 사용하고 실제 보정 적용 수를 표시한다.
- 선택 종목의 동일한 OOS 표본으로 보정 전후 방향 정확도와 Brier 점수를 계산한다. 두 개 이상의 평가 구간이 부족하면 화면에 부족 상태를 표시한다.
- 기존 로그에는 검증된 체결가, 거래비용, 수정주가 이력과 생존편향 통제에 필요한 유니버스 자료가 없다. 결과에 `costsApplied=false`, `adjustmentStatus=UNKNOWN`, `survivorshipStatus=NOT_CONTROLLED`를 명시하고 체결 수익률을 산출하지 않는다.

### 단계 8 — Spark 자동 연동

기존 JSON 산출물을 다음 읽기 전용 경로에서 조회한다.

| 경로 | 응답 |
|------|------|
| `GET /api/spark/snapshot/:symbol` | 지정 종목의 확정 OHLCV, 피처, 관측 시각 |
| `GET /api/spark/analysis/:symbol` | 같은 스냅샷 기준의 기간별 목표일, 기술 지표, 저장된 확률이 있는 경우 해당 확률 |

서버에 `SPARK_SNAPSHOT_PATH`와 `SPARK_ANALYSIS_PATH`로 기존 내보내기 파일 경로를 지정하고, `SPARK_ALLOWED_SYMBOLS`에는 쉼표로 구분한 6자리 코드를 지정한다. 기존 앱 키와 다른 `SPARK_READ_API_KEY`를 설정하고 클라이언트는 `X-Spark-Key` 헤더를 보낸다. 필수 설정이 없으면 조회는 비활성 상태다.

스냅샷과 분석은 같은 기준일·기준 시각·피처 버전에서 생성한 파일을 사용한다. 운영자가 산출물을 교체하는 중에 서로 다른 기준의 파일이 보이면 분석 조회는 503을 반환한다. API는 기존 파일에서 허용된 필드만 읽으며, 조회 중 시세 호출이나 학습을 실행하지 않는다.

수급·뉴스 본문·KB 파서·iOS 조회 on은 사용자 승인 게이트. 주문 활성화는 로드맵에 넣지 않는다.

---

## 4. 단계별 완료 상태

| 단계 | `main` 반영 상태 |
|------|------|
| 0~2 | 문서·스키마, 예측 식별키와 거래일 목표일, 확정 목표일 종가 채점 완료 |
| 3~4 | Postgres 영속화·JSON 가져오기, 확정 장 종료 스냅샷 구현 및 검증 완료 |
| 5~6 | 1·5·20·60거래일 분석 구조와 레거시 7일을 분리한 기간별 확률 모델 구현 및 검증 완료 |
| 7 | 예측 로그 기반 웹 백테스트, 워크포워드 및 확률 보정 구현 및 검증 완료 |
| 8 | Spark 전용 키·허용 목록을 적용한 읽기 전용 조회 API 구현 및 검증 완료 |

---

## 5. 의존성

```text
문서·스키마 확정
  → 식별키 + targetTradingDate
      → processMatured (targetClose만)
          → 로그 영속화
              → 읽기 전용 스냅샷 (dataAsOf / isFinal)
                  → 1·5·20·60 분석 구조
                      → 기간별 확률 모델
                          → 백테스트·확률 보정
                              → Spark 연동

수급/뉴스 본문 ──(사용자 승인)──→ 해당 점수 축
KB 파서 확정 ──(사용자 승인)──→ KB 시세 사용
정규장 IVU10140 1회 ──(별도 지시)──→ 구조만
```

---

## 6. 검증 기준

| 기능 | 검증 |
|------|------|
| 점수 | 기존 테스트 `npm test` 유지. 새 필드는 병행 |
| 예측 피처 | `dataAsOf` 이후 종가 미사용 |
| 성과평가 | `targetTradingDate`의 `targetClose`만. 평가일 최신가 대체 금지 |
| 백테스트 | 비용 파라미터 명시, walk-forward |
| KB | 값 로그 없음, 주문 미호출 |
| Spark 출력 | 결측은 null + missingData. 확정 매수 문구 없음 |
| 보안 | `GEMINI_SPARK_SECURITY_CHECKLIST.md` 10장 |

---

## 7. 완료 조건

### 문서 단계

- [x] HANDOFF / SCHEMA / SECURITY / ROADMAP 작성
- [x] 단계 1 구현 반영으로 문서 보완 (2026-08-14)
- [ ] 사용자 검토
- [ ] Spark에 문서 전달 승인

### 단계 1 앱 완료 조건

- [x] 식별키 충돌 없음 (UUID + horizonType 분리)
- [x] `processMatured`가 `targetClose`만 사용
- [x] 로컬 StoragePort (JSON)
- [x] 2000건 slice 제거
- [x] 단계 3의 Postgres 구현과 비운영 DB 재시작 후 데이터 보존 검증

### Spark 분석 최소 완료

- 기간은 1·5·20·60거래일만. 없으면 missing
- 레거시 달력 7일은 `LEGACY_7_CALENDAR_DAYS`로만 인용
- 수급 없으면 수급 점수 null
- `riskScore`는 높을수록 위험. 목표가은 low/high
- 주문 제안이 실행 지시가 아님

### 운영 적용 전 필수 검증

격리 환경에서 직접 수행한 합성 검증과 운영 후보 파일·운영 Postgres에 대한 사용자 실행 결과를 기록했다. 앱 연결 변경, Spark 활성화, 운영 배포는 보류 중이다.

| 항목 | 비운영 판정 | 확인 내용 및 근거 |
|------|------|------|
| Postgres 재시작 후 데이터 보존 | 통과 · 직접 검증 | 격리된 Postgres에 합성 JSON 로그 81건과 모델을 가져왔다. 초기화 재실행이 기존 데이터를 보존했고, 런타임 역할로 읽고 갱신할 수 있었다. 갱신 후 82건이 저장됐으며, Postgres를 중지·재시작한 뒤 예측 ID·채점 상태를 포함한 전체 로그와 모델 상태가 재시작 전과 일치했다. |
| 1·5·20·60거래일 유효 표본 | 충족 · 사용자 실행 보고 기준 | 사용자가 비운영 로그에 `check_samples`를 실행해 오류와 미달 출력이 없었다고 보고했다. 기존 모델의 필터와 중복 제거 규칙을 적용한 결과로 보고, 네 기간 모두 유효 표본 20건 이상과 상승·비상승 각 1건 이상을 충족한 것으로 판정했다. 원본 로그와 기간별 실제 건수는 이 작업에서 직접 확인하지 않았다. 합성 검증에서는 조건을 충족한 기간에 확률이 생성되고 표본 19건인 기간에는 확률이 `null`임을 확인했다. |
| Spark 읽기 전용 조회 | 통과 · 직접 검증 | 로컬 비운영 서버에서 같은 기준의 합성 스냅샷과 분석으로 허용 종목의 두 GET이 200을 반환했다. 잘못된 키 401, 허용 목록 밖 종목 404, 쓰기 요청 405, 파일 기준 불일치 503을 확인했다. 응답에서 조회 키·비밀번호·다른 종목이 노출되지 않았고 DB 내용도 그대로였다. |

#### 운영 후보 파일 검증 결과

다음 판정은 사용자가 Mac에서 운영 후보 파일을 대상으로 실행하고 보고한 결과에 근거한다. 실제 파일과 원본 출력은 직접 확인하지 않았다.

| 항목 | 사용자 보고 결과 |
|------|------|
| 백업 및 Spark 산출물 | `SHA256SUMS` 검증 통과. 장 종료 스냅샷과 분석의 기준 거래일·시각·피처 버전·종목 기준 정보 일치 |
| Postgres 전환 검증 | 로컬 비운영 Postgres에 예측 로그와 모델을 가져온 뒤 원본 대조 및 Postgres 재시작 후 보존 검사 통과 |
| 1·5·20·60거래일 유효 표본 | 스냅샷의 기준 거래일과 `dataAsOf`로 기존 필터·중복 제거를 적용했을 때 오류나 미달 출력이 없었다고 보고했다. 네 기간의 20건 이상 및 상승·비상승 각 1건 이상 기준을 충족한 것으로 판정한다. 실제 건수는 기록하지 않는다. |
| Spark 읽기 전용 조회 | 로컬 비운영 Spark에서 정상 조회, 인증, 종목 허용 목록, 쓰기 차단 모두 통과 |

#### 운영 Postgres 가져오기 및 런타임 검증

사용자는 검증한 후보 파일과 전환 직전 백업이 일치하고 승인된 운영 DB·스키마를 확인했다고 보고했다. 운영 Postgres 가져오기와 원본 대조, 런타임 계정의 읽기·갱신, 검증용 갱신 롤백 후 로그·모델 보존이 모두 통과했다고 보고했다. 이 판정은 사용자 실행 보고에 근거하며 운영 DB와 원본 실행 결과를 직접 확인하지 않았다.

#### 운영 적용에 남은 필수 항목

1. **앱 연결 전환** — 별도 승인 후 실행 중인 앱을 검증한 운영 Postgres에 연결하고, 앱을 통해 예측 로그 읽기와 저장을 확인한다. 연결 전환에 재배포가 필요하면 배포 승인까지 전환을 보류한다.
2. **Spark 활성화** — 별도 승인 후 동일 기준의 스냅샷·분석, 전용 키, 종목 허용 목록을 설정하고 운영에서 정상 조회와 인증·허용 목록·쓰기 차단을 확인한다. 적용할 후보 파일이 바뀌면 관련 검증을 먼저 다시 수행한다.
3. **운영 배포** — 별도 승인 후 진행한다.

어느 단계도 주문을 완료 조건에 넣지 않는다.

---

## 8. 향후 실행·전략 구조 (이번 단계 미구현)

단계 1은 예측 로그·채점·로컬 저장만 다룬다. 전략 엔진·주문 경로는 구현하지 않는다.

실행 파이프라인 (설계만):

- **Paper:** Strategy → OrderIntent → Risk Engine → Paper Broker (실거래 승인 불필요)
- **Live:** Strategy → OrderIntent → Risk Engine → User Approval → Live Broker

`executionAllowed`를 전략이 바꾸는 권한값으로 쓰지 않는다.

향후 분리할 레코드: `OrderIntent`, `RiskDecision`, `UserApproval`, `ExecutionRecord`.

향후 전략 해시: Canonical JSON (키 정렬, UTF-8, 숫자 표현 통일, null·빈 배열 규칙, 표시용 필드 포함 여부 확정). 이번 단계 전략 엔진 미구현.

메뉴 배치 (향후):

- 웹: 투자운영 하위
- iOS: 더보기

로컬 포트폴리오 ≠ 가상거래 계좌. 합치지 않는다.

백테스트 API는 향후 `/api/strategy/backtest`. 전략 자동 승격 금지.

기존 KB 조회와 `/api/trading/*`는 변경 없음. 신규 환경변수·자격증명 없음.
