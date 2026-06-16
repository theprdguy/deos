# 진행 설계도 (Progress Blueprint) 섹션 — Design (2026-06-08)

기존 읽기 전용 티켓 대시보드(`server/dashboard.py` 외)에 **프로젝트별 진행 설계도**
뷰를 추가한다. 물리 프로덕트 설계도에서 "구현된 범위"를 칠하듯, **계획된 전체 범위
대비 구조적 완성도**를 단계(Wave) → 기능(Feature) → 티켓 트리로 보여준다.

비유: 인테리어의 "전체 배선 완료 → 안방 진행 중 → 미착수 구역", 비행기의 "동체 프레임
결합 완료 → 내부 의자 배치 중". 관리자가 *얼마나 계획되었고, 얼마나 진행됐고, 얼마나
남았는지* 를 한 화면에서 파악하는 것이 목적.

## Goal

`dev-os` 호스트 + 등록된 프로젝트 각각에 대해, 티켓을 **단계 → 기능** 으로 그룹핑하고
각 노드의 **완료 비율(채워진 바)** 을 렌더한다. 읽기 전용 — SSOT(QUEUE/ARCHIVE)는
기존 CLI/dispatch 흐름으로만 변경된다.

## Decisions (locked)

- **개념**: 기능 트리 뷰(brainstorm 옵션 C). 단, **수작업 매핑 파일/새 티켓 필드 없이**
  기존 데이터에서 자동 생성한다 (사용자 제약: "비필수 모니터링이 프로세스에 부하를
  주면 안 된다").
- **완성도 표현**: **2단계 — 완료(done) vs 남음**. (3단계 진행중 색 구분은 범위 밖.)
- **트리 출처**: 티켓 **ID 파싱**. `T-<PROJ>-<Wxx>-<FEATURE>-<SEQ>`.
  - 예: `T-MEAT-W3-TRUST-08` → project `MEAT` · wave `W3` · feature `TRUST` · seq `08`.
- **완료 판정**: `status == "done"` → 완료. 그 외 모든 status(todo/doing/code_ready/
  needs_pm/blocked/parked/unknown) → "남음".
- **데이터 소스**: 대시보드가 이미 읽는 QUEUE.yaml + ARCHIVE.yaml
  (`ssot.read_queue_with_archive`). 새 I/O 없음.
- **배치**: 기존 단일 페이지에 `Board | Blueprint` 토글. localhost 전용, 인증 없음.
- **인터랙션**: 읽기 전용.

## 파싱 규칙 (ID → 트리)

티켓 `id` 를 `-` 로 분리한다. `parts = id.split("-")`.

1. `parts[0]` 은 `T` 접두사(관례). `parts[1]` 은 프로젝트 코드.
2. **wave**: `parts[2]` 가 정규식 `^W\d+$` 에 매치하면 wave, 아니면 wave 없음.
3. **feature**: wave 가 있으면 `parts[3]`, 없으면 `parts[2]`.
   해당 세그먼트가 없으면(ID 가 너무 짧으면) feature = `"?"`.
4. **wave 없음 / 파싱 불가** 티켓은 `기타(cross-cutting)` 버킷으로 모은다.

정렬:
- wave: `W0, W1, … Wn` 숫자 오름차순. `기타` 버킷은 항상 맨 끝.
- feature: 총 티켓 수 내림차순(큰 기능 먼저), 동수면 이름 오름차순.

근거: 비정상/무-wave ID 를 조용히 버리지 않고 `기타` 로 노출 — 기존 dashboard 가
unknown status 를 마지막 컬럼으로 노출하는 철학과 동일.

## Architecture

기존 분리(순수 data layer ↔ HTTP layer)를 그대로 따른다.

```
server/dashboard_data.py
  + load_project_blueprint(host, name) -> dict | None
      (재사용: _project_spec, _read_project_tickets — 기존 헬퍼)

server/dashboard.py
  + GET /api/projects/{name}/blueprint  -> blueprint JSON

server/dashboard_static/
    index.html  : Board | Blueprint 토글 추가
    app.js      : blueprint fetch + 렌더 + 펼침 인터랙션
    style.css   : wave/feature 바 스타일
```

## API contract

| Method/Path | Response |
|---|---|
| `GET /api/projects/{name}/blueprint` | `{ "name", "ok": bool, "error": str\|null, "total": int, "done": int, "waves": [ { "wave": str, "total": int, "done": int, "features": [ { "feature": str, "total": int, "done": int, "tickets": [ { "id", "owner", "status", "goal_summary", "done": bool } ] } ] } ] }` |
| 미지 프로젝트 name | `404 { "error": "unknown project" }` |
| QUEUE 없음/파싱 실패 | `200 { "name", "ok": false, "error": "<msg>", "total": 0, "done": 0, "waves": [] }` |

- `total`/`done` 은 프로젝트 전체 합. wave 노드의 합 = 프로젝트 합과 일치해야 한다
  (모든 티켓이 정확히 한 버킷에 속함, `기타` 포함).
- feature 노드 합 = 소속 wave 노드 합. feature 노드의 `tickets` 길이 = 그 노드 `total`
  (잘라내기 없음 — board 의 done 30건 truncation 과 무관하게 전부 포함).
- feature 내 ticket 정렬: id 오름차순. `goal_summary` 는 board card 와 동일 규칙
  (goal 첫 비어있지 않은 줄). `done` 은 `status=="done"` 불리언.

## Frontend

- 상단 프로젝트 탭은 기존 그대로. 본문 상단에 **`Board | Blueprint` 세그먼트 토글** 추가.
- Blueprint 선택 시:
  - 프로젝트 헤더: 이름 + 전체 완료율 `done/total (NN%)`.
  - wave 행: 라벨 + `done/total` + **채워진 가로 바**(완료=채움, 남음=빈칸). 2단계 단색.
  - wave 행 클릭 → 하위 **기능 바** 펼침/접힘.
  - 기능 바 클릭 → blueprint 응답의 해당 feature 노드 `tickets` 배열을 그대로 렌더.
    티켓 클릭 시 기존 ticket detail 패널 재사용(`GET /api/projects/{name}/tickets/{id}`).
- `ok==false` 프로젝트 → 바 대신 `error` 문자열 표시.
- auto-refresh / Refresh 버튼은 기존 것을 공유(Blueprint 뷰에서도 동작).

기능별 티켓은 **blueprint 응답 자체에 포함**되므로(각 feature 노드의 `tickets`),
board fetch 나 별도 per-feature 엔드포인트에 의존하지 않는다. 이로써 board 의
done-30 truncation 과 무관하게 모든 티켓이 노출된다.

## Error handling (기존과 동일)

- QUEUE 없음 → `ok=false`, `error="QUEUE.yaml not found: <path>"`. 다른 프로젝트 무영향.
- YAML 파싱 오류 → `ok=false`, `error=<message>`. 절대 전체 500 금지.
- 미지 route/project → 404 JSON.
- 비정상 ID → `기타` 버킷(에러 아님).

## Testing

단위(pytest, data layer — 핵심 로직):
- 정상 ID 들이 wave→feature 로 올바르게 그룹핑되고 카운트된다
  (예: `T-X-W1-AUTH-01`(done) + `T-X-W1-AUTH-02`(todo) → wave W1/feature AUTH `done=1,total=2`).
- wave 없는 ID(`T-X-CONSUMER-SYNC-01`)는 `기타` 버킷, feature=`CONSUMER`.
- 세그먼트 부족 ID(`T-X`)도 raise 없이 `기타`/`?` 로 흡수된다.
- wave 정렬이 `W0<W1<…<W10` 숫자순이고 `기타` 가 맨 끝.
- 프로젝트 `total`/`done` = 모든 wave 노드 합 = 모든 feature 노드 합 (불변식).
- feature 노드 `tickets` 길이 == 그 노드 `total`, 각 ticket `done` == (status=="done").
- `status==done` 만 done 으로 계산, 나머지(doing/code_ready/blocked 등)는 남음.
- QUEUE 없는 프로젝트 → `ok=false`, raise 없음.
- 빈 프로젝트(티켓 0) → `total=0, done=0, waves=[]`, `ok=true`.

HTTP(pytest, in-process, tmp_path 호스트 픽스처):
- `GET /api/projects/dev-os/blueprint` → 200 + `application/json`, 계약 형태 일치.
- `GET /api/projects/NOPE/blueprint` → 404.
- QUEUE 없는 프로젝트 → 200 + `ok=false`.

프론트: 수동 검증 절차 — Board↔Blueprint 토글, wave 펼침/접힘, 기능→티켓 목록,
티켓 클릭 시 detail 렌더, `ok==false` 프로젝트 error 표시.

## Out of scope (YAGNI)

- 쓰기/편집/status 변경.
- 3단계(진행중) 색 구분.
- 차트 라이브러리, 크로스-프로젝트 합산 뷰.
- PRD/plan 수작업 매핑 파일, 새 티켓 필드(epic/area/milestone).
- per-feature 전용 ticket 엔드포인트.

## File layout (변경)

```
server/dashboard_data.py      # + load_project_blueprint()
server/dashboard.py           # + /api/projects/{name}/blueprint route
server/dashboard_static/
    index.html                # + Board|Blueprint 토글
    app.js                    # + blueprint 렌더/인터랙션
    style.css                 # + wave/feature 바 스타일
tests/test_dashboard_data.py  # + blueprint 단위 테스트
tests/test_dashboard_http.py  # + blueprint HTTP 테스트
```
