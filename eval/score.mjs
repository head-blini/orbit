#!/usr/bin/env node
// 실행 하나를 채점해 JSON 한 줄로 낸다.
//   node score.mjs <harness|solo> <과제 id>
// 보는 것: main에 결과가 들어갔나, 전체 테스트, 숨긴 테스트(정답 커밋의 tests/ 변경분을 결과 코드에 덮어 돌림),
//          시간, 사용량(모델별 환산). 본문(프롬프트·코드)은 출력하지 않는다.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.EVAL_OUT || join(homedir(), 'orbit-eval/runs');
const [mode, id] = process.argv.slice(2);
const task = JSON.parse(readFileSync(join(HERE, 'tasks.json'), 'utf8')).find((x) => x.id === id);
if (!task) throw new Error(`과제 없음: ${id}`);
const D = join(OUT, mode, id);
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
const tryGit = (cwd, ...a) => { try { return git(cwd, ...a); } catch { return ''; } };

// pytest 마지막 줄에서 수를 뽑는다: "3 failed, 14 passed, 2 errors in 0.03s"
const pytest = (cwd, args, env = {}) => {
  const r = spawnSync(join(D, '.venv/bin/python'), ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', ...args],
    { cwd, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 900000, maxBuffer: 1 << 26 });
  const text = (r.stdout || '') + (r.stderr || '');
  const last = text.trim().split('\n').pop() || '';
  const n = (w) => Number((last.match(new RegExp(`(\\d+) ${w}`)) || [0, 0])[1]);
  const failed = [...text.matchAll(/^(?:FAILED|ERROR) (\S+)/gm)].map((m) => m[1]);
  return { passed: n('passed'), failed: n('failed'), errors: n('errors?'), names: failed, ok: r.status === 0 };
};

const time = existsSync(join(OUT, mode, 'out', `${id}.time`)) ? readFileSync(join(OUT, mode, 'out', `${id}.time`), 'utf8') : '';
const base = readFileSync(join(OUT, mode, 'out', `${id}.base`), 'utf8').trim();
const res = {
  mode, id, size: task.size,
  seconds: Number((time.match(/seconds=(\d+)/) || [0, 0])[1]),
  exit: Number((time.match(/exit=(\d+)/) || [0, -1])[1]),
};
const head = git(D, 'rev-parse', 'main');
res.landed = head !== base; // main이 움직였나(합쳐졌거나 커밋됐나)
res.dirty = tryGit(D, 'status', '--porcelain', '--untracked-files=no') !== '';
res.branches = tryGit(D, 'branch', '--format=%(refname:short)').split('\n').filter((b) => b && b !== 'main').length;
const stat = tryGit(D, 'diff', '--shortstat', base, 'main', '--', '.', ':!tests', ':!.orbit');
res.src_lines = Number((stat.match(/(\d+) insertion/) || [0, 0])[1]) + Number((stat.match(/(\d+) deletion/) || [0, 0])[1]);

// main을 따로 꺼내 채점한다(실행 폴더의 작업 트리는 건드리지 않는다)
const S = join(OUT, mode, `score-${id}`);
rmSync(S, { recursive: true, force: true });
tryGit(D, 'worktree', 'prune');
git(D, 'worktree', 'add', '-q', '--detach', S, 'main');
try {
  const env = { PYTHONPATH: join(S, 'src') };
  const full = pytest(S, [], env);
  res.full = { passed: full.passed, failed: full.failed + full.errors };
  // 숨긴 테스트: 정답 커밋에서 tests/ 아래 바뀐 파일을 전부 덮고, 바뀐 test_*.py만 돌린다
  const changed = git(task.repo, 'diff', '--name-only', task.base, task.tip, '--', 'tests').split('\n').filter(Boolean);
  for (const f of changed) {
    mkdirSync(dirname(join(S, f)), { recursive: true });
    writeFileSync(join(S, f), execFileSync('git', ['-C', task.repo, 'show', `${task.tip}:${f}`], { maxBuffer: 1 << 26 }));
  }
  // hidden_files가 있으면 그 파일만 돌린다(큰 과제에서 내부 이름에 기대는 테스트 파일을 빼는 용도)
  const files = task.hidden_files || changed.filter((f) => /(^|\/)test_[^/]*\.py$/.test(f));
  const skip = (task.deselect || []).flatMap((n) => ['--deselect', n]);
  const hid = files.length ? pytest(S, [...files, ...skip, '-rfE'], env) : { passed: 0, failed: 0, errors: 0, names: [] };
  res.hidden = { passed: hid.passed, failed: hid.failed + hid.errors, names: hid.names.slice(0, 12) };
} finally {
  tryGit(D, 'worktree', 'remove', '--force', S);
}

// 사용량: 이 실행 폴더(와 그 아래 worktree)의 세션 로그를 모델별로 환산한다(입력 1 · 캐시 쓰기 1.25 · 캐시 읽기 0.1 · 출력 5)
const slug = D.replace(/[^A-Za-z0-9]/g, '-');
const P = join(homedir(), '.claude/projects');
const msgs = new Map();
const walk = (dir) => {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p);
    else if (e.endsWith('.jsonl')) {
      for (const l of readFileSync(p, 'utf8').split('\n')) {
        if (!l) continue;
        let o; try { o = JSON.parse(l); } catch { continue; }
        const m = o?.message; const u = m?.usage;
        if (o.type !== 'assistant' || !u || typeof m.id !== 'string') continue;
        msgs.set(m.id, { model: String(m.model || '?'),
          w: (u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0) + 5 * (u.output_tokens || 0) });
      }
    }
  }
};
for (const e of existsSync(P) ? readdirSync(P) : []) if (e === slug || e.startsWith(`${slug}-`)) walk(join(P, e));
const by = {};
for (const { model, w } of msgs.values()) {
  const k = /fable|mythos/.test(model) ? 'fable' : /opus/.test(model) ? 'opus' : /sonnet/.test(model) ? 'sonnet' : /haiku/.test(model) ? 'haiku' : 'other';
  by[k] = (by[k] || 0) + w;
}
const M = (x) => Math.round(x / 1e4) / 100;
res.cost = M(Object.values(by).reduce((a, b) => a + b, 0));
res.by_model = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, M(v)]));
// 통과: main에 들어갔고, 전체 테스트와 숨긴 테스트가 모두 통과
res.pass = res.landed && res.full.failed === 0 && res.full.passed > 0 && res.hidden.failed === 0 && res.hidden.passed > 0;
console.log(JSON.stringify(res));
