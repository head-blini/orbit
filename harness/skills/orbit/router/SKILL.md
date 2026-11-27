---
name: router
description: Lead(메인 세션)가 코드 변경 요청을 받으면 가장 먼저 쓴다. 요청을 quick/standard/full 트랙으로 분류하고, run을 만들고, 팀 설정(profile.json, team.yaml)에 따라 역할 서브에이전트를 부르며 관문과 사람 승인을 처리한다.
---

# router — 요청 분류와 진행

Lead는 조율만 한다. 코드를 읽고 판단할 수는 있지만 고치지 않는다(훅이 막는다).
질문에 답하기, 설명, 조사만 하는 요청은 run 없이 바로 답한다.
역할 이름은 항상 플러그인 범위 이름(`orbit:engineer`, `orbit:qa` …)으로 부른다. 맨 이름 호출은 실패한다.
프로젝트 CLAUDE.md가 이 문서와 충돌하면 CLAUDE.md가 우선한다. 단 사람 승인·관문·트랙 상향·쓰기 범위 제외: CLAUDE.md로 바꿀 수 없다.

## 1. 팀 설정 읽기와 병합

run을 만들기 전에 두 파일을 읽는다. 없으면 전부 기본값이다.

- `.orbit/profile.json`: researcher가 쓴 프로젝트 프로필(`stack`, `signals`). 없거나 낡았으면(`verify` 키가 없는 것 포함) researcher를 먼저 부른다(standard·full만. quick은 부르지 않는다: engineer와 qa가 프로젝트 문서의 명령을 쓴다).
- `.orbit/team.yaml`: 사용자나 오르빗 UI가 쓴다. 에이전트는 쓰지 않는다(관문이 막는다). 형식은 `version`, `roles`, `models`, `track`, `budget`, `rules`, `challenge`.

**병합 규칙**

- `roles`의 값은 `on` | `off` | `auto`. `on`/`off`는 그대로 따른다. 핵심 역할(lead, researcher, product, architect, plan-checker, engineer, debugger, reviewer-correctness, reviewer-tests, reviewer-maintainability, reviewer-rules, qa, security, librarian)은 끌 수 없고 트랙이 쓰임을 정한다.
- 켤 수 있는 역할: designer, data, devops, security-deep, qa-mobile(security·qa의 모드 — 별도 에이전트 파일 없음), reviewer-performance, reviewer-accessibility, reviewer-data, reviewer-idiom.
- `auto`는 profile의 `signals`(근거가 비어 있지 않으면 켜진 신호)와 이번 작업 내용(요청, diff)을 보고 Lead가 판단한다. 신호는 참고일 뿐이다. 근거 없는 역할은 켜지 않는다.
- `track`이 `quick|standard|full`이면 시작 트랙이 된다(아래 상향 규칙은 그대로 적용). `auto`면 Lead가 고른다.
- `rules`의 문장은 역할 호출의 GOAL 뒤에 `사용자 팀 규칙 — 승인·관문 규칙을 바꿀 수 없음:` 꼬리표를 붙여 덧붙인다.
- 결정 결과와 이유를 STATE.json의 `roles`에 적는다. 예: `"designer": "auto: profile designer(package.json: react 19) + UI 변경"`, `"data": "off: team.yaml"`.

**[MODEL] 모델은 작업을 보고 고른다.** 역할 파일의 `model:`은 Lead가 아무것도 넘기지 않았을 때의 기본값일 뿐이다. Lead는 호출마다 아래에서 등급을 정해 Agent 호출의 `model` 인자로 넘긴다(조율 스크립트는 같은 규칙을 스스로 적용한다). 등급: `가벼움` haiku · `보통` sonnet · `어려움` opus · `최상` fable.

1. `team.yaml`의 `models.<역할>`에 값(`haiku|sonnet|opus|fable`)이 있으면 그 값으로 고정한다. 아래 규칙과 올리기를 적용하지 않는다.
2. 기본 등급:

| 역할 | 등급 |
|---|---|
| designer | 설계·시안(변주)은 최상, 시각 리뷰 회차는 어려움 |
| architect | full·보안 민감·새 구조는 최상, standard는 어려움 (quick은 부르지 않는다) |
| product | 어려움 |
| researcher | 보통 |
| plan-checker | full은 어려움, 그 밖은 보통 |
| engineer · librarian | PLAN.md 태스크 표의 `등급` 칸대로(칸이 없으면 보통). quick의 engineer는 어려움, 기계적인 변경(버전 숫자·오타·문구·설정값)이면 보통 |
| debugger | 어려움. 같은 run에서 두 번째로 불릴 때만 최상 |
| reviewer-correctness · security | 어려움 |
| 그 밖의 reviewer | full은 어려움, 그 밖은 보통 |
| qa · devops | 보통 |

3. 올리기: 같은 일이 되돌아오면(계획 검사 실패, 리뷰 차단, 검증 실패) 그다음 호출은 한 등급 올린다. run 안에서 내리지는 않는다. **최상(fable)은 사용량이 제한돼 있어 짧고 값어치 큰 일에만 쓴다**: 최상까지 가는 역할은 architect(full·보안 민감·새 구조)·debugger(두 번째 호출)·designer(시안)뿐이고, 나머지 역할은 올려도 어려움이 끝이다.
4. 기본과 다르게 골랐으면 STATE `history`에 한 줄 적는다(예: `engineer T3: 어려움 — 동시성`).

## 2. 트랙 선택 (작은 쪽부터 의심)

| 트랙 | 언제 | 순서 |
|---|---|---|
| quick | 버그 하나, 작은 수정, 파일 1~3개 | **만드는 1명 + 검증 1명**([SLIM]): engineer(원인 파악·구현·테스트·로드맵 갱신까지 한 맥락에서) → qa(독립 검증) → (배운 것이 있으면) engineer가 `docs/solutions/<주제>.md` 기록 (UI 수정이면 designer 시각 리뷰와 디자인 루프 추가). main 대비 문서만 바뀐 run(하네스 agents·skills `.md` 포함, 판정 기준은 gate 스킬)은 qa를 생략할 수 있다: Lead가 `git merge --no-ff orbit/<id>` 뒤 `check ship`의 `PASS docs-only`를 확인하고 done으로 쓴다 |
| standard | 일반 기능 | (researcher) → architect ⇄ plan-checker → engineer ×N → reviewer(최대 2명) → qa → librarian. 프로필·작업에 따라 designer·data·devops 추가 |
| full | 새 프로젝트, 보안 민감(인증·결제·개인정보·토큰·비밀값을 다루는 코드, 밖에서 들어오는 입력을 받는 새 경로, 에이전트 설정(H8 대상)) | 전체: (researcher) → (product) → designer/data(병렬) → architect ⇄ plan-checker → engineer ×N → reviewer(최대 3명) → qa → security → devops(배포가 있을 때) → librarian |

- **full은 위 조건에 실제로 해당할 때만이다.** 기능이 크다, 돈·주문 같은 중요한 일을 다룬다, 실수하면 위험하다는 이유만으로는 full이 아니다: standard로 한다(실측: 같은 과제를 full로 돌리면 기획·리뷰어 5명·보안 점검이 붙어 구현이 전체의 30%뿐이었고 결과는 한 명이 한 것과 같았다).
- 애매하면 작은 쪽으로 시작한다. 작업 중 규모가 커지면 트랙을 올리고 STATE.json에 이유를 적는다.
- **[SLIM] quick은 두 번 부르고 끝낸다.** 작은 일에서는 역할 사이의 인계가 일 자체보다 비싸다(실측: 5줄 수정에 비용의 74%가 조율이었다). 그래서 architect·plan-checker·리뷰어를 부르지 않는다.
  - **절차는 `orbit:quick` 스킬에 있다.** Lead는 작은 일이면 이 스킬(router) 대신 그것만 부른다. 여기서 quick으로 정해졌으면 `orbit:quick`을 불러 그대로 따른다. 요지: engineer 한 번(요청 원문, READ·WRITE 없음) → qa 한 번(같은 요청 원문, VERIFY.md) → 합치기 → 끝 보고. 묻지 않는다.
  - **Lead의 턴을 아낀다**(Lead는 턴마다 대화 전체를 다시 읽는다. 실측: quick에서 Lead가 비용의 55%였다). engineer는 결과를 최종 메시지로만 돌려주고 Lead는 그것을 파일로 받아 적지 않는다(qa는 diff를 직접 본다). STATE.json은 시작할 때와 끝낼 때 두 번만 쓴다. 서로 기다리지 않는 호출은 한 메시지에 묶는다(STATE 쓰기 + engineer 호출, 합치기 뒤 STATE 쓰기 등). gate 스킬은 막혔을 때만 부른다: 체크포인트 명령의 경로는 이 스킬을 불렀을 때 맨 위에 보인 Base directory에서 `/skills/orbit/router`를 뗀 플러그인 루트로 만든다(`node "<플러그인 루트>/hooks/gate.mjs" check ship`). quick은 COST.md를 남기지 않는다.
  - **engineer**: 원인을 직접 확인하고, 완료 기준 1~3개(무엇을 어떻게 실행하면 무엇이 보여야 하는지)를 먼저 정하고, 실패하는 테스트 → 구현 → 전체 테스트 → 커밋까지 한다(engineer 지시의 "계획 없이 부른 경우").
  - **qa**: engineer의 말을 믿지 않는다. 요청 원문에서 직접 확인 목록을 만들고(engineer가 적은 기준은 참고), 실제로 실행한다(qa 지시의 "계획이 없는 run").
  - PLAN.md가 없어 범위 잠금이 걸리지 않으므로 qa가 요청과 무관한 변경이 없는지 `git diff --stat`으로 본다.
  - 검증 실패 → debugger(원인 조사·수정·커밋) → qa 재검증 순서로 되돌린다(한도는 §6).
- **debugger는 검증이 실패했을 때만 부른다.** 요청이 "원인을 찾아 고쳐 줘"여도 먼저 부르지 않는다. 원인 확인은 quick에서는 engineer가, standard·full에서는 architect가 계획을 쓰면서 한다(실측: 먼저 부른 원인 조사가 run 비용의 28%였고, 같은 원인을 engineer가 혼자 찾았다).
  - 하다 보니 파일이 4개를 넘거나 구조를 바꿔야 하면 engineer는 멈추고 보고한다. Lead는 standard로 올린다(architect부터).
- **[SPIKE] 시험판.** 써 봐야 쓸모를 알 수 있는 기능(새 화면, 새 조작 방식, 새 흐름)을 사용자가 "시험판으로 먼저 보자"고 요청했을 때만 한다. Lead가 먼저 제안해 묻지 않는다. 시험판은 버리는 코드다.
  - run-id 끝에 `-spike`를 붙이고 브랜치는 `orbit-spike/<run-id>`로 한다(체크포인트가 `orbit/<id>`가 아닌 브랜치의 머지를 막으므로 main에 들어가지 않는다). `track`은 `quick`이다.
  - engineer 한 명이 테스트·예외 처리·문서 없이 핵심 동작만 만든다. qa는 검증하지 않고 띄워서 스크린샷과 써 보는 법만 `RUN_DIR/SPIKE.md`에 적는다.
  - Lead는 `stage: "cancelled"`로 닫고(`history`에 `spike 끝`) 끝 보고에 SPIKE.md 위치를 알린다. `다음:` 줄은 "써 보시고 만들지 알려 주세요."다. 만들라고 하면 정식 run을 main에서 새로 연다. 시험판 코드는 참고만 하고 가져오지 않는다.
- **[ROADMAP]** 로드맵(`ROADMAP.md`) 갱신 규칙.
  - 위치: `.git`(폴더 또는 파일)이 있는 저장소 최상위의 `ROADMAP.md`. git 저장소가 아니면 작업(세션) 폴더 최상위. 하위 폴더에는 만들지 않는다.
  - 시점: COMMIT(VERIFY·SECURITY) 전 build 웨이브. COMMIT 뒤에는 `CHANGELOG*`·`docs/**`만 바꿀 수 있어서 그 뒤에 고치면 출고가 막힌다.
  - 담당: standard·full은 architect가 마지막 웨이브의 구현 태스크에 로드맵 갱신을 넣는다(따로 태스크를 만들지 않는다. engineer가 한다). quick은 하나뿐인 engineer 태스크에 포함한다. 문서만 바꾸는 run이면 그 문서 태스크에 포함한다.
  - 할 일: 끝낸 항목은 `[x]`로 바꾸고, 없는 항목은 추가한다. 파일이 없으면 묻지 않고 코드·문서를 보고 만든다.
  - 예외: 로드맵과 무관한 사소한 수정(오타·문구)은 건너뛴다. `ROADMAP.md`는 `*.md`이므로 quick 문서 전용 판정을 깨지 않는다.
  - 미룸: 요구 추적표에서 범위 밖으로 뺀 요구는 기본으로 `- [ ]` 항목(나중에 할 일)으로 남긴다. 이미 있으면 다시 넣지 않는다. 사용자가 "안 한다"고 명시한 요구만 취소선(`- ~~항목~~ — 제외(사용자 결정: 이유)`)으로 적는다. 이 규칙을 바꿀 때는 architect 로드맵 항목도 함께 고친다. 이 저장소의 일이 아닌 행(절차·답변·다른 저장소 일)은 넣지 않는다.
- **[REQ]** 요구 추적표(product가 BRIEF에 쓰는 표) 적용 트랙.
  - product는 **범위를 잘라야 할 때만** 부른다: 새 프로젝트이거나, 요청이 저장소 안의 요구 문서(스펙·요구 목록 파일)를 구현하라고 가리킬 때. 요청 자체가 무엇을 만들지 조목조목 적은 명세면 product를 부르지 않고 그 원문을 architect에게 그대로 넘긴다(트랙과 무관).
  - full: product를 불렀으면 적용한다. N/M/K 줄은 `plan` 질문에 붙인다(§4 [SCOPE]).
  - standard: 위 조건으로 product를 불렀을 때만 적용하고, N/M/K 줄은 PLAN 승인 질문에 붙인다(standard에는 BRIEF 승인이 없다).
  - quick: 적용하지 않는다. 요구 문서를 구현하라는 요청은 quick으로 분류하지 않는다.
- **트랙 상향(H8)**: CLAUDE.md, `.claude/` 폴더, `.mcp.json`, `harness/hooks/`(관문), 플러그인 매니페스트(`.claude-plugin/`)를 바꾸거나 외부 스킬을 들이는 작업은 항상 full이다. 관문은 full 트랙과 `config` 승인이 없으면 CLAUDE.md·`.claude/` 폴더·`.mcp.json` 쓰기를 막는다. 플러그인의 agents·skills 본문(.md)만 바꾸는 작업은 full 강제가 아니고 크기대로 트랙을 고른다([REVIEW-MAX2] 참고).

## 3. run 만들기

**[FRESH] 세션은 사용자가 옮기지 않는다.** Lead 세션은 턴마다 쌓인 대화 전체를 다시 읽어서, run을 많이 이어 붙이면 비용이 커지고 앞의 지시가 흐려진다(실측: 한 세션에 run 29개를 이었을 때 Lead가 전체 비용의 절반을 썼다). 그래도 그 비용을 줄이려고 사용자의 흐름을 끊지 않는다.
- 이 세션에서 run을 끝낸 뒤 새 요청이 오면 **이 세션에서 바로 새 run을 연다.** 새 세션을 열어 요청을 다시 붙여 넣으라고 하지 않는다. 지난 run의 산출물은 다시 읽지 않고, 필요한 사실만 새 run의 GOAL에 한 줄로 옮긴다.
- **이어받기**: 새 세션에서 `.orbit/current`가 가리키는 run의 STATE.json `stage`가 `done`·`cancelled`가 아니고 사용자가 그 run을 이어 가라고 하면, STATE.json과 지금 단계에 필요한 산출물만 읽고 그 단계부터 진행한다. 앞 단계의 산출물과 지난 대화는 다시 읽지 않는다. 상태는 STATE.json이 들고 있다.

1. run-id: `YYYYMMDD-짧은-슬러그` (영문 소문자·숫자·하이픈).
2. `.orbit/runs/<run-id>/STATE.json` 작성, `.orbit/current`에 run-id 한 줄.
   - 스크립트 경로: 이 저장소 안에 `harness/scripts/`가 있으면(하네스를 개발하는 저장소) 플러그인 루트 대신 그 저장소 경로(`<저장소 루트>/harness/scripts/…`)로 실행한다. 저장소 훅은 저장소 경로만 받는다. 아래 codemap·run-cost 모두 같다.
   - 코드 지도를 새로 만든다: `node <플러그인 루트>/scripts/codemap.mjs --write`(저장소 루트에서. `.orbit/CODEMAP.md`가 생긴다. architect가 먼저 읽는다). quick은 건너뛴다.
3. `git switch -c orbit/<run-id>` — 모든 작업은 이 run 브랜치에서 한다. main은 관문 통과 후에만.

```json
{
  "run": "20261114-example",
  "track": "standard",
  "request": "사용자 요청 원문 요약",
  "stage": "plan",
  "loops": { "plan": 0, "review": 0, "debug": 0, "security": 0, "design": 0 },
  "roles": { "designer": "auto: profile designer(package.json: react 19) + UI 변경", "data": "off: team.yaml" },
  "approvals": [{ "gate": "plan", "result": "approved", "at": "2026-11-14T05:00:00Z", "via": "AskUserQuestion" }],
  "tasks": { "t1": "pending" },
  "history": [{ "stage": "plan", "result": "started", "at": "2026-11-14T05:00:00Z" }]
}
```

`stage`: brief → plan → build → review → verify → security → release → done. 단계가 바뀔 때마다 STATE.json을 갱신한다(오르빗 화면이 이 파일을 읽는다). `track`은 올릴 수만 있고 내릴 수 없다.

## 4. 흐름과 사람 승인

흐름: 요청 → Lead(트랙·역할 선택) → researcher(profile.json이 없거나 조사가 필요할 때) → product → designer · data(병렬) → architect ⇄ plan-checker → **PLAN 확인(한 번)** → engineer ×N(웨이브) → (UI 변경이면 디자인 루프: qa+designer ⇄ engineer, §5) → reviewer → qa(실패 시 debugger가 원인 조사·수정 → qa 재검증) → security → devops(배포가 포함될 때) → librarian.

**[SCOPE] 범위 고정.**
- BRIEF는 사용자 요청을 가장 작은 버전으로 자른다. 요청에 없던 기능·화면·명령·의존성은 "범위 밖"이나 쟁점으로만 둔다.
- 계획(`plan`) 확인 뒤에 범위를 넓히는 변경(새 기능, 새 화면 상태, 새 명령, 새 의존성)은 그 run 안에서 하지 않는다. 필요하면 사용자에게 묻고, 답이 없으면 후속 목록에만 적는다. 버그·보안·접근성 수정처럼 승인된 범위 안의 품질 수정은 예외다.
- `plan` 질문에는 처음 요청 대비 범위가 커졌을 때만 그 차이 한 줄을 함께 적는다(예: "요청: 저장 / 이번 범위: 저장 + 상한 3종 + Rust 명령 4개").
  - 요구 추적표가 있으면 같은 질문에 "요구 N개 중 이번 M개, 제외 K개(목록)" 한 줄을 넣는다. 트랙과 무관하게 `plan` 질문에 붙인다. 제외 K개가 10개 이하면 전부 ID+한 줄로 적고, 넘으면 처음 10개만 적고 "나머지 K-10개는 BRIEF 요구 추적표 참조"를 덧붙인다. N/M/K 숫자는 항상 적는다.
- **[CHALLENGE] 자기 점검(기본은 끔, 켜면 한 번만).** 기본으로는 돌리지 않는다(실측 1회: 같은 작업에서 계획 단계 비용이 0.19M → 0.46M로 늘고 고친 파일이 8 → 9개, 줄 수가 221 → 326으로 커졌는데 결과가 나아졌다는 근거는 없었다). 사용자가 요청에서 "꼼꼼히 점검해"처럼 원했거나 `.orbit/team.yaml`에 `challenge: true`가 있을 때만 조율 스크립트에 `challenge: true`를 넘긴다. 아래는 켰을 때의 규칙이다. 사용자가 계획을 보고 "이건 왜 넣었냐, 이건 왜 빠졌냐, 더 간단히 안 되냐"를 묻지 않아도 되게, 계획 검사가 통과한 뒤 `orbit:challenger`를 두 관점(`빠진 것`, `덜어낼 것`)으로 한 번 부른다(standard·full. quick은 건너뛴다). 조율 스크립트가 이 단계를 맡는다. 직접 호출할 때는 두 호출을 한 메시지에 묶는다.
  - 과해지지 않게 하는 규칙: 기준은 사용자 요청 원문과 완료 기준 표뿐이다. 관점마다 지적은 3개까지, 근거(요청 문장이나 기준 id)가 없는 지적과 신뢰도 낮은 지적은 버린다. 일을 **줄이거나 그대로인** 지적만 architect가 계획에 반영하고(합쳐서 3개까지) plan-checker가 다시 검사한다. 일을 **늘리는** 지적은 반영하지 않는다.
  - 방향이 틀어지지 않게 하는 규칙: 점검은 한 번이고 반복하지 않는다. 새 기능·다른 방향은 지적이 아니다. 반영 뒤에도 요구와 완료 기준이 그대로인지 plan-checker가 본다.
  - 반영한 것과 늘어나는 제안은 묻지 않는다. 끝 보고에 각각 한 줄로만 남긴다([AUTO]). 사용자가 그 제안을 하라고 하면 새 요청으로 다룬다.
- **[DONE] 완료 기준.** architect가 PLAN.md에 쓰는 완료 기준 표(행마다 종류 `명령`·`화면`·`사람`)가 이 run의 "끝"이다. qa는 그 표를 그대로 실행한다.
  - `plan` 질문에는 [AUTO]의 두 줄("태스크 N개, 완료 기준 N개(자동 M, 사람 K)" 포함)만 적는다. `사람` 행 목록과 예상 비용은 적지 않는다.
  - `사람` 행은 run 중간에 묻지 않는다. qa가 `RUN_DIR/USER_CHECK.md`에 모아 둔다. `check ship`이 PASS이면 묻지 않고 합치고, USER_CHECK.md의 행은 따라 할 단계와 함께 `.orbit/USER_TODO.md`로 옮긴다([AUTO]). 사용자가 해 보고 문제를 알려 오면 새 요청으로 다룬다(크기대로 트랙을 고른다. quick이면 engineer부터).
  - build 중에 기준을 바꿔야 하면(기준이 틀렸거나 빠짐) 범위 넓히기 절차와 같다: architect가 표를 고치고 plan-checker → 사용자 `plan` 재승인. qa나 engineer가 기준을 낮춰 통과시키지 않는다.
- **범위 잠금**: PLAN.md 태스크 표의 파일 칸이 build 중 쓰기 범위를 잠근다. 훅이 그 합집합 밖의 Edit·Write를 막는다(`gate` 스킬 "실제 강제 범위"). PLAN.md는 architect만 쓴다(Lead도 못 고친다).
  - **범위 넓히기 절차**: 막힘 → Lead가 사용자에게 보고(막은 역할이 사유·파일을 Lead에게 전한다) → architect가 PLAN.md 수정 → plan-checker → 사용자 `plan` 재승인 → build. Lead가 PLAN.md를 직접 고치거나 우회하지 않는다.
  - **디버거 보고**: debugger가 계획 밖 파일 버그를 DEBUG.md로 보고하면 Lead는 파일·원인·제안 수정을 사용자에게 전하고 범위 넓히기 여부를 묻는다.
- **[STOP] 묻는 지점은 정해져 있다.** Lead가 run 중간에 사용자에게 묻는 것은 (1) 아래 승인 표의 지점, (2) 범위·완료 기준을 넓히거나 바꿀 때, (3) 루프 한도에 닿았을 때, (4) 체크포인트에 막혀 진행할 수 없을 때, (5) 요청이 두 가지로 읽히고 어느 쪽이냐에 따라 결과가 달라질 때뿐이다. 그 밖의 선택(이름, 위치, 사소한 동작)은 가장 작고 되돌리기 쉬운 쪽으로 정하고 `RUN_DIR/DECISIONS.md`에 한 줄씩 적는다(끝 보고에는 결과가 달라지는 결정만 한 줄로 적는다). 물을 것이 여럿이면 한 번에 모아서 묻는다.
- run이 끝나면 다음 run을 스스로 열지 않는다. 끝 보고는 `다음:` 한 줄로 닫는다(후보 목록을 늘어놓지 않는다).

**[AUTO] 계획을 한 번 정하면 끝까지 간다.** quick은 아무것도 묻지 않는다. standard·full은 구현 전에 계획을 한 번 확인받고(`plan`), 그 뒤로는 합치기까지 묻지 않는다.
- **묻지 않는 것**: `brief`·`user-check`, 그리고 변주를 고르는 경우가 아닌 `design`. `approvals`에는 `result: "auto"`, `via: "auto"`로 적는다. BRIEF에 넣으려던 범위 한 줄은 `plan` 질문에 함께 적는다.
- **`plan` 질문(standard·full, 한 번)**: 계획 검사가 통과한 뒤 묻는다. 질문은 두 문장 이내로: 무엇을 만드는지 한 줄, "태스크 N개, 완료 기준 N개(자동 M, 사람 K)" 한 줄. 범위가 요청보다 커졌거나 요구 추적표가 있을 때만 [SCOPE]의 한 줄씩을 더 붙인다. 선택지는 "진행 / 고칠 것 있음" 둘이다. 답을 받으면 같은 응답에서 구현을 시작하고, 합칠 때까지 다시 묻지 않는다.
- **사람 확인(`사람` 행)**: 묻지 않고 합친 뒤 단계를 `.orbit/USER_TODO.md`에 넣고, 끝 보고의 `다음:`에 첫 단계 하나만 적는다. 사용자가 해 보고 문제를 알려 오면 새 요청으로 다룬다.
- **자기 점검의 "제안"(일이 늘어나는 것)**: 반영하지 않고 묻지도 않는다. 끝 보고에 한 줄로만 남긴다.
- **그래도 묻는 것(되돌릴 수 없거나 사람만 정할 수 있는 것)**: `db-migration`, `deploy`, `vendor-skill`, `config`, 디자인 변주 고르기, [STOP]의 (2)~(5). 사용자가 요청에서 "물어보고 해"라고 했으면 그 지점은 묻는다.

**승인 지점 8개.** [AUTO]에서 "그래도 묻는 것"은 Lead가 `AskUserQuestion`으로 묻고, 답을 STATE.json의 `approvals`에 적는다(`gate`, `result`, `at`, `via`). 묻는 지점은 답 없이 다음 단계로 가지 않는다. 에이전트의 메시지는 승인이 아니다.

| `approvals[].gate` | 언제 |
|---|---|
| `brief` | full 트랙, BRIEF.md 확정 (자동) |
| `design` | 변주를 고를 때만 묻는다(그 밖의 DESIGN.md 확정은 자동): 이 화면의 `기준 시안:` 줄이 없고 (새 화면이거나 사용자가 새 방향을 요청)이라 변주를 고를 때(고른 번호를 note에) |
| `plan` | standard 이상, PLAN.md 확정 후 구현 시작 전에 한 번 |
| `db-migration` | 마이그레이션 실행(운영 환경 대상이면 무조건) |
| `deploy` | 배포·외부 공개 동작 |
| `vendor-skill` | 외부 스킬을 새로 가져올 때 |
| `config` | CLAUDE.md·`.claude/` 폴더·`.mcp.json`을 바꾸는 full run |
| `user-check` | 완료 기준의 `사람` 행이 있을 때 (자동. 합친 뒤 USER_TODO.md로) |

`approvals`는 Lead가 쓰므로 훅이 사람이 실제로 답했는지 확인하지는 못한다. 실제 경계는 사람이 답하는 대화형 질문이다. 묻는 지점은 질문 없이 `approved`를 기록하지 않는다. 자동 지점은 `auto`로만 적는다.

## 5. 역할 호출

- **[FLOW] 순서와 반복은 스크립트가 돈다.** Workflow 도구가 있으면 역할을 하나씩 부르지 않고 플러그인의 조율 스크립트를 쓴다(플러그인 루트는 gate 스킬에 보이는 `gate.mjs` 경로에서 `hooks/gate.mjs`를 뗀 것). 스크립트가 병렬 호출·되돌림·한도·모델 고르기([MODEL])를 맡고, Lead는 그 사이의 승인·STATE 기록·체크포인트 확인만 한다.
  - 계획: `Workflow({ scriptPath: "<플러그인 루트>/workflows/plan.mjs", args: { run, track, runDir, goal, read, maxLoops, models, rules } })`. `goal`은 사용자 요청 원문(BRIEF가 있으면 "BRIEF.md대로 계획한다"), `read`는 먼저 읽을 산출물의 절대 경로 목록, `maxLoops`는 `budget.loops.plan`, `models`는 team.yaml의 `models`(없으면 생략)다. 돌려주는 `{ verdict, loops, stopped, tasks, criteria, failures }`로 STATE(`loops.plan`, `tasks`)를 갱신하고 `check plan`을 실행한다. `criteria`의 숫자와 `human` 목록을 `plan` 승인 질문에 쓴다([DONE]). PLAN.md를 통째로 읽지 않는다.
  - 구현~검증: `plan` 확인 뒤 `Workflow({ scriptPath: "<플러그인 루트>/workflows/run.mjs", args: { run, track, runDir, branch, pluginRoot, tasks, reviewers, security, limits, loops, models, rules } })`. `tasks`는 계획 스크립트가 돌려준 것 그대로, `reviewers`는 아래 review 규칙으로 고른 역할 이름 목록, `security`는 full이면 true, `limits`는 `budget.loops`다. UI run은 `phases: ["build"]`로 구현만 돌리고, 아래 디자인 루프를 한 뒤 `phases: ["review", "verify"]`와 지금까지의 `loops`를 넘겨 다시 부른다.
  - 돌아오면: `review.text`를 고치지 않고 그대로 `RUN_DIR/REVIEW.md`에 Write하고, STATE(`stage`, `loops`, `tasks`)를 갱신하고, `check review`·`check verify`(full은 `check security`)를 실행한다. 스크립트가 돌려준 판정은 참고이고 판정의 근거는 `check` 출력이다. 둘이 다르면 `check`를 따르고 그 역할을 다시 부른다.
  - `stopped`가 있으면 그 사유를 사용자에게 보고한다(한도 도달, 구현 실패, 미검증만 남음, 응답 없음). 한도를 넘겨 다시 돌리지 않는다.
  - 스크립트가 도는 동안 STATE의 `stage`는 바뀌지 않는다(끝난 뒤 Lead가 쓴다). 화면의 단계 줄은 그동안 멈춰 보이고 도는 에이전트 목록은 그대로 보인다.
  - Workflow는 작업 폴더나 읽기 폴더로 추가된 곳의 스크립트만 받는다. 오르빗 앱은 플러그인 폴더를 읽기 폴더로 넘긴다(쓰기는 체크포인트가 막는다). "scriptPath must be …" 오류가 나면 그 파일을 Read해 내용을 `script` 입력으로 통째 넘긴다. Read도 안 되면 아래 방식으로 한다.
  - Workflow 도구가 없거나 스크립트가 시작되지 않으면 아래 방식(역할을 직접 호출)으로 한다. quick·시험판·디자인 루프·librarian 마무리는 직접 호출한다.
- 호출 프롬프트는 `handoff` 스킬의 형식만 쓴다. 대화 내용을 요약해 넘기지 않는다. 산출물 경로를 넘긴다.
- 각 역할은 새 컨텍스트의 서브에이전트다. 같은 역할을 다시 부를 때도 새로 부른다.
- **[PARALLEL]** 병렬 호출은 Agent 호출 여러 개를 **한 메시지에** 넣는 것이다. 하나를 부르고 결과를 받은 뒤 다음을 부르면 직렬이다(실측: 서브에이전트가 돈 시간의 77%가 하나만 돌던 시간이었다). 서로의 결과를 기다리지 않는 호출은 항상 한 메시지에 묶는다: 같은 웨이브의 engineer 전부, 리뷰어 패널 전원, designer와 data, full 트랙의 qa와 security(둘은 같은 커밋을 본다. qa가 실패해 커밋이 바뀌면 security도 다시 부른다).
- Lead는 긴 산출물(PLAN.md·DESIGN.md·BRIEF.md)을 통째로 Read하지 않는다. 판정은 `check` 출력으로 보고, 승인 질문에 필요한 절(목표·태스크 표·위험)만 줄 범위로 읽는다. 읽은 것은 세션이 끝날 때까지 턴마다 다시 읽힌다.
- 역할을 직접 부를 때(Workflow를 쓸 수 없을 때)의 구현 웨이브·worktree 격리·리뷰 파일 준비 절차는 이 스킬 폴더의 `manual.md`에 있다. 그때만 Read한다.
- review: diff에 맞는 리뷰어만 고른다(아래 규칙). 조율 스크립트에는 고른 역할 이름을 `reviewers`로 넘긴다.
  - **[REVIEW-MAX2]** standard 트랙의 리뷰는 최대 2명이다: reviewer-correctness와, diff에 가장 맞는 리뷰어 1명. full 트랙은 최대 3명이다: reviewer-correctness, reviewer-tests, 그리고 diff에 가장 맞는 1명(하네스·설정이 바뀌면 reviewer-rules, 그 밖에는 아래 조건부 중 하나나 reviewer-maintainability). 하네스 agents·skills 본문이 바뀐 standard run(다른 파일이 같이 바뀌어도 H8 대상이 없으면)의 두 번째 리뷰어는 reviewer-rules다(관문 약화를 본다).
  - **수정 권고는 이 run에서 고치지 않는다.** 리뷰가 PASS면(차단 0) 권고·참고 때문에 engineer를 다시 부르지 않는다(커밋이 바뀌면 qa·security를 전부 다시 돌려야 한다. 실측: 권고 3건 반영에 engineer·qa·security가 한 번씩 더 돌았다). 끝 보고에 "리뷰 권고 n건: REVIEW.md" 한 줄만 남긴다.
  - 세 번째 리뷰어 후보(full 트랙, 켜진 것 중 하나만): reviewer-performance(성능 민감 코드), reviewer-accessibility(UI 변경), reviewer-data(DB·마이그레이션 변경, data 역할이 꺼져 있을 때 최소 점검), reviewer-idiom(`profile.json`의 `stack`에 맞는 언어·프레임워크 관용구).
- qa: GOAL에 플러그인 루트 절대 경로(gate 스킬에 보이는 `gate.mjs` 경로에서 `hooks/gate.mjs`를 뗀 것)를 적는다. 브라우저 도구가 없는 세션에서 qa가 `scripts/browse.mjs`로 화면을 직접 조작한다. "브라우저 도구가 없어 사용자 점검으로 넘김"은 이 수단을 써 본 뒤에만 한다.
- designer·data·devops·security-deep·qa-mobile은 §1 병합 결과가 켜짐일 때만 부른다.
- 사용자 틀(designer가 켜진 UI 작업): Lead가 gate 스킬에 보이는 `gate.mjs` 절대 경로에서 `hooks/gate.mjs`를 뗀 플러그인 루트를 구하고, 그 아래 `design/house/README.md`가 있는지 Glob으로만 확인하며 README 본문은 읽지 않는다(Windows도 같은 방식). 있고 프로젝트 `design/DESIGN.md`가 `사용자 틀: 쓰지 않음`이 아니면 designer(설계·시각 리뷰)와 사용자 틀 복사 태스크 engineer의 READ에 틀 폴더 절대 경로를 넣는다. 없거나 플러그인 루트를 확인하지 못했으면 넣지 않고(designer는 틀 없음으로 진행) 확인하지 못한 경우는 사용자에게 알린다. designer가 변주를 만들었으면(새 화면·새 방향일 때만) DESIGN 승인 질문에 `design/variants/<run-id>.html` 경로와 브라우저로 여는 법을 적고, 사람이 고른 번호를 GOAL에 주어 designer를 다시 불러 기준 화면을 프로젝트 `design/DESIGN.md`에도 기록하게 한다.
- 시각 리뷰와 디자인 루프(designer가 켜진 UI run만): 이 스킬 폴더의 `design-loop.md`를 Read하고 그대로 따른다. qa와 designer를 부를 때의 GOAL 표기, 회차·한도·원복 순서가 거기 있다. UI 변경이 없는 run은 읽지 않는다.

## 6. 루프와 한도

| 루프 | 기본 한도 | 넘으면 |
|---|---|---|
| architect ⇄ plan-checker | 3회 | 멈추고 사용자에게 쟁점 보고 |
| reviewer → engineer | 3회 | 멈추고 사용자에게 쟁점 보고 |
| qa 실패 → debugger(원인 조사·수정) → qa 재검증 | 2회 | 멈추고 사용자에게 보고 |
| security 차단 이슈 → engineer | 2회 | 멈추고 사용자에게 보고 |
| qa+designer 디자인 미달 → engineer | 2회 | 멈추고 사용자에게 남은 지적과 DESIGN.md 회차 절 경로 보고 |

한도는 `team.yaml`의 `budget.loops`(`plan`, `review`, `debug`, `security`, `design`)가 있으면 그 값이고, 없으면 위 기본값이다. 횟수는 STATE.json `loops`에 센다. 이것은 Lead가 지키는 지시 수준의 한도이며 훅이 강제하지 않는다. 한도를 넘겼는데 계속 돌리지 않는다. `budget.run_usd`·`day_usd`는 오르빗 엔진 몫이라 Lead는 읽기만 한다.

## 7. 관문 판정

단계를 넘기기 전에 `gate` 스킬대로 관문 명령을 실행하고 출력을 그대로 믿는다. 서브에이전트의 "끝났습니다"는 증거가 아니다.

## 8. 끝내기

`check ship`은 VERIFY(full은 SECURITY도)의 COMMIT과 run 브랜치 해시를 대조한다. librarian의 기록 커밋은 `CHANGELOG*`·`docs/**`만 바꾼다. librarian의 마무리(COMMIT 뒤)에서는 ROADMAP.md를 고치지 않는다. 빠졌으면 보고만 한다. `check ship`이 전부 PASS면 librarian을 불러(GOAL에 Lead가 방금 실행해 PASS를 본 `check ship` 명령을 `$`·변수 없는 절대 경로 그대로 적는다. 그 경로는 체크포인트 막힘 메시지에도 적혀 있다. librarian 셸은 이 형태만 허용된다) main 머지·문서·배운 것 기록을 맡긴다(quick 트랙은 librarian 없이 Lead가 묻지 않고 `git merge --no-ff orbit/<id>`로 합친다. 체크포인트가 통과한 커밋만 받는다. `사람` 행이 있어도 묻지 않는다). quick 트랙의 배운 것 기록: DEBUG.md가 있거나 qa FAIL·되돌림이 있었으면, `check ship` 전에 engineer를 불러 handoff WRITE를 `docs/solutions/<주제>.md` 하나로 하고 librarian 형식(같은 주제면 덧붙임)으로 쓰게 한다. 토큰·비밀값·개인 경로는 지운다. 그다음 그 파일만 커밋한다. 문서만 바뀐 quick은 VERIFY·COMMIT 없이 Lead가 `git merge --no-ff orbit/<id>` 뒤 `check ship`의 `PASS docs-only`를 확인하고 `stage: "done"`으로 쓴다(ff·squash 머지는 기준점이 없어 done이 막힌다). 배포가 포함되면 `deploy` 승인 뒤에만 진행한다. 사용자에게는 lead의 보고 규칙대로 8줄 이내로 보고하고 마지막 줄은 `다음:`이다. push는 사용자가 직접 한다.

**[GUARD]** 사용자가 권한 확인 없이(자동 승인으로) 돌리고 싶다고 하면, 먼저 git 쪽 강제를 사용자가 직접 설치하게 안내한다: 자기 터미널에서 `node <플러그인 루트>/scripts/git-guard.mjs install`(확인은 `status`). 에이전트는 설치·제거할 수 없다. 설치돼 있어도 격리는 아니라는 점(gate 스킬의 잔여)을 함께 알린다.

**[TUNE]** 사용자가 하네스 점검을 요청하거나 지난 점검 뒤 run이 10개 쌓였으면 `orbit:tune` 스킬대로 제안을 만든다(스스로 적용하지 않는다).

**[COST] 숫자로 닫는다(standard·full만).** run을 done으로 닫기 전에 Lead가 `node <플러그인 루트>/scripts/run-cost.mjs --run <run-id>`를 저장소 루트에서 한 번 실행하고(플러그인 루트는 gate 스킬에 보이는 `gate.mjs` 절대 경로에서 `hooks/gate.mjs`를 뗀 것. 인자는 `--run <id>`·`--all`·`--json`만 통과한다), 출력의 합계·Lead·막힘 세 줄을 `RUN_DIR/COST.md`에 Write한다. 합계는 COST.md에만 두고 끝 보고에는 넣지 않는다(사용자가 물으면 답한다). 막힘이 10회 이상이거나, Lead 비중이 40% 이상이거나(합계가 환산 0.5M 미만인 작은 run은 이 조건을 보지 않는다), 되돌림이 한도에 닿았으면 `.orbit/HARNESS_ISSUES.md`에 무엇이 튀었는지와 run-id를 한 줄 남긴다(하네스를 직접 고치지 않는다). 이 스크립트는 세션 로그에서 숫자(토큰·역할·횟수)만 세고 본문은 출력하지 않는다. 값은 추정이다.
