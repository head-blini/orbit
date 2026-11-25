#!/usr/bin/env node
// run 하나(또는 프로젝트 전체)에 든 비용을 Claude Code 세션 로그에서 센다.
//   node <이 파일> [--project <폴더>] [--run <run-id> | --all] [--json]
// 기본: 프로젝트는 현재 폴더, run은 .orbit/current.
// 세는 것: 역할별 호출 수·토큰, Lead 턴당 컨텍스트, 체크포인트에 막힌 횟수. 본문(프롬프트·코드)은 읽어도 출력하지 않는다.
// 세션 로그는 내부 형식이라 바뀔 수 있다. 모르는 줄·필드는 건너뛴다. 값은 추정이다.
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// 입력 토큰 1을 기준으로 한 대략의 가격 비(모델마다 다르다. 역할끼리 견주는 용도)
export const WEIGHT = { in: 1, cw: 1.25, cr: 0.1, out: 5 };
export const weighted = (t) => t.in * WEIGHT.in + t.cw * WEIGHT.cw + t.cr * WEIGHT.cr + t.out * WEIGHT.out;

// Claude Code가 프로젝트 폴더 이름을 만드는 규칙(gate.mjs memorySlug와 같다)
export const slugOf = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

// 로그에서 온 문자열은 믿지 않는다: 역할 이름은 안전한 글자만, 40자까지
export const safeRole = (s) => (typeof s === 'string' && s ? s.replace(/[^\w:.-]/g, '?').slice(0, 40) : '(모름)');

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join(' ') : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// 로그 한 파일의 줄(이미 JSON으로 푼 객체)을 받아 branch에 해당하는 것만 센다. branch가 null이면 전부.
// 같은 응답(message.id)은 여러 줄에 나뉘어 usage가 반복되므로 마지막 것 하나만 센다.
export function summarize(lines, branch = null) {
  const msgs = new Map();
  let cur = null;
  let blocked = 0;
  for (const o of lines) {
    if (!o || typeof o !== 'object') continue;
    if (typeof o.gitBranch === 'string') cur = o.gitBranch;
    if (branch !== null && cur !== branch) continue;
    const m = o.message;
    if (!m || typeof m !== 'object') continue;
    if (o.type === 'assistant' && m.usage && typeof m.id === 'string') {
      const u = m.usage;
      msgs.set(m.id, { in: num(u.input_tokens), out: num(u.output_tokens), cw: num(u.cache_creation_input_tokens), cr: num(u.cache_read_input_tokens) });
    } else if (o.type === 'user' && Array.isArray(m.content)) {
      for (const c of m.content) {
        if (c?.type !== 'tool_result') continue;
        const s = textOf(c.content);
        if (c.is_error === true && s.length < 4000 && s.includes('[orbit gate]')) blocked++; // 거부된 호출만(그 문구가 든 파일을 읽은 결과는 아니다)
      }
    }
  }
  const tot = { in: 0, out: 0, cw: 0, cr: 0 };
  const ctx = [];
  for (const r of msgs.values()) {
    for (const k of Object.keys(tot)) tot[k] += r[k];
    ctx.push(r.in + r.cw + r.cr);
  }
  ctx.sort((a, b) => a - b);
  return { ...tot, turns: msgs.size, blocked, ctxMedian: ctx.length ? ctx[Math.floor(ctx.length / 2)] : 0, ctxMax: ctx.length ? ctx[ctx.length - 1] : 0 };
}

// 폴더 아래의 파일 전부(깊이 4까지. 링크는 따라가지 않는다)
function walk(dir, depth = 0) {
  const out = [];
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {}
  for (const e of entries) {
    if (e.isFile()) out.push(join(dir, e.name));
    else if (e.isDirectory() && depth < 4) out.push(...walk(join(dir, e.name), depth + 1));
  }
  return out;
}

async function readLines(file) {
  const out = [];
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {} // 깨진 줄은 건너뛴다
  }
  return out;
}

export async function collect(logDir, branch) {
  const roles = new Map();
  const add = (role, s) => {
    if (!s.turns && !s.blocked) return;
    const e = roles.get(role) ?? { calls: 0, in: 0, out: 0, cw: 0, cr: 0, turns: 0, blocked: 0, ctxMedian: 0, ctxMax: 0 };
    e.calls++;
    for (const k of ['in', 'out', 'cw', 'cr', 'turns', 'blocked']) e[k] += s[k];
    e.ctxMax = Math.max(e.ctxMax, s.ctxMax);
    e.ctxMedian = Math.max(e.ctxMedian, s.ctxMedian); // 세션이 여럿이면 가장 무거운 세션의 중앙값
    roles.set(role, e);
  };
  for (const f of readdirSync(logDir).filter((x) => x.endsWith('.jsonl'))) {
    add('lead', summarize(await readLines(join(logDir, f)), branch));
    const sub = join(logDir, f.slice(0, -6), 'subagents');
    if (!existsSync(sub)) continue;
    // 직접 부른 서브에이전트는 subagents/ 바로 아래, 조율 스크립트(Workflow)가 띄운 것은 그 아래 폴더에 있다
    for (const a of walk(sub).filter((x) => x.endsWith('.jsonl'))) {
      let type;
      try {
        type = JSON.parse(readFileSync(a.slice(0, -6) + '.meta.json', 'utf8')).agentType;
      } catch {}
      add(safeRole(type).replace(/^orbit:/, ''), summarize(await readLines(a), branch));
    }
  }
  return roles;
}

const M = (n) => (n / 1e6).toFixed(2);
const K = (n) => Math.round(n / 1000) + 'k';

export function report(roles, label) {
  const rows = [...roles].sort((a, b) => weighted(b[1]) - weighted(a[1]));
  const total = rows.reduce((s, [, e]) => s + weighted(e), 0);
  const out = [`run: ${label}`, '역할 | 호출 | 환산 M | 비중 | 출력 M | 캐시 읽기 M | 턴 | 막힘'];
  for (const [role, e] of rows)
    out.push([role, e.calls, M(weighted(e)), total ? ((100 * weighted(e)) / total).toFixed(0) + '%' : '-', M(e.out), M(e.cr), e.turns, e.blocked].join(' | '));
  const lead = roles.get('lead');
  out.push(`합계: 환산 ${M(total)}M (입력 1 · 캐시 쓰기 1.25 · 캐시 읽기 0.1 · 출력 5로 환산한 추정값)`);
  if (lead) out.push(`Lead: 턴 ${lead.turns}, 턴당 컨텍스트 중앙값 ${K(lead.ctxMedian)}${lead.calls > 1 ? '(가장 무거운 세션)' : ''} · 최대 ${K(lead.ctxMax)}${lead.ctxMedian > 200000 ? ' — 세션이 길다. 다음 run은 새 세션에서' : ''}`);
  out.push(`막힘: 체크포인트에 막힌 호출 ${rows.reduce((s, [, e]) => s + e.blocked, 0)}회`);
  return out.join('\n');
}

async function main(argv) {
  const opt = { project: process.cwd(), run: null, all: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--project') opt.project = argv[++i];
    else if (argv[i] === '--run') opt.run = argv[++i];
    else if (argv[i] === '--all') opt.all = true;
    else if (argv[i] === '--json') opt.json = true;
    else return console.error('usage: run-cost.mjs [--project <폴더>] [--run <run-id> | --all] [--json]'), 64;
  }
  const project = resolve(opt.project ?? '.');
  if (!opt.all && !opt.run) {
    try {
      opt.run = readFileSync(join(project, '.orbit/current'), 'utf8').trim();
    } catch {}
  }
  if (!opt.all && !/^[\w.-]+$/.test(opt.run ?? '')) return console.error('run-id를 알 수 없음: --run <run-id> 또는 --all'), 64;
  const logDir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', slugOf(project));
  if (!existsSync(logDir)) return console.error('이 프로젝트의 세션 로그 폴더가 없음'), 1;
  const roles = await collect(logDir, opt.all ? null : `orbit/${opt.run}`);
  if (!roles.size) return console.error('해당하는 로그가 없음(run 브랜치에서 돈 세션이 없거나 로그가 지워짐)'), 1;
  const label = opt.all ? '전체' : opt.run;
  if (opt.json) console.log(JSON.stringify({ run: label, estimate: true, weight: WEIGHT, roles: Object.fromEntries([...roles].map(([k, e]) => [k, { ...e, weighted: Math.round(weighted(e)) }])) }, null, 2));
  else console.log(report(roles, label));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
