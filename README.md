# Orbit

Claude Code를 하네스 · 그래프 · 루프 엔지니어링으로 더 효율적으로 쓰기 위한 GUI 관제실 (Tauri 2 + React + Vite + TypeScript).

- 실행: `npm run tauri dev` / 빌드: `npm run build`
- 설계: [SPEC.md](SPEC.md), 하네스: [HARNESS.md](HARNESS.md)
- `harness/`는 Claude Code 플러그인이다. 검증: `claude plugin validate harness`, `node --test harness/hooks/gate.test.mjs`
- run 비용 보기: `node harness/scripts/run-cost.mjs` (기본은 지금 run, `--run <id>`·`--all`·`--json`). 세션 로그에서 역할별 토큰·Lead 컨텍스트·체크포인트 막힘 횟수만 센다(추정값)
