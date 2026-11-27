---
name: direct
description: Lead가 중간~큰 일(일반 기능, 요구 문서 구현, 파일 여러 개)을 받았을 때 router 대신 쓰는 절차. engineer 한 명이 계획 없이 처음부터 끝까지 만들고, 팀은 독립 검증과 리뷰만 한다.
---

# direct — 한 명이 만들고, 팀이 검증한다

실측: 같은 큰 과제를 계획 → 검사 → 여러 번 구현으로 나누면 한 명이 한 맥락에서 끝낼 때보다 2.5~3배를 쓰고 결과는 같았다. 그래서 만드는 일은 나누지 않고, 만든 사람이 아닌 눈으로 확인하는 일만 팀이 한다.

Lead는 코드를 읽거나 조사하지 않는다. 묻지 않는다. 아래 순서 그대로 하고 순서에 없는 일(다른 스킬 부르기, 계획 쓰게 하기, 산출물 받아 적기, 비용 기록)은 하지 않는다.

1. **시작(한 메시지에 셋)**: `git switch -c orbit/<run-id>`(run-id는 `YYYYMMDD-짧은-슬러그`) · `.orbit/current`에 run-id 한 줄 Write · `.orbit/runs/<run-id>/STATE.json` Write:
   `{"run":"<id>","track":"quick","request":"<요청 한 줄>","stage":"build","loops":{"plan":0,"review":0,"debug":0,"security":0,"design":0},"roles":{},"approvals":[],"tasks":{"t1":"pending"},"history":["direct"]}`
   사용자에게는 "○○를 만듭니다." 한 줄만.
2. **engineer 한 번**(`orbit:engineer`, model `opus`. 사용자가 요청에서 최상 모델(페이블)로 하라고 했을 때만 `fable`. 최상은 사용량이 제한돼 있어 스스로 고르지 않는다):
   ```
   RUN: <run-id>   TRACK: quick   LIMIT: 없음
   RUN_DIR: <프로젝트 루트 절대 경로>/.orbit/runs/<run-id>
   ROLE: engineer   TASK: t1
   GOAL: <사용자 요청 원문 그대로. 요구 문서가 저장소에 있으면 그 경로만 덧붙인다. 해석·요약을 섞지 않는다>
   READ: 없음
   WRITE: 없음(최종 메시지로 돌려준다)
   BRANCH: orbit/<run-id>
   DONE WHEN: 요청의 요구 항목이 전부 구현됐고 전체 테스트가 통과했고 커밋했다. 최종 메시지는 30줄 이내.
   ```
3. **qa와 리뷰어를 한 메시지에 함께**. 둘 다 2번과 같은 머리(ROLE만 바꾼다), GOAL은 같은 요청 원문:
   - `orbit:qa`(model `sonnet`): READ `없음(변경은 git diff main...HEAD 로 본다)`, WRITE `<RUN_DIR>/VERIFY.md`, DONE WHEN `VERIFY.md에 요구 항목마다 실행한 명령과 그 출력이 ``` 코드 블록으로 들어 있고, COMMIT: <40자리> 줄이 있고, 마지막 줄이 VERDICT다. 최종 메시지는 30줄 이내.`
   - `orbit:reviewer-correctness`(model `opus`): GOAL 끝에 `PLAN.md는 없다. 요청 원문이 계획이다.`를 덧붙인다. WRITE `<RUN_DIR>/reviews/reviewer-correctness.md`.
4. **되돌림(합쳐서 두 번까지. 넘으면 멈추고 보고)**:
   - 리뷰어가 **차단**을 냈으면 engineer(model `opus`)를 다시 부른다(GOAL: 차단 지적의 위치·문제 원문, READ: 리뷰 파일). 끝나면 qa를 다시 부른다(검증한 커밋이 바뀌었으므로). 수정 권고·참고는 고치지 않고 끝 보고에 한 줄만 남긴다.
   - qa가 `VERDICT: FAIL`이면 `orbit:debugger`(model `opus`, READ에 VERIFY.md, WRITE `<RUN_DIR>/DEBUG.md`)를 부르고 qa를 다시 부른다. 두 번째 debugger 호출만 model `fable`이다.
5. **합치기**: `git switch main` → `git merge --no-ff orbit/<run-id> -m "Merge orbit/<run-id>"`. 막히면 그때만 `node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.mjs" check ship`으로 사유를 보고, 검증 파일 문제면 qa를 다시 부른다(사유 원문을 GOAL에 넣는다).
6. **끝(한 메시지에)**: STATE.json을 `"stage":"done"`, `"tasks":{"t1":"done"}`으로 Write하고 끝 보고를 쓴다(lead의 보고 규칙: 8줄 이내, 마지막 줄 `다음:`).

정당한 작업이 체크포인트에 막혔을 때만 `.orbit/HARNESS_ISSUES.md`에 기록한다.
