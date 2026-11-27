---
name: quick
description: Lead가 작은 일(버그 하나, 작은 수정, 파일 1~3개)을 받았을 때 router 대신 쓰는 짧은 절차. 만드는 1명과 검증 1명만 불러 끝낸다.
---

# quick — 작은 일은 두 번 부르고 끝낸다

Lead는 코드를 읽거나 원인을 조사하지 않는다. 묻지 않는다. 아래 순서 그대로 하고, 순서에 없는 일(다른 스킬 부르기, 산출물 받아 적기, 비용 기록)은 하지 않는다. Lead는 턴마다 대화 전체를 다시 읽으므로 턴 수가 곧 비용이다.

1. **시작(한 메시지에 셋)**: `git switch -c orbit/<run-id>`(run-id는 `YYYYMMDD-짧은-슬러그`) · `.orbit/current`에 run-id 한 줄 Write · `.orbit/runs/<run-id>/STATE.json` Write:
   `{"run":"<id>","track":"quick","request":"<요청 한 줄>","stage":"build","loops":{"plan":0,"review":0,"debug":0,"security":0,"design":0},"roles":{},"approvals":[],"tasks":{"t1":"pending"},"history":[]}`
   사용자에게는 "○○를 고칩니다." 한 줄만.
2. **engineer 한 번**(`orbit:engineer`, model `opus`. 버전 숫자·오타·문구·설정값이면 `sonnet`):
   ```
   RUN: <run-id>   TRACK: quick
   RUN_DIR: <프로젝트 루트 절대 경로>/.orbit/runs/<run-id>
   ROLE: engineer   TASK: t1
   GOAL: <사용자 요청 원문 그대로. 붙여 준 출력 포함. 해석을 섞지 않는다>
   READ: 없음
   WRITE: 없음(최종 메시지로 돌려준다)
   BRANCH: orbit/<run-id>
   DONE WHEN: 전체 테스트가 통과했고 커밋했다. 최종 메시지는 30줄 이내.
   ```
3. **qa 한 번**(`orbit:qa`, model `sonnet`). 2번과 같은 머리에 ROLE만 `qa`, GOAL은 같은 요청 원문, 그리고:
   ```
   READ: 없음(run 브랜치의 변경은 git diff main...HEAD 로 본다)
   WRITE: <RUN_DIR>/VERIFY.md
   DONE WHEN: VERIFY.md에 확인 항목마다 실행한 명령과 그 출력이 ``` 코드 블록으로 들어 있고, `COMMIT: <40자리>` 줄이 있고, 마지막 줄이 VERDICT다. 최종 메시지는 30줄 이내.
   ```
   - qa가 `VERDICT: FAIL`이면 `orbit:debugger`(model `opus`, READ에 VERIFY.md, WRITE `<RUN_DIR>/DEBUG.md`)를 부르고 qa를 다시 부른다. 두 번까지. 넘으면 멈추고 보고한다.
   - engineer가 "파일이 4개를 넘는다·구조를 바꿔야 한다"며 멈추면 `orbit:router` 스킬을 불러 standard로 올린다.
4. **합치기**: `git switch main` → `git merge --no-ff orbit/<run-id> -m "Merge orbit/<run-id>"`. 체크포인트가 검증을 통과한 커밋만 받으므로 `check ship`을 따로 돌리지 않는다. 합치기가 막히면 그때만 `node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.mjs" check ship`으로 사유를 보고, 검증 파일 문제면 qa를 다시 부른다(사유 원문을 GOAL에 넣는다).
5. **끝(한 메시지에)**: STATE.json을 `"stage":"done"`, `"tasks":{"t1":"done"}`으로 Write하고 끝 보고를 쓴다(lead의 보고 규칙: 8줄 이내, 마지막 줄 `다음:`).

UI를 고치는 일이고 designer가 켜진 프로젝트면 이 절차 대신 `orbit:router`를 부른다(시각 리뷰가 필요하다).
문서만 바꾸는 일이면 3번(qa)을 건너뛴다. 합친 뒤 4번의 `check ship`이 `PASS docs-only`인지 한 번 확인하고 5번으로 간다.
정당한 작업이 체크포인트에 막혔을 때만 `.orbit/HARNESS_ISSUES.md`에 기록한다.
