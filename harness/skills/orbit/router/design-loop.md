# 시각 리뷰와 디자인 루프 (router §5에서 떼어 낸 절)

designer가 켜진 UI run에서만 Lead가 읽는다. GOAL 표기와 순서는 여기서만 정한다(designer.md·qa.md는 이 문서를 가리킨다).

- 시각 리뷰(designer): 호출 전에 Lead가 `RUN_DIR/APP_URL`을 빈 내용으로, `RUN_DIR/VISUAL_DONE`을 `waiting` 한 줄로 Write한다(이전 값이 남지 않게). 그다음 qa와 designer를 한 메시지에서 병렬로 호출하고, 두 GOAL에 `시각 리뷰 동반`을 적는다. qa가 앱을 띄워 APP_URL에 주소를 적는다. designer는 끝나면 VISUAL_DONE을 `done`으로 쓴다. qa는 `done`을 기다린 뒤(최대 15분) 자기가 띄운 프로세스를 정리한다. 서브에이전트가 끝난 뒤에도 그 프로세스가 살아 있다고 가정하지 않는다.
  - **디자인 루프**
    - 조건: designer가 켜져 있고 이번 run에서 UI 파일(스타일·컴포넌트)이 바뀌었을 때 돈다. quick 포함 모든 트랙이 대상이다. quick은 reviewer를 건너뛰고 engineer → (qa+designer)로 돌며, PLAN.md가 없으므로 범위는 요청 원문이다. 문서만 바뀐 run이나 UI 변경이 없는 run은 건너뛰고, 이유를 STATE `history`에 적는다.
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
