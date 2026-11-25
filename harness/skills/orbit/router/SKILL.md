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

- `.orbit/profile.json`: researcher가 쓴 프로젝트 프로필(`stack`, `signals`). 없거나 낡았으면(`verify` 키가 없는 것 포함) researcher를 먼저 부른다.
- `.orbit/team.yaml`: 사용자나 오르빗 UI가 쓴다. 에이전트는 쓰지 않는다(관문이 막는다). 형식은 `version`, `roles`, `models`, `track`, `budget`, `rules`.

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
| architect | full·보안 민감·새 구조는 최상, standard는 어려움, quick은 보통 |
| product | 어려움 |
| researcher | 보통 |
| plan-checker | full은 어려움, 그 밖은 보통 |
| engineer · librarian | PLAN.md 태스크 표의 `등급` 칸대로. 칸이 없으면 보통, 직행은 가벼움 |
| debugger | 어려움 |
| reviewer-correctness · security | 어려움 |
| 그 밖의 reviewer | full은 어려움, 그 밖은 보통 |
| qa · devops | 보통 |

3. 올리기: 같은 일이 되돌아오면(계획 검사 실패, 리뷰 차단, 검증 실패) 그다음 호출은 한 등급 올린다. 최상이 끝이다. run 안에서 내리지는 않는다.
4. 기본과 다르게 골랐으면 STATE `history`에 한 줄 적는다(예: `engineer T3: 어려움 — 동시성`).

## 2. 트랙 선택 (작은 쪽부터 의심)

| 트랙 | 언제 | 순서 |
|---|---|---|
| quick | 버그 하나, 작은 수정, 파일 1~3개 | architect(간단 계획) → engineer(로드맵 갱신 포함) → qa → (배운 것이 있으면) engineer가 `docs/solutions/<주제>.md` 기록 (UI 수정이면 designer 시각 리뷰와 디자인 루프 추가). main 대비 문서만 바뀐 run(하네스 agents·skills `.md` 포함, 판정 기준은 gate 스킬)은 qa를 생략할 수 있다: Lead가 `git merge --no-ff orbit/<id>` 뒤 `check ship`의 `PASS docs-only`를 확인하고 done으로 쓴다 |
| standard | 일반 기능 | (researcher) → architect ⇄ plan-checker → engineer ×N → reviewer(최대 2명) → qa → librarian. 프로필·작업에 따라 designer·data·devops 추가 |
| full | 새 프로젝트, 큰 기능, 보안 민감(인증·결제·개인정보·외부 입력·토큰·에이전트 설정(H8 대상)) | 전체: (researcher) → product → designer/data(병렬) → architect ⇄ plan-checker → engineer ×N → reviewer 패널 → qa → security → devops(배포가 있을 때) → librarian |

- 애매하면 사용자에게 한 줄로 묻는다. 작업 중 규모가 커지면 트랙을 올리고 STATE.json에 이유를 적는다.
- **[DIRECT] 직행(quick의 가장 작은 꼴).** 파일 1~2개의 기계적인 변경(버전 숫자, 오타·문구, 설정값, 이름 바꾸기)이고 로직이 바뀌지 않으면 architect를 부르지 않는다. Lead가 handoff GOAL에 할 일, 손댈 파일, 완료 기준 1~2개(`명령` 종류: 실행할 명령과 기대 결과)를 직접 적어 engineer(등급 `가벼움`) → qa 순서로 끝낸다. STATE의 `track`은 `quick`이고 `history`에 `direct`라고 적는다. PLAN.md가 없어 범위 잠금이 걸리지 않으므로 qa가 GOAL에 적힌 파일만 바뀌었는지 본다. 하다 보니 로직을 고쳐야 하면 멈추고 quick으로 올린다(architect부터).
- **[SPIKE] 시험판.** 써 봐야 쓸모를 알 수 있는 기능(새 화면, 새 조작 방식, 새 흐름)이고 standard 이상이 될 일이면, 계획 전에 한 줄로 묻는다: "반나절짜리 시험판으로 먼저 볼까요, 바로 만들까요?" 시험판은 버리는 코드다.
  - run-id 끝에 `-spike`를 붙이고 브랜치는 `orbit-spike/<run-id>`로 한다(체크포인트가 `orbit/<id>`가 아닌 브랜치의 머지를 막으므로 main에 들어가지 않는다). `track`은 `quick`이다.
  - engineer 한 명이 테스트·예외 처리·문서 없이 핵심 동작만 만든다. qa는 검증하지 않고 띄워서 스크린샷과 써 보는 법만 `RUN_DIR/SPIKE.md`에 적는다.
  - Lead는 SPIKE.md 위치를 알리고 "계속 만들기 / 고쳐서 만들기 / 그만두기"를 묻는다. 답을 `history`에 `spike 끝: <결정>`으로 적고 `stage: "cancelled"`로 닫는다. 만들기로 하면 정식 run을 main에서 새로 연다. 시험판 코드는 참고만 하고 가져오지 않는다.
- **[ROADMAP]** 로드맵(`ROADMAP.md`) 갱신 규칙.
  - 위치: `.git`(폴더 또는 파일)이 있는 저장소 최상위의 `ROADMAP.md`. git 저장소가 아니면 작업(세션) 폴더 최상위. 하위 폴더에는 만들지 않는다.
  - 시점: COMMIT(VERIFY·SECURITY) 전 build 웨이브. COMMIT 뒤에는 `CHANGELOG*`·`docs/**`만 바꿀 수 있어서 그 뒤에 고치면 출고가 막힌다.
  - 담당: standard·full은 architect가 PLAN에 로드맵 태스크를 항상 넣는다(engineer가 맡고, librarian도 가능). quick은 하나뿐인 engineer 태스크에 포함한다. 문서만 바꾸는 run이면 그 문서 태스크에 포함한다.
  - 할 일: 끝낸 항목은 `[x]`로 바꾸고, 없는 항목은 추가한다. 파일이 없으면 묻지 않고 코드·문서를 보고 만든다.
  - 예외: 로드맵과 무관한 사소한 수정(오타·문구)은 건너뛴다. `ROADMAP.md`는 `*.md`이므로 quick 문서 전용 판정을 깨지 않는다.
  - 미룸: 요구 추적표에서 범위 밖으로 뺀 요구는 기본으로 `- [ ]` 항목(나중에 할 일)으로 남긴다. 이미 있으면 다시 넣지 않는다. 사용자가 "안 한다"고 명시한 요구만 취소선(`- ~~항목~~ — 제외(사용자 결정: 이유)`)으로 적는다. 이 규칙을 바꿀 때는 architect 로드맵 항목도 함께 고친다. 이 저장소의 일이 아닌 행(절차·답변·다른 저장소 일)은 넣지 않는다.
- **[REQ]** 요구 추적표(product가 BRIEF에 쓰는 표) 적용 트랙.
  - full: 항상 적용한다. BRIEF 승인 질문에 N/M/K 줄을 붙인다(§4 [SCOPE]).
  - standard: 요청이 요구 문서(스펙·요구 목록)를 구현하라고 가리킬 때만 적용한다. 그때는 architect 전에 product를 부르고, N/M/K 줄은 PLAN 승인 질문에 붙인다(standard에는 BRIEF 승인이 없다).
  - quick: 적용하지 않는다. 요구 문서를 구현하라는 요청은 quick으로 분류하지 않는다.
- **트랙 상향(H8)**: CLAUDE.md, `.claude/` 폴더, `.mcp.json`, `harness/hooks/`(관문), 플러그인 매니페스트(`.claude-plugin/`)를 바꾸거나 외부 스킬을 들이는 작업은 항상 full이다. 관문은 full 트랙과 `config` 승인이 없으면 CLAUDE.md·`.claude/` 폴더·`.mcp.json` 쓰기를 막는다. 플러그인의 agents·skills 본문(.md)만 바꾸는 작업은 full 강제가 아니고 크기대로 트랙을 고른다([REVIEW-MAX2] 참고).

## 3. run 만들기

**[FRESH] run 하나에 Lead 세션 하나.** Lead 세션은 턴마다 쌓인 대화 전체를 다시 읽는다. run을 한 세션에 이어 붙이면 턴마다 드는 비용이 커지고 앞의 지시가 흐려진다(실측: 한 세션에 run 29개를 이었을 때 Lead가 전체 비용의 절반을 썼다).
- 이 세션에서 이미 run 하나를 끝냈으면 새 run을 열지 않는다. 사용자에게 "새 세션에서 시작하면 더 싸고 정확합니다"와 함께 요청 원문을 그대로 적어 주고, 새 세션에서 다시 요청하게 한다(오르빗 앱은 세션 칸의 `새로 시작`). 사용자가 이 세션에서 계속하라고 하면 그대로 따른다.
- 예외: 방금 끝낸 run에 딸린 버전 올리기·오타 수정 같은 quick run은 같은 세션에서 연다.
- **이어받기**: 새 세션에서 `.orbit/current`가 가리키는 run의 STATE.json `stage`가 `done`·`cancelled`가 아니고 사용자가 그 run을 이어 가라고 하면, STATE.json과 지금 단계에 필요한 산출물만 읽고 그 단계부터 진행한다. 앞 단계의 산출물과 지난 대화는 다시 읽지 않는다. 상태는 STATE.json이 들고 있다.

1. run-id: `YYYYMMDD-짧은-슬러그` (영문 소문자·숫자·하이픈).
2. `.orbit/runs/<run-id>/STATE.json` 작성, `.orbit/current`에 run-id 한 줄.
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

흐름: 요청 → Lead(트랙·역할 선택) → researcher(profile.json이 없거나 조사가 필요할 때) → product → designer · data(병렬) → architect ⇄ plan-checker → **PLAN 승인** → engineer ×N(웨이브) → (UI 변경이면 디자인 루프: qa+designer ⇄ engineer, §5) → reviewer → qa(실패 시 debugger → engineer) → security → devops(배포가 포함될 때) → librarian.

**[SCOPE] 범위 고정.**
- BRIEF는 사용자 요청을 가장 작은 버전으로 자른다. 요청에 없던 기능·화면·명령·의존성은 "범위 밖"이나 쟁점으로만 둔다.
- BRIEF 승인 뒤에 범위를 넓히는 변경(새 기능, 새 화면 상태, 새 명령, 새 의존성)은 그 run 안에서 하지 않는다. 필요하면 사용자에게 묻고, 답이 없으면 후속 목록에만 적는다. 버그·보안·접근성 수정처럼 승인된 범위 안의 품질 수정은 예외다.
- 승인 질문(BRIEF·DESIGN·PLAN)에는 처음 요청 대비 범위가 얼마나 커졌는지 한 줄을 함께 적는다(예: "요청: 저장 / 이번 범위: 저장 + 상한 3종 + Rust 명령 4개").
  - 요구 추적표가 있으면 같은 질문에 "요구 N개 중 이번 M개, 제외 K개(목록)" 한 줄을 넣는다. full은 BRIEF 승인, product를 부른 standard는 PLAN 승인에 붙인다. 제외 K개가 10개 이하면 전부 ID+한 줄로 적고, 넘으면 처음 10개만 적고 "나머지 K-10개는 BRIEF 요구 추적표 참조"를 덧붙인다. N/M/K 숫자는 항상 적는다.
- **[DONE] 완료 기준.** architect가 PLAN.md에 쓰는 완료 기준 표(행마다 종류 `명령`·`화면`·`사람`)가 이 run의 "끝"이다. qa는 그 표를 그대로 실행한다.
  - `plan` 승인 질문에 "완료 기준 N개: 자동 M개, 사람 확인 K개"와 `사람` 행 전부(id + 한 줄)를 적는다. 사용자는 여기서 기준과 사람 확인 목록을 한 번에 본다. quick은 plan 승인이 없으므로 끝의 머지 질문에 같은 줄을 적는다.
  - `사람` 행은 run 중간에 묻지 않는다. qa가 `RUN_DIR/USER_CHECK.md`에 모아 둔다. `check ship`이 PASS이고 USER_CHECK.md에 행이 있으면, 머지 전에 한 번만 묻는다: 목록과 따라 할 단계를 보여 주고 "확인했음 / 머지 먼저 하고 나중에 확인 / 문제 있음"을 고르게 한다. 답을 `approvals`에 `user-check`로 적는다. "문제 있음"이면 그 내용을 qa 실패처럼 다룬다(debugger → engineer).
  - build 중에 기준을 바꿔야 하면(기준이 틀렸거나 빠짐) 범위 넓히기 절차와 같다: architect가 표를 고치고 plan-checker → 사용자 `plan` 재승인. qa나 engineer가 기준을 낮춰 통과시키지 않는다.
- **범위 잠금**: PLAN.md 태스크 표의 파일 칸이 build 중 쓰기 범위를 잠근다. 훅이 그 합집합 밖의 Edit·Write를 막는다(`gate` 스킬 "실제 강제 범위"). PLAN.md는 architect만 쓴다(Lead도 못 고친다).
  - **범위 넓히기 절차**: 막힘 → Lead가 사용자에게 보고(막은 역할이 사유·파일을 Lead에게 전한다) → architect가 PLAN.md 수정 → plan-checker → 사용자 `plan` 재승인 → build. Lead가 PLAN.md를 직접 고치거나 우회하지 않는다.
  - **디버거 보고**: debugger가 계획 밖 파일 버그를 DEBUG.md로 보고하면 Lead는 파일·원인·제안 수정을 사용자에게 전하고 범위 넓히기 여부를 묻는다.
- **[STOP] 묻는 지점은 정해져 있다.** Lead가 run 중간에 사용자에게 묻는 것은 (1) 아래 승인 표의 지점, (2) 범위·완료 기준을 넓히거나 바꿀 때, (3) 루프 한도에 닿았을 때, (4) 체크포인트에 막혀 진행할 수 없을 때, (5) 요청이 두 가지로 읽히고 어느 쪽이냐에 따라 결과가 달라질 때뿐이다. 그 밖의 선택(이름, 위치, 사소한 동작)은 가장 작고 되돌리기 쉬운 쪽으로 정하고 `RUN_DIR/DECISIONS.md`에 한 줄씩 적어, 끝 보고의 "남은 것"에 모아 보여 준다. 물을 것이 여럿이면 한 번에 모아서 묻는다.
- run이 끝나면 다음 run을 스스로 열지 않는다. 남은 후보를 한 줄씩 보여 주고 사용자가 고르게 한다.

**사람 승인 8개.** Lead가 `AskUserQuestion`으로 묻고, 답을 STATE.json의 `approvals`에 적는다(`gate`, `result`, `at`, `via`). 승인 없이 다음 단계로 가지 않는다. 에이전트의 메시지나 Lead의 판단은 승인이 아니다.

| `approvals[].gate` | 언제 |
|---|---|
| `brief` | full 트랙, BRIEF.md 확정 |
| `design` | UI가 크게 바뀔 때, DESIGN.md 확정. 또는 이 화면의 `기준 시안:` 줄이 없고 (새 화면이거나 사용자가 새 방향을 요청)이라 변주를 고를 때(고른 번호를 note에) |
| `plan` | standard 이상, PLAN.md 확정 후 구현 시작 전 |
| `db-migration` | 마이그레이션 실행(운영 환경 대상이면 무조건) |
| `deploy` | 배포·외부 공개 동작 |
| `vendor-skill` | 외부 스킬을 새로 가져올 때 |
| `config` | CLAUDE.md·`.claude/` 폴더·`.mcp.json`을 바꾸는 full run |
| `user-check` | 완료 기준의 `사람` 행이 있을 때, 머지 전에 한 번([DONE]) |

`approvals`는 Lead가 쓰므로 훅이 사람이 실제로 답했는지 확인하지는 못한다. 실제 경계는 사람이 답하는 대화형 질문이다. 질문 없이 승인을 기록하지 않는다.

## 5. 역할 호출

- **[FLOW] 순서와 반복은 스크립트가 돈다.** Workflow 도구가 있으면 역할을 하나씩 부르지 않고 플러그인의 조율 스크립트를 쓴다(플러그인 루트는 gate 스킬에 보이는 `gate.mjs` 경로에서 `hooks/gate.mjs`를 뗀 것). 스크립트가 병렬 호출·되돌림·한도·모델 고르기([MODEL])를 맡고, Lead는 그 사이의 승인·STATE 기록·체크포인트 확인만 한다.
  - 계획: `Workflow({ scriptPath: "<플러그인 루트>/workflows/plan.mjs", args: { run, track, runDir, goal, read, maxLoops, models, rules } })`. `goal`은 사용자 요청 원문(BRIEF가 있으면 "BRIEF.md대로 계획한다"), `read`는 먼저 읽을 산출물의 절대 경로 목록, `maxLoops`는 `budget.loops.plan`, `models`는 team.yaml의 `models`(없으면 생략)다. 돌려주는 `{ verdict, loops, stopped, tasks, criteria, failures }`로 STATE(`loops.plan`, `tasks`)를 갱신하고 `check plan`을 실행한다. `criteria`의 숫자와 `human` 목록을 `plan` 승인 질문에 쓴다([DONE]). PLAN.md를 통째로 읽지 않는다.
  - 구현~검증: 승인 뒤 `Workflow({ scriptPath: "<플러그인 루트>/workflows/run.mjs", args: { run, track, runDir, branch, pluginRoot, tasks, reviewers, security, limits, loops, models, rules } })`. `tasks`는 계획 스크립트가 돌려준 것 그대로, `reviewers`는 아래 review 규칙으로 고른 역할 이름 목록(quick은 빈 목록), `security`는 full이면 true, `limits`는 `budget.loops`다. UI run은 `phases: ["build"]`로 구현만 돌리고, 아래 디자인 루프를 한 뒤 `phases: ["review", "verify"]`와 지금까지의 `loops`를 넘겨 다시 부른다.
  - 돌아오면: `review.text`를 고치지 않고 그대로 `RUN_DIR/REVIEW.md`에 Write하고, STATE(`stage`, `loops`, `tasks`)를 갱신하고, `check review`·`check verify`(full은 `check security`)를 실행한다. 스크립트가 돌려준 판정은 참고이고 판정의 근거는 `check` 출력이다. 둘이 다르면 `check`를 따르고 그 역할을 다시 부른다.
  - `stopped`가 있으면 그 사유를 사용자에게 보고한다(한도 도달, 구현 실패, 미검증만 남음, 응답 없음). 한도를 넘겨 다시 돌리지 않는다.
  - 스크립트가 도는 동안 STATE의 `stage`는 바뀌지 않는다(끝난 뒤 Lead가 쓴다). 화면의 단계 줄은 그동안 멈춰 보이고 도는 에이전트 목록은 그대로 보인다.
  - Workflow 도구가 없거나 스크립트가 시작되지 않으면 아래 방식(역할을 직접 호출)으로 한다. 직행·시험판·디자인 루프·librarian 마무리는 직접 호출한다.
- 호출 프롬프트는 `handoff` 스킬의 형식만 쓴다. 대화 내용을 요약해 넘기지 않는다. 산출물 경로를 넘긴다.
- 각 역할은 새 컨텍스트의 서브에이전트다. 같은 역할을 다시 부를 때도 새로 부른다.
- **[PARALLEL]** 병렬 호출은 Agent 호출 여러 개를 **한 메시지에** 넣는 것이다. 하나를 부르고 결과를 받은 뒤 다음을 부르면 직렬이다(실측: 서브에이전트가 돈 시간의 77%가 하나만 돌던 시간이었다). 서로의 결과를 기다리지 않는 호출은 항상 한 메시지에 묶는다: 같은 웨이브의 engineer 전부, 리뷰어 패널 전원, designer와 data, full 트랙의 qa와 security(둘은 같은 커밋을 본다. qa가 실패해 커밋이 바뀌면 security도 다시 부른다).
- Lead는 긴 산출물(PLAN.md·DESIGN.md·BRIEF.md)을 통째로 Read하지 않는다. 판정은 `check` 출력으로 보고, 승인 질문에 필요한 절(목표·태스크 표·위험)만 줄 범위로 읽는다. 읽은 것은 세션이 끝날 때까지 턴마다 다시 읽힌다.
- build: PLAN.md의 웨이브 단위로, 같은 웨이브의 태스크는 한 메시지에서 engineer를 병렬 호출한다.
  - 기본: 같은 웨이브의 태스크는 서로 다른 파일만 건드리므로 같은 체크아웃(run 브랜치)에서 병렬로 돌린다.
  - worktree 격리(같은 파일을 병렬로 건드려야 하거나 태스크가 클 때만, 의존성 설치와 첫 빌드가 worktree마다 필요해 비싸다): handoff에 `WORKTREE: .orbit/wt/<task>`와 `BRANCH: orbit-wt/<run-id>/<task>`를 준다. WORKTREE가 없으면 engineer가 만든다. 웨이브가 끝나면 Lead가 run 브랜치에서 `git merge --no-ff orbit-wt/<run-id>/<task>`. 충돌은 engineer에게 맡긴다.
  - 정리: 웨이브 머지 뒤 Lead가 engineer를 불러 루트(run 브랜치)에서 `git worktree remove <WORKTREE>` → `git branch -d orbit-wt/<run-id>/<task>` 순서로 정리한다. 정리 호출에는 WORKTREE를 주지 않는다(GOAL에 경로만 적는다). `worktree remove`가 거부되면 `--force`를 쓰지 말고 사유를 보고한다.
- review: diff에 맞는 리뷰어만 병렬 호출한다. reviewer-correctness·reviewer-tests는 호출 전에 Lead가 `RUN_DIR/reviews/<역할>.md`를 빈 내용으로 Write하고 그 파일을 WRITE로 준다. 나머지 리뷰어는 Write가 없어 최종 메시지로 받는다. → 리뷰 파일과 최종 메시지를 `gate` 스킬의 병합 규칙으로 REVIEW.md에 합친다.
  - **[REVIEW-MAX2]** standard 트랙의 리뷰는 최대 2명이다: reviewer-correctness와, diff에 가장 맞는 리뷰어 1명. 전체 패널(기본 4 + 조건부)은 full 트랙에서만 돌린다. 하네스 agents·skills 본문이 바뀐 standard run(다른 파일이 같이 바뀌어도 H8 대상이 없으면)의 두 번째 리뷰어는 reviewer-rules다(관문 약화를 본다).
  - full 트랙 기본 패널: reviewer-correctness, reviewer-tests, reviewer-maintainability, reviewer-rules.
  - 조건부(full 트랙에서 켜진 것만 추가): reviewer-performance(성능 민감 코드), reviewer-accessibility(UI 변경), reviewer-data(DB·마이그레이션 변경, data 역할이 꺼져 있을 때 최소 점검), reviewer-idiom(`profile.json`의 `stack`에 맞는 언어·프레임워크 관용구).
- qa: GOAL에 플러그인 루트 절대 경로(gate 스킬에 보이는 `gate.mjs` 경로에서 `hooks/gate.mjs`를 뗀 것)를 적는다. 브라우저 도구가 없는 세션에서 qa가 `scripts/browse.mjs`로 화면을 직접 조작한다. "브라우저 도구가 없어 사용자 점검으로 넘김"은 이 수단을 써 본 뒤에만 한다.
- designer·data·devops·security-deep·qa-mobile은 §1 병합 결과가 켜짐일 때만 부른다.
- 사용자 틀(designer가 켜진 UI 작업): Lead가 gate 스킬에 보이는 `gate.mjs` 절대 경로에서 `hooks/gate.mjs`를 뗀 플러그인 루트를 구하고, 그 아래 `design/house/README.md`가 있는지 Glob으로만 확인하며 README 본문은 읽지 않는다(Windows도 같은 방식). 있고 프로젝트 `design/DESIGN.md`가 `사용자 틀: 쓰지 않음`이 아니면 designer(설계·시각 리뷰)와 사용자 틀 복사 태스크 engineer의 READ에 틀 폴더 절대 경로를 넣는다. 없거나 플러그인 루트를 확인하지 못했으면 넣지 않고(designer는 틀 없음으로 진행) 확인하지 못한 경우는 사용자에게 알린다. designer가 변주를 만들었으면(새 화면·새 방향일 때만) DESIGN 승인 질문에 `design/variants/<run-id>.html` 경로와 브라우저로 여는 법을 적고, 사람이 고른 번호를 GOAL에 주어 designer를 다시 불러 기준 화면을 프로젝트 `design/DESIGN.md`에도 기록하게 한다.
- 시각 리뷰(designer): 호출 전에 Lead가 `RUN_DIR/APP_URL`을 빈 내용으로, `RUN_DIR/VISUAL_DONE`을 `waiting` 한 줄로 Write한다(이전 값이 남지 않게). 그다음 qa와 designer를 한 메시지에서 병렬로 호출하고, 두 GOAL에 `시각 리뷰 동반`을 적는다. qa가 앱을 띄워 APP_URL에 주소를 적는다. designer는 끝나면 VISUAL_DONE을 `done`으로 쓴다. qa는 `done`을 기다린 뒤(최대 15분) 자기가 띄운 프로세스를 정리한다. 서브에이전트가 끝난 뒤에도 그 프로세스가 살아 있다고 가정하지 않는다.
  - **디자인 루프**
    - 조건: designer가 켜져 있고 이번 run에서 UI 파일(스타일·컴포넌트)이 바뀌었을 때 돈다. quick 포함 모든 트랙이 대상이다. 문서만 바뀐 run이나 UI 변경이 없는 run은 건너뛰고, 이유를 STATE `history`에 적는다.
    - 시점: build의 마지막 UI 웨이브 직후, reviewer 전.
    - 매 회차: APP_URL·VISUAL_DONE을 초기화한 뒤 qa와 designer를 병렬로 호출한다. `<n>`은 지금까지 engineer로 돌려보낸 횟수(= STATE `loops.design`, 0부터)다. `<k>`는 `budget.loops.design`(없으면 2)이다. **GOAL 표기는 여기서만 정한다**(designer.md·qa.md는 이 줄을 가리킨다):
      - build 루프 회차(reviewer 전): qa GOAL에 `시각 리뷰 동반`과 `디자인 루프`를 적는다. qa는 앱 띄우기 전용이고 VERIFY.md를 쓰지 않는다.
      - qa 단계 마지막 확인: qa GOAL에는 `시각 리뷰 동반`만 적고 `디자인 루프`는 넣지 않는다. qa는 정상 qa로 VERIFY.md를 쓴다.
      - designer GOAL에는 두 경우 모두 `시각 리뷰 동반`과 `디자인 루프 <n>회차 / 한도 <k>`를 적는다.
    - 판정어와 원복 규칙은 designer.md 판정어 항목이 정한다. 판정별 순서:
      - `원복 요청`: 한도와 무관하게 실행한다. `loops.design`은 올리지 않는다(revert는 수정 회차가 아니다). Lead가 아직 되돌리지 않은 디자인 수정 커밋 SHA를 최신부터 engineer GOAL에 적고, engineer가 그것들을 `git revert`하고 원복 커밋 SHA를 최종 메시지로 보고한다. Lead가 이를 `tasks/<id>/SUMMARY.md`와 STATE `history`에 기록한다. qa 단계 마지막 확인에서는 원복하지 않고(비교 대상 build 루프는 끝났고 그 사이 review 수정이 섞여 있다) 아래 `수정 요청`으로만 다루며 한도 조건을 그대로 적용한다. 원복 뒤에는 designer.md 판정어 항목이 정한 원복 대상 회차의 미달 지적을 원복 사유와 함께 `수정 요청`으로 보고 아래 한도 조건을 적용한다.
      - 한도 조건: 판정이 `수정 요청`인데 `loops.design`이 이미 `<k>` 이상이면 +1·engineer 호출을 하지 않는다. §6 표의 행동대로 멈추고 남은 지적과 DESIGN.md 회차 절 경로를 사용자에게 보고한다. designer가 `한도 도달` 표시를 달았을 때도 같다.
      - `통과` → reviewer로 간다.
      - `수정 요청` → `loops.design` +1, engineer를 부른다. READ는 DESIGN.md의 그 회차 절이다. engineer가 고친 뒤 커밋 SHA를 최종 메시지로 보고하면 Lead가 `tasks/<id>/SUMMARY.md`와 STATE에 기록하고, 다시 (qa+designer)를 부른다.
      - `못 봄` → 회차를 세지 않고 한 번 다시 부른다. 또 못 보면 사용자에게 보고한다.
    - engineer의 수정은 PLAN.md 파일 칸 안에서만 한다. 밖이면 §4 범위 넓히기 절차를 따른다.
    - qa 단계의 시각 리뷰는 루프의 마지막 확인이다. 미달이면(원복 없이 `수정 요청`으로만) 같은 순서로 engineer → reviewer(최소 reviewer-correctness) → (qa+designer)를 돌리고, 같은 `design` 카운터를 쓴다.

## 6. 루프와 한도

| 루프 | 기본 한도 | 넘으면 |
|---|---|---|
| architect ⇄ plan-checker | 3회 | 멈추고 사용자에게 쟁점 보고 |
| reviewer → engineer | 3회 | 멈추고 사용자에게 쟁점 보고 |
| qa 실패 → debugger → engineer | 2회 | 멈추고 사용자에게 보고 |
| security 차단 이슈 → engineer | 2회 | 멈추고 사용자에게 보고 |
| qa+designer 디자인 미달 → engineer | 2회 | 멈추고 사용자에게 남은 지적과 DESIGN.md 회차 절 경로 보고 |

한도는 `team.yaml`의 `budget.loops`(`plan`, `review`, `debug`, `security`, `design`)가 있으면 그 값이고, 없으면 위 기본값이다. 횟수는 STATE.json `loops`에 센다. 이것은 Lead가 지키는 지시 수준의 한도이며 훅이 강제하지 않는다. 한도를 넘겼는데 계속 돌리지 않는다. `budget.run_usd`·`day_usd`는 오르빗 엔진 몫이라 Lead는 읽기만 한다.

## 7. 관문 판정

단계를 넘기기 전에 `gate` 스킬대로 관문 명령을 실행하고 출력을 그대로 믿는다. 서브에이전트의 "끝났습니다"는 증거가 아니다.

## 8. 끝내기

`check ship`은 VERIFY(full은 SECURITY도)의 COMMIT과 run 브랜치 해시를 대조한다. librarian의 기록 커밋은 `CHANGELOG*`·`docs/**`만 바꾼다. librarian의 마무리(COMMIT 뒤)에서는 ROADMAP.md를 고치지 않는다. 빠졌으면 보고만 한다. 키트 run은 사람의 적용 커밋 뒤에 qa·security가 COMMIT을 적는다. `check ship`이 전부 PASS면 librarian을 불러(GOAL에 Lead가 방금 실행해 PASS를 본 `check ship` 명령을 `$`·변수 없는 절대 경로 그대로 적는다. 그 경로는 체크포인트 막힘 메시지에도 적혀 있다. librarian 셸은 이 형태만 허용된다) main 머지·문서·배운 것 기록을 맡긴다(quick 트랙은 librarian 없이 사용자에게 머지 여부를 묻는다). quick 트랙의 배운 것 기록: DEBUG.md가 있거나 qa FAIL·되돌림이 있었으면, `check ship` 전에 engineer를 불러 handoff WRITE를 `docs/solutions/<주제>.md` 하나로 하고 librarian 형식(같은 주제면 덧붙임)으로 쓰게 한다. 토큰·비밀값·개인 경로는 지운다. 그다음 그 파일만 커밋한다. 문서만 바뀐 quick은 VERIFY·COMMIT 없이 Lead가 `git merge --no-ff orbit/<id>` 뒤 `check ship`의 `PASS docs-only`를 확인하고 `stage: "done"`으로 쓴다(ff·squash 머지는 기준점이 없어 done이 막힌다). 배포가 포함되면 `deploy` 승인 뒤에만 진행한다. 사용자에게는 결과, 증거 위치(VERIFY.md), 남은 위험을 세 줄 안으로 보고한다. push는 사용자가 요청했을 때만.

**[COST] 숫자로 닫는다.** run을 done으로 닫기 전에 Lead가 `node <플러그인 루트>/scripts/run-cost.mjs --run <run-id>`를 저장소 루트에서 한 번 실행하고(플러그인 루트는 gate 스킬에 보이는 `gate.mjs` 절대 경로에서 `hooks/gate.mjs`를 뗀 것. 인자는 `--run <id>`·`--all`·`--json`만 통과한다), 출력의 합계·Lead·막힘 세 줄을 `RUN_DIR/COST.md`에 Write한다. 끝 보고에 합계 한 줄을 넣는다. 막힘이 10회 이상이거나, Lead 비중이 40% 이상이거나, 되돌림이 한도에 닿았으면 `.orbit/HARNESS_ISSUES.md`에 무엇이 튀었는지와 run-id를 한 줄 남긴다(하네스를 직접 고치지 않는다). 이 스크립트는 세션 로그에서 숫자(토큰·역할·횟수)만 세고 본문은 출력하지 않는다. 값은 추정이다.
