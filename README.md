# Orbit

Claude Code를 하네스 · 그래프 · 루프 엔지니어링으로 더 효율적으로 쓰기 위한 GUI 관제실 (Tauri 2 + React + Vite + TypeScript).

- 실행: `npm run tauri dev` / 빌드: `npm run build`
- 설계: [SPEC.md](SPEC.md), 하네스: [HARNESS.md](HARNESS.md)
- `harness/`는 Claude Code 플러그인이다. 검증: `claude plugin validate harness`, `node --test harness/hooks/gate.test.mjs`
- 화면 직접 조작(브라우저 도구가 없을 때): `npm run dev` 뒤 `node harness/scripts/browse.mjs test/qa/smoke.json` — 헤드리스 Chrome으로 로컬 화면을 클릭·입력·스크린샷한다
- git 쪽 강제(선택): 자기 터미널에서 `node harness/scripts/git-guard.mjs install` — Claude가 실행한 명령은 체크포인트를 통과한 커밋만 main에 넣을 수 있다(`status`, `uninstall`)
- 코드 지도: `node harness/scripts/codemap.mjs --write` → `.orbit/CODEMAP.md`
- 버전 올리기와 빌드: `node scripts/release.mjs [x.y.z] [--build]` (버전 세 곳과 lock 파일을 같이 고치고, `--build`면 dmg 경로·크기·sha256까지 출력)
- run 비용 보기: `node harness/scripts/run-cost.mjs` (기본은 지금 run, `--run <id>`·`--all`·`--json`). 세션 로그에서 역할별 토큰·Lead 컨텍스트·체크포인트 막힘 횟수만 센다(추정값)
