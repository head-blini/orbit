#!/usr/bin/env node
// 채점 결과를 표로 낸다.  node report.mjs <mode> [<mode>...]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const OUT = process.env.EVAL_OUT || join(homedir(), 'orbit-eval/runs');
for (const mode of process.argv.slice(2)) {
  const dir = join(OUT, mode);
  const rows = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith('.score.json'))
    .map((f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return null; } }).filter(Boolean);
  console.log(`\n## ${mode} (${rows.length}개)`);
  console.log('과제 | 크기 | 통과 | 숨긴 테스트 | 전체 테스트 | main 반영 | 분 | 환산 M | 페이블 M | 줄');
  for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) {
    console.log([r.id, r.size, r.pass ? 'O' : 'X', `${r.hidden.passed}/${r.hidden.passed + r.hidden.failed}`,
      r.full.failed ? `실패 ${r.full.failed}` : '통과', r.landed ? 'O' : 'X', Math.round(r.seconds / 60), r.cost.toFixed(2), (r.by_model.fable || 0).toFixed(2), r.src_lines].join(' | '));
  }
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  console.log(`합계: 통과 ${rows.filter((r) => r.pass).length}/${rows.length}, 환산 ${sum((r) => r.cost).toFixed(2)}M, 페이블 ${sum((r) => r.by_model.fable || 0).toFixed(2)}M, 시간 합 ${Math.round(sum((r) => r.seconds) / 60)}분`);
}
