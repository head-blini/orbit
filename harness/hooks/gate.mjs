#!/usr/bin/env node
// Orbit 관문(Gate). 한 스크립트, 두 모드:
//   훅:  PreToolUse 페이로드를 stdin으로 받아, 막아야 하면 exit 2 + stderr(사유)
//   CLI: node <이 파일의 경로> check [plan|review|verify|security|ship]
// 끄기(하네스 자체를 고칠 때만): ORBIT_GATE=off 로 Claude Code를 실행. settings의 env·disableAllHooks로도 꺼지므로 셸에서 그 문자열을 쓰면 모든 역할에서 막는다(S13).
// 보장 범위: Claude Code가 이 훅을 실행해 exit 2를 받을 때만 막는다. node가 없거나 시간 초과,
// 2가 아닌 종료 코드면 Claude Code가 도구를 허용하므로 이 스크립트로는 막을 수 없다.
// 출고는 VERIFY(full은 SECURITY도)의 COMMIT 줄과 출고 대상 커밋을 대조하고, main/master 위에서는 읽기 git·브랜치 이동·관문을 통과한 merge만 허용한다.
// Lead는 읽기(ls·cat·head·tail·wc·pwd·grep·find)와 고정 목록의 빌드·테스트(옵션 없음)도 직접 실행한다(leadOk). 그 경로는 개행·제어 문자·\·{}를 거부한다(shellSafe).
// 셸은 문자열 검사라서 완전히 가둘 수 없다: 테스트·스캐너를 돌리는 역할(FREE_SHELL)은 출고 검사와 관문·설정 파일 쓰기 문자열 검사(S13)만 받고, librarian은 허용 목록(LIBRARIAN_SHELL)만 쓴다.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join, resolve, relative, isAbsolute, dirname, basename, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd()); // 플러그인은 캐시 등 다른 위치에서 돌 수 있다

export const GATES = { plan: 'PLAN_CHECK.md', review: 'REVIEW.md', verify: 'VERIFY.md', security: 'SECURITY.md' };
export const SHIP = {
  quick: ['verify'],
  standard: ['plan', 'review', 'verify'],
  full: ['plan', 'review', 'verify', 'security'],
};
const BINDS = ['verify', 'security']; // 출고 때 COMMIT 줄로 묶는 관문(REVIEW는 묶지 않음)
const TRACKS = Object.keys(SHIP); // 낮은 트랙부터 높은 트랙 순(하향 판정이 이 순서에 의존)

const roleOf = (p) => (p.agent_type?.startsWith('orbit:') ? p.agent_type.slice(6) : null); // 훅의 agent_type은 범위 이름(S1-Q1)
const CODERS = ['engineer', 'debugger', 'devops']; // .orbit/ 밖의 모든 파일을 고칠 수 있는 역할
// 셸을 제한 없이 쓰는 역할. 그 밖의 역할과 모르는 에이전트는 READ_SHELL만 쓴다(H1).
const FREE_SHELL = ['engineer', 'debugger', 'devops', 'qa', 'security', 'reviewer-correctness', 'reviewer-tests', 'data'];
// .orbit/ 안에서 쓰기 주체가 정해진 파일(H2). 'lead'는 agent_id 없는 메인 스레드, null은 에이전트 누구도 못 씀.
const OWNERS = [
  [/^runs\/[^/]+\/PLAN_CHECK\.md$/i, 'plan-checker'], // i: NTFS는 대소문자를 구분하지 않는다
  [/^runs\/[^/]+\/VERIFY\.md$/i, 'qa'],
  [/^runs\/[^/]+\/SECURITY\.md$/i, 'security'],
  [/^runs\/[^/]+\/PLAN\.md$/i, 'architect'],
  [/^runs\/[^/]+\/(REVIEW\.md|STATE\.json)$/i, 'lead'],
  [/^current$/i, 'lead'],
  [/^profile\.json$/i, 'researcher'],
  [/^team\.yaml$/i, null],
];

// Claude Code가 프로젝트 폴더 이름을 만드는 규칙(문서와 로컬 관찰 기준). 200자를 넘으면 해시가 붙어 알 수 없으므로 null.
export const memorySlug = (dir) => {
  const s = dir.replace(/[^A-Za-z0-9]/g, '-');
  return s.length > 200 ? null : s;
};
const inside = (dir, p) => {
  const rel = relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
const posixRel = (dir, p) => relative(dir, p).split(sep).join('/');

// 존재하는 가장 깊은 조상을 실제 경로로 바꾼다(8.3 짧은 이름, 심볼릭 링크, 대소문자). 없는 꼬리는 그대로 붙인다.
function canon(p) {
  const tail = [];
  let head = p;
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  try {
    head = realpathSync.native(head);
  } catch {}
  return { path: join(head, ...tail), tail };
}

// 정규화할 수 없는 모양: 드라이브가 아닌 ':'(대체 스트림), 끝의 '.'·공백, 아직 없는 이름의 '~숫자'(8.3)
const odd = (resolved, tail) =>
  resolved.replace(/^[A-Za-z]:/, '').includes(':') || resolved.split(/[\\/]/).some((s) => /[. ]$/.test(s)) || tail.some((s) => /~\d/.test(s));

// 현재 run: .orbit/current(run-id 한 줄) + .orbit/runs/<id>/STATE.json({track, approvals})
export function currentRun(root = ROOT) {
  try {
    const id = readFileSync(join(root, '.orbit/current'), 'utf8').trim();
    if (!/^[\w.-]+$/.test(id) || id.startsWith('.')) return null; // 경로 탈출 방지
    const dir = join(root, '.orbit/runs', id);
    const { track, approvals } = JSON.parse(readFileSync(join(dir, 'STATE.json'), 'utf8'));
    return SHIP[track] ? { id, dir, track, approvals } : null;
  } catch {
    return null;
  }
}

// 범위 잠금: 현재 run의 PLAN.md 태스크 표에서 "파일" 칸(머리가 `파일…`/`file…`)의 백틱 항목을 모두 모은다. 읽을 수 없거나 run이 없으면 null, 항목이 없으면 빈 배열(둘 다 잠그지 않음).
// 표 줄을 칸으로 가른다. 백틱 안의 |와 \|는 칸 경계가 아니다.
const cells = (line) => {
  const out = [];
  let cur = '';
  let tick = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '`') tick = !tick;
    if (c === '\\' && line[i + 1] === '|') cur += c + line[++i];
    else if (c === '|' && !tick) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  if (!out[0].trim()) out.shift(); // 줄 앞뒤의 |
  if (out.length && !out.at(-1).trim()) out.pop();
  return out;
};
const planFiles = (root) => {
  const run = currentRun(root);
  if (!run) return null;
  let text;
  try {
    text = readFileSync(join(run.dir, 'PLAN.md'), 'utf8');
  } catch {
    return null;
  }
  let fence = null; // 코드 블록(``` 또는 ~~~) 안의 예시 표는 계획이 아니므로 빈 줄로 바꾼다
  const lines = text.split(/\r?\n/).map((l) => {
    const f = /^\s*(```|~~~)/.exec(l)?.[1];
    if (f && (!fence || f === fence)) {
      fence = fence ? null : f;
      return '';
    }
    return fence ? '' : l;
  });
  const items = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    // 표 = 머리 줄 + 구분선(---, :---:) 줄
    if (!lines[i].trimStart().startsWith('|') || !/^\s*\|[\s:|-]*-[\s:|-]*$/.test(lines[i + 1])) continue;
    const col = cells(lines[i]).findIndex((c) => {
      const s = c.replace(/[*`]/g, '').trim();
      return s.replace(/\s/g, '').startsWith('파일') || /^files?\b/i.test(s);
    });
    let j = i + 2;
    for (; j < lines.length && lines[j].trimStart().startsWith('|'); j++) {
      if (col < 0) continue; // 파일 칸이 없는 표는 건너뛴다
      for (const m of (cells(lines[j])[col] ?? '').matchAll(/`([^`\n]+)`/g)) if (m[1].trim()) items.push(m[1].trim());
    }
    i = j - 1;
  }
  return items;
};
// 글롭 문자, 선행 / \ ~, 드라이브 문자, .. 세그먼트, \는 아무것도 허용하지 않는다(개수에는 들어가 잠금은 걸린다).
const BAD_ITEM = /[*?[\]{}\\]|^[/~]|^[A-Za-z]:|(^|\/)\.\.(\/|$)/;
// 막을 사유(문자열) 또는 null. wt가 있으면 .orbit/wt/<wt>/ 기준 상대 경로로 대조한다.
function scopeFailure(root, croot, raw, resolved, file, role, wt) {
  const items = planFiles(root);
  if (!items?.length) return null;
  const bases = [resolve(root), croot].map((r) => (wt ? join(r, '.orbit/wt', wt) : r));
  const rels = bases.filter((b) => inside(b, resolved)).map((b) => posixRel(b, resolved)); // 글자 대조용: 대소문자까지 그대로
  const real = bases[1]; // croot 기반이라 이미 정규화돼 있다
  // 배운 것 기록(docs/solutions/<주제>.md)은 주제 이름을 계획 때 알 수 없어 파일 칸에 못 적는다. 하네스가 시키는 일을 하네스가 막지 않게 늘 연다(바로 아래 한 단계, .md만).
  if (inside(real, file) && /^docs\/solutions\/[^/]+\.md$/.test(posixRel(real, file))) return null;
  const ok = inside(real, file) && items.some((item) => { // 앞의 검사: 심볼릭 링크로 범위 밖을 가리키는 경로는 전부 거부
    if (BAD_ITEM.test(item)) return false;
    const norm = posix.normalize(item);
    if (norm === '.' || norm === './') return false;
    const dir = norm.endsWith('/');
    const target = canon(join(real, norm)).path;
    return dir
      ? rels.some((r) => r.startsWith(norm)) && inside(target, file) && file !== target
      : rels.includes(norm) && file === target;
  });
  if (ok) return null;
  const shown = inside(croot, file) ? posixRel(croot, file) : raw;
  return `${shown} — 현재 run 계획(PLAN.md) 파일 목록 밖이라 쓸 수 없음. ${
    role === 'debugger'
      ? '고치지 말고 DEBUG.md에 기록하고 보고만 할 것(파일·원인·제안 수정). Lead가 사용자에게 전한다.'
      : '범위를 넓히려면 Lead에게 보고 → architect가 PLAN.md 태스크 표 수정 → plan-checker → 사용자 재승인 → 다시 build.'
  }`;
}

// 설정 경로(CLAUDE.md, .claude/**, .mcp.json)는 full 트랙 + config 승인이 있는 run에서만 연다(H8-2). 읽을 수 없으면 닫힘.
const approved = (run, gate) => Array.isArray(run?.approvals) && run.approvals.some((a) => a?.gate === gate && a?.result === 'approved');
const configApproved = (root) => {
  const run = currentRun(root);
  return run?.track === 'full' && approved(run, 'config');
};

// 관문 통과 = 산출물의 마지막 VERDICT 줄이 PASS. verify는 증거(코드 블록)도 있어야 한다.
export function gateFailure(runDir, gate) {
  const file = join(runDir, GATES[gate]);
  if (!existsSync(file)) return `${GATES[gate]} 없음`;
  const text = readFileSync(file, 'utf8');
  const verdicts = text.match(/^VERDICT:[ \t]*(PASS|FAIL)[ \t]*$/gm);
  if (!verdicts) return `${GATES[gate]}에 "VERDICT: PASS|FAIL" 줄 없음`;
  if (!verdicts.at(-1).includes('PASS')) return `${GATES[gate]} 판정이 FAIL`;
  if (gate === 'verify' && !/^```/m.test(text)) return 'VERIFY.md에 증거(명령 실행 결과 코드 블록) 없음';
  return null;
}

// ids(명령이 가리키는 run-id 배열, shipRunId의 결과)를 주면 모두 현재 run이어야 한다. null·빈 배열도 실패(Q5).
export function shipFailures(root = ROOT, ids) {
  const run = currentRun(root);
  if (!run) return ['활성 run 없음 (.orbit/current 와 STATE.json의 track 필요)'];
  if (ids !== undefined && (!ids?.length || ids.some((i) => i !== run.id))) return [`명령이 현재 run(orbit/${run.id})의 브랜치만 가리키지 않음`];
  return SHIP[run.track].map((g) => gateFailure(run.dir, g)).filter(Boolean);
}

const gitOut = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
// ref는 git과 같은 해석(태그가 브랜치보다 먼저)으로 푼다. refs/heads/를 붙이면 같은 이름의 태그로 우회된다. 실패하면 null.
const rev = (dir, ref) => {
  try {
    return gitOut(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() || null;
  } catch {
    return null;
  }
};
// 산출물의 마지막 COMMIT 줄(VERDICT와 같은 규칙). { why } 또는 { sha }.
function commitOf(runDir, gate) {
  let text;
  try {
    text = readFileSync(join(runDir, GATES[gate]), 'utf8');
  } catch {
    return { why: `${GATES[gate]} 없음` };
  }
  const lines = [...text.matchAll(/^COMMIT:[ \t]*(\S*)[ \t]*$/gm)];
  if (!lines.length) return { why: `${GATES[gate]}에 COMMIT 줄 없음` };
  const sha = lines.at(-1)[1];
  return /^[0-9a-f]{40}$/.test(sha) ? { sha } : { why: `${GATES[gate]}의 COMMIT이 40자리 hex가 아님` };
}
const NEXT = ' → qa(full은 security도)가 출고할 커밋에서 다시 검증하고 COMMIT 줄을 고친다';
// 묶은 COMMIT과 출고 대상(target)을 대조한다. 같거나, 그 뒤 후손이 CHANGELOG*·docs/**만 바꿨으면 통과. 실패 사유(문자열) 또는 null.
function commitFailure(run, target, dir) {
  const bound = SHIP[run.track].filter((g) => BINDS.includes(g)).map((g) => [g, commitOf(run.dir, g)]);
  const bad = bound.find(([, r]) => r.why);
  if (bad) return bad[1].why;
  const shas = [...new Set(bound.map(([, r]) => r.sha))];
  if (shas.length > 1) return `${bound.map(([g, r]) => `${GATES[g]}(${r.sha.slice(0, 7)})`).join('와 ')}의 COMMIT이 다름`;
  if (!target) return '출고 대상 커밋을 알 수 없음';
  const [b] = shas;
  if (target === b) return null;
  const head = `검토한 커밋과 다름 — 검토 ${b.slice(0, 7)}, 대상 ${target.slice(0, 7)}`;
  try {
    gitOut(dir, ['merge-base', '--is-ancestor', b, target]);
  } catch {
    return `${head} (대상이 검토 커밋의 후손이 아님)`;
  }
  try {
    // --no-renames: 이름 바꾸기가 양쪽 경로로 보여야 src → docs 우회가 잡힌다. -z: 비ASCII 경로가 따옴표로 바뀌지 않게.
    const out = rawChanges(dir, b, target).filter((e) => !(e.plain && /^(CHANGELOG[^/]*|docs\/.+)$/.test(e.f))).map((e) => e.f);
    return out.length ? `${head}: 그 뒤 커밋이 CHANGELOG*·docs/** 밖을 바꿈 (${out.slice(0, 5).join(', ')})` : null;
  } catch {
    return `${head}: 변경 파일을 알 수 없음`;
  }
}

// git diff --raw -z: 바뀐 파일과 모드. 일반 파일(100644·100755)·삭제 외의 모드(심볼릭 링크 120000, gitlink 160000)는 plain=false.
function rawChanges(dir, a, b) {
  const t = gitOut(dir, ['diff', '--raw', '--no-renames', '-z', a, b]).split('\0');
  const ok = (m) => ['000000', '100644', '100755'].includes(m);
  const out = [];
  for (let i = 0; i + 1 < t.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) /.exec(t[i]);
    out.push({ f: t[i + 1], plain: !!m && ok(m[1]) && ok(m[2]) });
  }
  return out;
}

// quick 문서 전용 출고: main 대비 바뀐 파일이 모두 문서면 VERIFY·COMMIT 대조 없이 출고한다.
// harness/ 아래에서는 harness/agents/·harness/skills/(vendor 제외)의 .md만 문서다. 그 밖의 harness/ 파일(hooks, commands 등)은 문서가 아니다.
// 관문(harness/hooks/), 외부 스킬(harness/skills/vendor/), 매니페스트(.claude-plugin/), CLAUDE*.md, .claude/는 어디서든 문서가 아니다.
const DOC = (f) =>
  (/^harness\/(agents|skills)\/.+\.md$/.test(f) || (!/^harness\//i.test(f) && (/\.md$/.test(f) || /^docs\//.test(f) || /^CHANGELOG[^/]*$/.test(f)))) && !/(^|\/)CLAUDE(\.local)?\.md$/i.test(f)
  && !/^harness\/(hooks|skills\/vendor)\//i.test(f) && !/(^|\/)\.claude(-plugin)?\//i.test(f);
// 기준점: T가 main에 아직 없으면 merge-base(main, T). 이미 --no-ff로 머지됐으면 T를 둘째 이후 부모로 가진 main의 first-parent 머지 M을 찾아 merge-base(M^1, T). 못 찾으면(ff·squash 등) null.
function docBase(dir, T) {
  const main = rev(dir, 'main') ?? rev(dir, 'master');
  if (!main) return null;
  try {
    gitOut(dir, ['merge-base', '--is-ancestor', T, main]);
  } catch {
    return gitOut(dir, ['merge-base', main, T]).trim() || null;
  }
  // 최근 머지 50개까지만 본다(오래된 머지의 T를 찾느라 히스토리 전체를 훑지 않게). 못 찾으면 null이고 문서 전용 판정은 닫힌다.
  for (const m of gitOut(dir, ['rev-list', '--first-parent', '--merges', '--max-count=50', main, `^${T}`]).split('\n').filter(Boolean)) {
    const [p1, ...rest] = gitOut(dir, ['rev-parse', `${m}^@`]).split('\n').filter(Boolean);
    if (rest.includes(T)) return gitOut(dir, ['merge-base', p1, T]).trim() || null;
  }
  return null;
}
function docsOnly(dir, T) {
  if (!T) return false;
  try {
    const base = docBase(dir, T);
    if (!base) return false;
    const files = rawChanges(dir, base, T);
    return files.length > 0 && files.every((e) => e.plain && DOC(e.f));
  } catch {
    return false;
  }
}

// git 쪽 강제: reference-transaction 훅(scripts/git-guard.mjs가 설치)이 main/master가 old → new로 바뀌기 직전에 묻는다.
// 명령을 어떻게 썼든(대문자, 중첩 치환, update-ref, fetch refspec) 참조가 바뀌는 순간에 걸리므로 문자열 검사와 달리 모양에 속지 않는다.
// 허용: 현재 run의 체크포인트를 통과했고, 들어오는 커밋이 검토한 커밋(VERIFY·SECURITY의 COMMIT)이거나 그 뒤 CHANGELOG*·docs/**만 바꾼 후손일 때.
// 들어오는 커밋 = 머지 커밋이면 둘째 부모, 아니면 new 자신(fast-forward·직접 커밋). 사유(문자열) 또는 null.
const ZERO = /^0+$/;
export function refFailure(root, old, neu) {
  if (!existsSync(join(root, '.orbit'))) return null; // 오르빗 프로젝트가 아니면 관여하지 않는다
  if (ZERO.test(neu)) return '기본 브랜치를 지울 수 없음';
  const fresh = ZERO.test(old);
  try {
    if (!fresh) gitOut(root, ['merge-base', '--is-ancestor', old, neu]);
  } catch {
    return '기본 브랜치를 되감거나 다른 줄기로 바꿀 수 없음(있던 커밋이 사라진다)';
  }
  const run = currentRun(root);
  if (!run) return '활성 run 없음: 체크포인트를 통과한 run의 커밋만 기본 브랜치에 들어갈 수 있음';
  let target = neu;
  try {
    const parents = gitOut(root, ['rev-parse', `${neu}^@`]).split('\n').filter(Boolean);
    if (parents.length > 2) return '부모가 셋 이상인 머지는 받지 않음';
    if (!fresh && parents.length === 2 && parents[0] === old) target = parents[1];
  } catch {
    return '들어오는 커밋을 읽을 수 없음';
  }
  if (run.track === 'quick' && docsOnly(root, target)) return null; // quick 문서 전용 출고와 같은 예외
  const fails = SHIP[run.track].map((g) => gateFailure(run.dir, g)).filter(Boolean);
  if (fails.length) return `체크포인트 미통과: ${fails.join('; ')}`;
  return commitFailure(run, target, root);
}

// 셸 허용 모양: 줄바꿈·'('·리다이렉션·파이프·명령 치환·명령 연결 금지(H3).
// Lead는 관문 확인, 읽기 전용 git, run 브랜치 조율, 읽기 명령, 고정 목록의 빌드·테스트(leadOk). gate CLI는 이 파일의 실제 경로(SELF)와 root의 harness/hooks 사본만 허용한다(아무 gate.mjs나 허용하면 .orbit/에 쓴 스크립트를 실행할 수 있다).
const pathRx = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/(\\\\|\/)+/g, '[\\\\/]');
const SELF = pathRx(fileURLToPath(import.meta.url));
// 허용하는 관문 경로 둘: 이 파일 자신(SELF)과 root의 harness/hooks 사본. 앱 번들 훅과 저장소 훅이 같이 돌 때 각자 상대 경로를 허용해야 check 명령이 둘 다 통과한다.
// root는 정규화하지 않고 받은 문자열 그대로 쓴다(판정 대상 명령도 정규화하지 않는다).
const gatePath = (root) => `(?:${SELF}|${pathRx(join(root, 'harness/hooks/gate.mjs'))})`;
// run 비용 집계 스크립트(읽기 전용: 세션 로그의 숫자만 센다). 관문 경로와 같은 두 곳만 허용하고 인자는 --run <id>·--all·--json만 받는다.
const costPath = (root) => `(?:${pathRx(join(HERE, '..', 'scripts', 'run-cost.mjs'))}|${pathRx(join(root, 'harness/scripts/run-cost.mjs'))})`;
const mapPath = (root) => `(?:${pathRx(join(HERE, '..', 'scripts', 'codemap.mjs'))}|${pathRx(join(root, 'harness/scripts/codemap.mjs'))})`;
// 코드 지도 스크립트(.orbit/CODEMAP.md만 쓴다)는 인자 없이 또는 --write로만.
const costShell = (root) => new RegExp(String.raw`^[ \t]*node[ \t]+["']?(?:${costPath(root)}["']?(?:[ \t]+(?:--run[ \t]+[\w.-]+|--all|--json))*|${mapPath(root)}["']?(?:[ \t]+--write)?)[ \t]*$`);
const ARGS = String.raw`[^;&|<>\`$\r\n(]*$`;
const leadShell = (g) => new RegExp(String.raw`^\s*(node ["']?${g}["']? check\b|git (status|log|diff|show|grep|ls-files|worktree list|switch|merge)\b|git branch(\s+--show-current)?\s*$)` + ARGS);
const librarianShell = (g) => new RegExp(String.raw`^\s*(node ["']?${g}["']? check\b|git (add|commit|switch|merge|status|log|diff|show|grep|ls-files)\b)` + ARGS);
// S13: 관문·설정 파일을 가리키는 명령 중 읽기·테스트 실행 형태(리다이렉션·파이프·연결 없음). node --test는 옵션 아닌 경로 인자만.
// shasum·cmp·diff·wc·head·tail·ls는 검증 증거 수집용이다(파일을 쓰지 않는다. 이 사유로 229회 막혔다).
const inspectShell = (g) => new RegExp(String.raw`^\s*(git (status|log|diff|show)\b|node --test(\s+[^-\s;&|<>\`$\r\n(][^\s;&|<>\`$\r\n(]*)*\s*$|node ["']?${g}["']? check\b|(grep|cat|Get-Content|Select-String|shasum|sha256sum|cmp|diff|wc|head|tail|ls)\b)` + ARGS);
const READ_SHELL = new RegExp(String.raw`^\s*git (status|log|diff|show|grep|ls-files)\b` + ARGS);
const PLAN_CHECKER_SHELL = [new RegExp(String.raw`^\s*grep\b` + ARGS), /^\s*claude plugin validate [^\s;&|<>`$\r\n(]+\s*$/]; // 2.8-2
const WRITE_OPT = /\s(--out|--forc|--disc|--open|-[fCBD]\b)/; // git이 파일을 쓰거나 브랜치를 옮기거나 작업 트리 변경을 버리거나 프로그램을 여는 옵션(줄여 쓴 긴 옵션 포함)
const CLUSTER_OPT = /^\s*git (switch|merge|add|commit|branch)\b.*\s-[a-zA-Z]*[fCBD][a-zA-Z]*\b|^\s*git grep\b.*\s-[a-zA-Z]*O/; // 묶어 쓴 짧은 옵션(-fC), grep -O<프로그램>
// 따옴표 안의 | ; & < > ( 는 셸 구분자가 아니라 글자다(grep "a\|b", grep -E "a|b"가 이 때문에 122회 막혔다).
// 안전한 따옴표 구간만 인정한다: 작은따옴표 구간 전체, 큰따옴표 구간은 $·백틱·\"가 없는 것(백슬래시는 정규식 글자 앞에서만).
// 구간 밖에 따옴표나 백슬래시가 남으면(\" 로 짝을 어긋나게 하는 형태) 원문 그대로 돌려줘 예전처럼 엄격하게 본다.
const QSPAN = /"(?:[^"\\$`\r\n]|\\[|().+?{}[\]^*\\sSdDwWbB])*"|'[^'\r\n]*'/g;
export const flat = (cmd) => (/["'\\]/.test(cmd.replace(QSPAN, '')) ? cmd : cmd.replace(QSPAN, (m) => m.replace(/[;&|<>(]/g, '_')));
const shellOk = (cmd, res) => {
  const bare = cmd.replace(/["']/g, ''); // 따옴표로 감싼 옵션("--output=…")도 같은 옵션이다
  const f = flat(cmd);
  return res.some((re) => re.test(f)) && !(/^\s*git\b/.test(cmd) && (WRITE_OPT.test(bare) || CLUSTER_OPT.test(bare)));
};

// Lead 읽기·빌드·테스트. 셸은 공백·탭으로 단어를, 개행으로 명령을 가른다. 아래 정규식은 그 구분자만 쓴다.
const PLAIN = String.raw`[^-\s;&|<>\`$\r\n("'*?[\]{}~\\][^\s;&|<>\`$\r\n("'*?[\]{}~\\]*`; // 옵션(-로 시작)·따옴표·글롭·~·백슬래시·구분자 없는 인자
const SEP = String.raw`[ \t]+`;
const MANIFEST = String.raw`(?!/)(?![A-Za-z]:)(?![^ \t]*\.\.)${PLAIN}`; // 상대 경로만, .. 없음
const LEAD_READ = new RegExp(String.raw`^[ \t]*(ls|cat|head|tail|wc|pwd|grep|find)(?=[ \t]|$)` + ARGS);
// \s는 개행·\v·U+2028 등도 잡는다(BAD_CHAR가 먼저 막지만 이중 방어). fls·fprint*는 파일을 쓰는 find 동작이고 tail -f/-F/--follow/--retry는 끝나지 않는다.
const READ_BAD = /\s-(exec|execdir|ok|okdir|delete|fprint\w*|fls)(?=\s|$)|^\s*tail\b.*\s(-[0-9a-zA-Z]*[fF][0-9a-zA-Z]*|--follow\S*|--retry)(?=\s|$)|\.env\b/i; // 따옴표를 벗긴 명령에 적용
// 위치 인자는 모두 상대 경로만(MANIFEST). node --test는 테스트 파일 모양만, npm 계열은 위치 인자 없음, go는 ./...도 받는다.
const TEST_FILE = String.raw`(?!/)(?![A-Za-z]:)(?![^ \t]*\.\.)(?=[^ \t]*\.test\.(?:mjs|cjs|js)(?=[ \t]|$))${PLAIN}`;
const LEAD_RUN = new RegExp(String.raw`^[ \t]*(?:(?:npm|pnpm|yarn)${SEP}(?:test|run${SEP}(?:test|build|lint))|cargo${SEP}(?:test|build|check)(?:${SEP}--manifest-path(?:=|${SEP})${MANIFEST})?(?:${SEP}${MANIFEST})*|(?:pytest|python3?${SEP}-m${SEP}pytest)(?:${SEP}${MANIFEST})*|go${SEP}test(?:${SEP}(?:\./\.\.\.|${MANIFEST}))*|node${SEP}--test(?:${SEP}${TEST_FILE})+)[ \t]*$`);
const RUN_BAD = /\.orbit|\.claude/i; // Lead가 쓸 수 있는 곳의 파일을 실행하지 못하게
const BAD_CHAR = /[^\S \t]|[\x00-\x08\x0e-\x1f\x7f-\x9f]/; // 공백·탭 밖의 공백류(개행·\v·\f·NBSP·U+2028 …)와 제어 문자
const NO_META = /[\\{}]/; // 셸이 푸는 \x·{a,b}: 검사가 보는 모양과 실제 인자가 달라진다
const gateCheck = (g) => new RegExp(String.raw`^[ \t]*node ["']?${g}["']?(?=[ \t]+check\b)`); // 관문 파일 경로의 \(Windows)만 NO_META에서 뺀다
const shellSafe = (cmd, g) => !BAD_CHAR.test(cmd) && !NO_META.test(cmd.replace(gateCheck(g), ''));
const UNQUOTED_GLOB = /[*?[\]~]/; // 따옴표 구간을 지운 뒤에 적용
const OPT_TOKEN = /^-[A-Za-z0-9_=.-]+$/; // 따옴표를 벗긴 토큰 중 -로 시작하는 것은 이 모양만
const readOk = (cmd) => {
  const bare = cmd.replace(/["']/g, '');
  return LEAD_READ.test(cmd)
    && !UNQUOTED_GLOB.test(cmd.replace(/"[^"]*"|'[^']*'/g, ''))
    && !READ_BAD.test(bare)
    && bare.trim().split(/[ \t]+/).every((t) => !t.startsWith('-') || OPT_TOKEN.test(t));
};
// 읽기 전용 역할·librarian의 읽기 명령(ls·cat·head·tail·wc·pwd·grep·find). 이 역할들은 Read 도구로 같은 파일을 이미 읽을 수 있다.
const readOkQ = (cmd) => !BAD_CHAR.test(cmd) && readOk(flat(cmd));
const runOk = (cmd) => LEAD_RUN.test(cmd) && !RUN_BAD.test(cmd);
const leadOk = (cmd, g, root) => shellSafe(cmd, g) && (shellOk(cmd, [leadShell(g)]) || readOk(cmd) || runOk(cmd) || costShell(root).test(cmd)); // shellSafe는 세 형태 모두에 걸린다

const branchOf = (cwd) => {
  try {
    return gitOut(cwd, ['symbolic-ref', '--short', 'HEAD']).trim();
  } catch {}
  try {
    // HEAD가 떼어졌어도 run 브랜치에서 멈춘 rebase면 그 브랜치로 본다
    const gd = gitOut(cwd, ['rev-parse', '--absolute-git-dir']).trim();
    for (const d of ['rebase-merge', 'rebase-apply']) {
      try {
        const m = /^refs\/heads\/(orbit\/[\w./-]+)$/.exec(readFileSync(join(gd, d, 'head-name'), 'utf8').trim());
        if (m) return m[1];
      } catch {}
    }
  } catch {}
  return 'main'; // 모르면 보호 브랜치로 취급
};

// 출고 = 모든 push, 브랜치 강제 이동·이름 변경·복사, update-ref, gh pr merge, 별칭 정의, GIT_CONFIG_*, 그리고 main/master로 들어가는 merge·pull·rebase·reset --hard. run 브랜치(orbit/<run-id>) 안에서는 자유.
// 한 명령 안에서 브랜치나 위치(cd·pushd·chdir·sl·Set/Push-Location·-C·--git-dir·--work-tree·GIT_DIR·GIT_WORK_TREE)를 바꾸면 지금 브랜치를 믿을 수 없으므로 보호 브랜치로 본다. 문자열 검사라 우회 가능(gate 스킬 참조).
const GIT = String.raw`(?<![.\w-])git(\.exe)?["']?\s+`; // 따옴표 형태도 잡는다
const gitSub = (name) => new RegExp(`${GIT}(-[Cc]\\s+\\S+\\s+|-\\S+\\s+)*${name}\\b`); // 옵션 뒤의 하위 명령만
const FORCE_MOVE = new RegExp(
  `${GIT}(-\\S+\\s+)*(branch\\b[^;&|\\n]*\\s(-[a-zA-Z]*[fMmCc]|--force|--move|--copy)(?![\\w-])|switch\\b[^;&|\\n]*\\s(-[a-zA-Z]*C[a-zA-Z]*|--force-c[a-z-]*)(?![\\w-])|checkout\\b[^;&|\\n]*\\s-[a-zA-Z]*B[a-zA-Z]*\\b)`,
);
// 위치 변경. 원문 전체에 적용한다(메시지 속 단어도 막힌다: 메시지는 -F <파일>). i: PowerShell은 대소문자를 가리지 않는다. -C(대문자만)는 -c(설정)와 구분한다.
const locates = (c) => /\b(cd|pushd|chdir|sl|Set-Location|Push-Location)\b|--git-dir|--work-tree|\bGIT_(DIR|WORK_TREE)\b/i.test(c) || /\s-C\s/.test(c.replace(/\btar\b[^;&|\r\n]*/g, '')); // tar -C <폴더>는 풀 위치일 뿐 git이 도는 위치를 바꾸지 않는다
const moves = (c) => /\b(switch|checkout)\b/.test(c) || locates(c);
const PUBLISH = /\b(npm|pnpm|yarn)\s+(-\S+\s+)*publish\b|\bcargo\s+publish\b|\bgh\s+release\s+create\b|\b(vercel|netlify|firebase|wrangler|fly|flyctl)\b[^;&|\n]*\bdeploy\b|\bvercel\b[^;&|\n]*\s--prod\b/;
const GH_MERGE = /\bgh(\.exe)?\s+pr\s+merge\b/;
const SHIP_FORMS = ['merge', 'pull', 'rebase']; // main으로 들어가면 출고(reset --hard는 따로)
const REF_FORMS = [...SHIP_FORMS, 'reset', 'update-ref']; // 명령 안의 ref가 대상을 정하는 형태: 현재 브랜치 대체 금지
const refForm = (cmd) => REF_FORMS.some((n) => gitSub(n).test(cmd)) || FORCE_MOVE.test(cmd) || GH_MERGE.test(cmd);
// merge 인자에 orbit/<id>가 아닌 ref가 있으면 true(옵션과 -m 메시지는 제외). 연결된 merge도 각각 본다(Q5).
const MERGE_ARGS = new RegExp(`${GIT}(?:-[Cc]\\s+\\S+\\s+|-\\S+\\s+)*merge\\b([^;&|\\n]*)`, 'g');
// 메시지(-m)·메시지 파일(-F)은 구분자를 품을 수 있어 먼저 걷어내고, 따옴표 친 ref는 따옴표를 벗겨 본다.
const foreignMerge = (cmd) =>
  [...cmd.replace(/\s-[mF]\s+("[^"]*"|'[^']*'|\S+)/g, '').matchAll(MERGE_ARGS)].some((m) =>
    m.at(-1).split(/\s+/).some((t) => t && !t.startsWith('-') && !/^(["']?)orbit\/[\w.-]+\1$/.test(t)));
// 머지만 하는 명령인가: merge가 있고 push·pull·rebase·reset·update-ref·fetch, 브랜치 강제 이동, gh pr merge, 별칭·git 설정 환경변수가 없다.
const mergeOnly = (cmd) =>
  gitSub('merge').test(cmd) && !['push', 'pull', 'rebase', 'reset', 'update-ref', 'fetch'].some((n) => gitSub(n).test(cmd))
  && !FORCE_MOVE.test(cmd) && !GH_MERGE.test(cmd) && !/\balias\./.test(cmd) && !/\bGIT_CONFIG_/.test(cmd);
function isShip(cmd, cwd) {
  if (gitSub('push').test(cmd) || gitSub('update-ref').test(cmd) || FORCE_MOVE.test(cmd) || GH_MERGE.test(cmd)) return true;
  if (/\bgit(\.exe)?\b[^\n]*\balias\./.test(cmd) || /\bGIT_CONFIG_(COUNT|KEY_|VALUE_|PARAMETERS)/.test(cmd)) return true; // 별칭·환경변수 설정으로 push를 감추는 우회
  // run 브랜치에서 main을 바꾸는 형태: rebase가 main을 옮긴다(rebasesMain), fetch . <src>:main
  if (/\brebase\b[^;&|\n]*\s[^-\s]\S*\s+(main|master)(?![\w./-])/.test(cmd) || rebasesMain(cmd) || (gitSub('fetch').test(cmd) && /:\+?(refs\/heads\/)?(main|master)(?![\w./-])/.test(cmd))) return true;
  if (!SHIP_FORMS.some((n) => gitSub(n).test(cmd)) && !(gitSub('reset').test(cmd) && /\s--hard\b/.test(cmd))) return false;
  return moves(cmd) || /^(main|master)$/.test(branchOf(cwd));
}

// rebase가 옮기는 브랜치(--root면 첫 위치 인자, 아니면 둘째)가 main/master인가. git이 든 따옴표 문자열(bash -c "…", $(…))은 따옴표만 벗겨 안의 git을 보고,
// 그 밖의 따옴표 문자열은 구분자·공백을 _로 바꿔 한 토큰으로 본다.
const REBASE_ARGS = new RegExp(`${GIT}(?:-[Cc]\\s+\\S+\\s+|-\\S+\\s+)*rebase\\b([^;&|\\n]*)`, 'g');
const rebasesMain = (cmd) =>
  [...cmd.replace(/"[^"]*"|'[^']*'/g, (s) => (/\bgit/.test(s) ? s.slice(1, -1) : s.slice(1, -1).replace(/[\s;&|]/g, '_'))).matchAll(REBASE_ARGS)].some((m) => {
    const pos = [];
    let root = false;
    const toks = m.at(-1).split(/\s+/).filter(Boolean).map((t) => t.replace(/[)`]+$/, '')); // $(…)·백틱의 닫는 기호
    for (let i = 0; i < toks.length; i++) {
      if (/^(--onto|-s|--strategy|-X|--strategy-option|-x|--exec)$/.test(toks[i])) i++; // 값을 받는 옵션
      else if (toks[i].startsWith('-')) root ||= toks[i] === '--root';
      else pos.push(toks[i]);
    }
    return /^(refs\/heads\/)?(main|master)$/.test(pos[root ? 0 : 1] ?? '');
  });

// git이 실행될 위치. 맨 앞의 프로젝트 안 문자 그대로의 `git -C <경로>`·`cd <경로> &&|;`만 인정하고, 그 밖의 위치 변경이 있거나 경로가 프로젝트 밖이면 null(모름).
const AT = /^\s*(?:git -C ([\w.\\/:-]+)(?=\s)|cd ([\w.\\/:-]+)\s*(?:&&|;))/;
function whereOf(cmd, cwd, root) {
  const m = AT.exec(cmd);
  if (locates(m ? cmd.slice(m[0].length) : cmd)) return null;
  if (!m) return cwd;
  const dir = resolve(cwd, m[1] ?? m[2]);
  return inside(canon(resolve(root)).path, canon(dir).path) ? dir : null;
}

// 명령이 가리키는 run-id 목록. 명령 안의 orbit/<id>를 모두 모은다. 없으면 ref 없는 형태(push, publish·deploy)에 한해 현재 브랜치로 대체하되,
// 한 명령 안에서 브랜치·위치가 바뀌면 대체하지 않는다. 그래도 없으면 null.
const ORBIT_ID = /(?<![\w./-])orbit\/([\w.-]+)/g; // id 판정: 옛 정규식 그대로(상위 집합)
const ORBIT_REF = /(?<![\w./-])orbit\/([\w.-]+)(?=$|[\s"':;&|)])/g; // COMMIT 대조 대상용: orbit/<id>/x·orbit/<id>~1 같은 뒤꼬리 ref는 run 브랜치가 아니다
function shipRunId(cmd, cwd, fallback = false) {
  const ids = [...cmd.matchAll(ORBIT_ID)].map((m) => m[1]);
  if (ids.length) return ids;
  if (!fallback || moves(cmd)) return null;
  const m = /^orbit\/([\w.-]+)/.exec(branchOf(cwd));
  return m ? [m[1]] : null;
}

// 이 쓰기가 끝난 뒤의 파일 내용. 알 수 없으면 null.
function afterWrite(tool, input, file) {
  if (tool === 'Write') return typeof input.content === 'string' ? input.content : null;
  if (tool !== 'Edit' || typeof input.old_string !== 'string' || typeof input.new_string !== 'string') return null;
  try {
    const cur = readFileSync(file, 'utf8');
    if (!cur.includes(input.old_string)) return null;
    return input.replace_all ? cur.split(input.old_string).join(input.new_string) : cur.replace(input.old_string, () => input.new_string);
  } catch {
    return null;
  }
}

// STATE.json 쓰기 검사: track 하향 금지, verify 등이 실패한 채 stage "done" 금지.
function stateFailure(next, file, root) {
  let st;
  try {
    st = JSON.parse(next);
  } catch {
    return 'STATE.json의 새 내용을 해석할 수 없음';
  }
  const rank = TRACKS.indexOf(st?.track);
  if (rank < 0) return 'STATE.json에 올바른 track이 없음';
  if (existsSync(file)) {
    let cur = -1;
    try {
      cur = TRACKS.indexOf(JSON.parse(readFileSync(file, 'utf8')).track);
    } catch {}
    if (cur < 0) return '현재 STATE.json을 읽을 수 없음';
    if (rank < cur) return `track 하향 차단 (${TRACKS[cur]} → ${TRACKS[rank]})`;
  }
  if (st.stage === 'done' && !(st.track === 'quick' && docsOnly(root, rev(root, `orbit/${basename(dirname(file))}`)))) {
    const fails = SHIP[st.track].map((g) => gateFailure(dirname(file), g)).filter(Boolean);
    if (fails.length) return `stage "done" 차단 — 관문 미통과: ${fails.join('; ')}`;
  }
  return null;
}

const GIT_INV = new RegExp(`${GIT}(?:-[Cc]\\s+\\S+\\s+|-\\S+\\s+)*([^;&|\\n]*)`, 'g');
// 아래 세 읽기 판정은 하위명령 + 인자 전체(subs의 한 항목)가 읽기 형태와 정확히 맞을 때만 참이다(읽기 옵션이 "있는지"만 보면 쓰기가 통과한다: F3).
const TAIL = String.raw`(?:\s*[12]?>{1,2}\s*[\w./-]*)?\s*\)*["'\`]?\)*\s*$`; // 끝의 리다이렉션 하나와 $(…)·따옴표의 닫는 기호(빈 인자 ""는 인자다)
// F3: git config는 첫 위치 인자에서 옵션 해석을 멈춘다(그 뒤의 --list·-l은 값이다). 읽기 동작(--list·-l·--get*)이 위치 인자보다 앞에 있고 나머지 옵션이 범위·표시 옵션뿐이어야 읽기다.
const CFG_OPT = String.raw`(?:--(?:global|local|system|worktree|show-origin|show-scope|null|name-only|includes|no-includes|bool|int|bool-or-int|path|type=\w+|file=[\w./:~-]+)|-z|(?:-f|--file)\s+[\w./:~-]+)`;
const CONFIG_READ = new RegExp(String.raw`^config(?:\s+${CFG_OPT})*\s+(?:(?:--list|-l)(?:\s+${CFG_OPT})*${TAIL}|--get(?:-all|-regexp|-urlmatch|-color|-colorbool)?(?:\s+${CFG_OPT})*(?:\s+(?!-)\S+)+\s*$)`);
// F1: 대체 객체(refs/replace)가 있으면 git은 검토한 커밋 해시로 다른 내용을 읽는다(COMMIT 대조가 속는다). 목록 보기만 읽기다.
const REPLACE_READ = new RegExp(String.raw`^replace(?:\s+(?:-l|--list)(?:\s+--format=\w+)?)?${TAIL}`);
// F2: symbolic-ref 쓰기(ref 둘·-d·-m)는 switch 없이 HEAD를 main으로 옮긴다. 읽기 옵션과 ref 이름 하나만 읽기다({a,b}·$ 등 셸이 푸는 문자가 있으면 읽기가 아니다).
const SYMREF_READ = new RegExp(String.raw`^symbolic-ref(?:\s+(?:-q|--quiet|--short|--recurse|--no-recurse))*\s+["']?[\w.][\w./-]*["']?${TAIL}`);
// main/master 위에서 허용하는 git. merge는 앞의 출고 판정(관문·COMMIT 대조)을 통과한 것만 여기 온다.
const MAIN_READ = /^((status|log|diff|show|rev-parse|ls-files|blame|grep|archive|merge)\b|worktree list\b|branch(\s+--show-current)?\s*$|fetch\b(?!.*:\+?(refs\/heads\/)?(main|master)(?![\w./-]))|switch(\s+-c)?\s+[^\s-]\S*\s*$)/; // checkout은 브랜치 이동과 경로 체크아웃(작업 트리 변경 버림)을 구분할 수 없어 main에서는 막는다

// 막아야 하면 사유(문자열), 아니면 null.
export function decide(p, root = ROOT) {
  const tool = p.tool_name;
  const input = p.tool_input ?? {};
  const isLead = !p.agent_id; // agent_id는 서브에이전트 안에서만 온다
  const role = roleOf(p);

  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const raw = input.file_path ?? input.notebook_path;
    if (typeof raw !== 'string') return '편집 대상 경로를 알 수 없음';
    const resolved = resolve(p.cwd ?? root, raw);
    const { path: file, tail } = canon(resolved);
    if (odd(resolved, tail)) return `경로를 정규화할 수 없어 차단: ${raw}`;
    const croot = canon(resolve(root)).path;
    const orbit = join(croot, '.orbit');
    // 경로 모양으로 본다: worktree 사본, 캐시 위치, 어느 깊이의 플러그인 폴더도 포함
    if (
      /(^|[\\/])\.claude-plugin[\\/]/i.test(file) ||
      /(^|[\\/])hooks[\\/](hooks\.json|gate\.mjs|gate\.test\.mjs)$/i.test(file) ||
      /(^|[\\/])\.claude[\\/](hooks[\\/]|settings(\.local)?\.json$)/i.test(file) ||
      /(^|[\\/])\.claude\.json$/i.test(file) ||
      /(^|[\\/])\.git([\\/]|$)/i.test(file) || // 어느 깊이의 .git/ 아래, worktree의 .git 파일
      /(^|[\\/])\.gitconfig$/i.test(file) ||
      /[\\/]\.config[\\/]git([\\/]|$)/i.test(file) ||
      (process.env.XDG_CONFIG_HOME && inside(canon(join(resolve(process.env.XDG_CONFIG_HOME), 'git')).path, file)) ||
      inside(canon(HERE).path, file)
    )
      return '관문 훅·플러그인 매니페스트·settings.json·.claude.json·.git/ 전체·사용자 git 설정(.gitconfig, ~/.config/git)은 에이전트가 수정할 수 없음 (사람이 Claude 밖에서 고친다)';
    // 플러그인이 프로젝트 밖에 있으면(앱 번들·캐시) 그 폴더 전체를 쓸 수 없다. 앱이 조율 스크립트를 읽히려고 그 폴더를 읽기 폴더로 넘기므로(--add-dir) 편집 권한까지 열리지 않게 한다.
    const plugin = canon(resolve(HERE, '..')).path;
    if (!inside(croot, plugin) && inside(plugin, file)) return '플러그인(하네스) 폴더는 에이전트가 수정할 수 없음 (앱에 든 하네스는 앱을 다시 빌드해 바꾼다)';
    const mem = join(canon(homedir()).path, '.claude', 'projects');
    if (inside(mem, file) && /^[^\\/]+[\\/]memory[\\/]/i.test(relative(mem, file))) {
      // Claude Code 자동 메모리: Lead가 현재 프로젝트 폴더에 쓸 때만. 슬러그가 안 맞으면(비ASCII, 200자 초과, worktree 등) 닫힌다.
      const slug = memorySlug(resolve(root));
      if (isLead && slug && inside(canon(join(homedir(), '.claude', 'projects', slug, 'memory')).path, file)) return null;
      return '자동 메모리는 Lead만, 현재 프로젝트 폴더에만 쓸 수 있음';
    }
    if (/(^|[\\/])(\.claude([\\/]|$)|CLAUDE(\.local)?\.md$|\.mcp\.json$)/i.test(file) && !configApproved(root))
      return '설정 경로(CLAUDE.md, .claude/, .mcp.json)는 full 트랙 + config 승인이 있는 run에서만 쓸 수 있음';
    if (inside(orbit, file)) {
      const rel = posixRel(orbit, file);
      if (/^wt\//i.test(rel) && !CODERS.includes(role)) return '.orbit/wt/는 engineer·debugger·devops만 쓸 수 있음';
      const wt = /^wt\/([^/]+)\//i.exec(rel);
      if (wt) return scopeFailure(root, croot, raw, resolved, file, role, wt[1]); // 여기까지 오면 CODERS
      // 셸을 제한 없이 못 쓰는 쓰기 주체(Lead 포함)는 실행될 만한 파일(.js·.sh 등)을 .orbit/에 못 둔다
      if (!FREE_SHELL.includes(role) && !/(^|\/)[^/.]+$|\.(md|json|txt|ya?ml)$/i.test(rel)) return '.orbit/에는 .md·.json·.txt·.yaml·확장자 없는 파일만 쓸 수 있음 (Lead·읽기 전용 역할)';
      const owner = OWNERS.find(([re]) => re.test(rel));
      if (owner) {
        if (owner[1] === null || (owner[1] === 'lead' ? !isLead : role !== owner[1]))
          return `.orbit/${rel}는 ${owner[1] ?? '사람'}만 쓸 수 있음`;
        if (/^runs\/[^/]+\/STATE\.json$/i.test(rel)) {
          const next = afterWrite(tool, input, file);
          return next === null ? 'STATE.json의 새 내용을 해석할 수 없음' : stateFailure(next, file, root);
        }
        if (/^current$/i.test(rel)) {
          const next = afterWrite(tool, input, file);
          if (next === null || !/^[\w.-]+\s*$/.test(next) || next.startsWith('.')) return '.orbit/current는 run-id 한 줄이어야 함';
        }
      }
      return null;
    }
    if (isLead) return 'Lead는 직접 코딩하지 않음: .orbit/ 밖의 파일은 서브에이전트(engineer 등)에게 맡길 것';
    if (CODERS.includes(role)) return scopeFailure(root, croot, raw, resolved, file, role, null);
    const rel = inside(croot, file) ? posixRel(croot, file) : null;
    if (rel !== null) {
      if (role === 'librarian' && (/\.md$/i.test(rel) || /^docs\//i.test(rel) || /^CHANGELOG[^/]*$/i.test(rel))) return null;
      if (role === 'designer' && /^design\//i.test(rel)) return null;
    }
    // 검증용 임시 스크립트: 셸을 자유롭게 쓰는 역할은 Claude Code가 세션마다 주는 임시 폴더(scratchpad)에 Write할 수 있다(셸로는 이미 쓸 수 있는 곳이다).
    if (rel === null && FREE_SHELL.includes(role) && /^(\/private)?\/tmp\/claude-\d+\/[^/]+\/[^/]+\/scratchpad\/[^/]+(\/[^/]+)*$/.test(file.replaceAll('\\', '/')) && !file.includes('..')) return null;
    return `${p.agent_type ?? '이 에이전트'}는 읽기 전용 역할이거나 쓰기 범위 밖: .orbit/ 안의 산출물만 쓸 수 있음 (코드는 ${CODERS.join('/')}, 문서는 librarian, design/는 designer)`;
  }

  if (tool === 'Bash' || tool === 'PowerShell') {
    // 대소문자를 가리지 않는 파일 시스템(macOS·Windows)에서는 GIT·Git도 git이다. 아래 git 검사는 소문자만 보므로 명령어 자리의 git을 소문자로 맞춘다.
    const cmd = String(input.command ?? '').replace(/\bgit(?:\.exe)?(?=["']?\s)/gi, (m) => m.toLowerCase());
    const cwd = p.cwd ?? root;
    const publish = PUBLISH.test(cmd);
    const ship = isShip(cmd, cwd);
    if (publish || ship) {
      const ids = shipRunId(cmd, cwd, (publish || gitSub('push').test(cmd)) && !refForm(cmd));
      const at = whereOf(cmd, cwd, root); // null: 명령이 위치를 바꿈(위치를 모름)
      const dir = at ?? cwd;
      const clean = [...cmd.matchAll(ORBIT_REF)].length;
      const idCount = [...cmd.matchAll(ORBIT_ID)].length;
      const run = currentRun(root);
      // quick 문서 전용: 머지만 하는 명령이 현재 run의 브랜치만 가리키고 main 대비 문서만 바뀌었으면 VERIFY·COMMIT 대조를 건너뛴다(push·배포는 예외 없음)
      const docShip = !publish && run?.track === 'quick' && at !== null && mergeOnly(cmd)
        && clean > 0 && clean === idCount && ids?.length > 0 && ids.every((i) => i === run.id)
        && docsOnly(dir, rev(dir, `orbit/${run.id}`));
      const fails = docShip ? [] : shipFailures(root, ids);
      // 관문을 통과했으면 출고 대상 커밋(명령 안의 orbit/<id>, 없으면 HEAD)이 VERIFY·SECURITY의 COMMIT과 맞아야 한다
      if (!fails.length && !docShip) {
        if (clean !== idCount) fails.push('orbit/<id> 뒤에 ~·/ 등이 붙은 ref는 run 브랜치가 아님');
        else {
          const why = commitFailure(run, rev(dir, clean ? `orbit/${ids[0]}` : 'HEAD'), dir);
          if (why) fails.push(why + NEXT);
        }
      }
      if (ship && foreignMerge(cmd)) fails.push('merge에 orbit/<id>가 아닌 ref가 섞임');
      if (publish && !approved(currentRun(root), 'deploy')) fails.push('deploy 승인 없음');
      if (fails.length) return `머지/푸시/배포 차단 — 관문 미통과: ${fails.join('; ')}`;
    }
    const g = gatePath(root);
    if (isLead && !leadOk(cmd, g, root))
      return `Lead는 관문 확인(node ${fileURLToPath(import.meta.url)} check … 또는 node ${join(root, 'harness/hooks/gate.mjs')} check …)과 git status/log/diff/show/grep/ls-files/branch(목록·--show-current만)/switch/merge, 읽기(ls/cat/head/tail/wc/pwd/grep/find), 옵션 없는 빌드·테스트(npm/pnpm/yarn test·run build·lint, cargo test/build/check, pytest, go test, node --test <경로>), run 비용 보기·코드 지도(node <플러그인>/scripts/run-cost.mjs · codemap.mjs --write)만 직접 실행(개행·\\·{} 불가). 나머지는 서브에이전트에게 맡길 것`;
    if (!isLead && !FREE_SHELL.includes(role) && !readOkQ(cmd) && !shellOk(cmd, role === 'librarian' ? [librarianShell(g)] : [READ_SHELL, ...(role === 'plan-checker' ? PLAN_CHECKER_SHELL : [])]))
      return `${p.agent_type ?? '이 에이전트'}의 셸은 ${role === 'librarian' ? '관문 확인과 git add/commit/switch/merge/status/log/diff/show/grep/ls-files만 허용(LIBRARIAN_SHELL)' : `git status/log/diff/show/grep/ls-files와 읽기(ls/cat/head/tail/wc/grep/find)만 허용(READ_SHELL${role === 'plan-checker' ? ', claude plugin validate' : ''})`}. 한 번에 명령 하나. 따옴표 밖의 리다이렉션·파이프·연결(; &&)은 차단`;
    // N4-S·N2-b: 명령 안의 git 호출마다 하위명령 + 인자를 모은다. git이 없는 명령(빌드·테스트)에서는 git을 실행하지 않는다.
    const subs = [...cmd.matchAll(GIT_INV)].map((m) => m.at(-1).trim());
    if (subs.some((s) => /^config\b/.test(s) && !CONFIG_READ.test(s)))
      return 'git config 쓰기는 모든 역할에서 차단 (사용자·저장소 git 설정 보호)';
    if (subs.some((s) => (/^replace\b/.test(s) && !REPLACE_READ.test(s)) || /refs[\\/]+replace/i.test(s)) || /GIT_REPLACE_REF_BASE/i.test(cmd))
      return 'git replace(대체 객체 만들기·지우기·편집)·refs/replace를 가리키는 git 명령·GIT_REPLACE_REF_BASE는 모든 역할에서 차단 (검토한 커밋 대조 보호. 목록은 git replace -l)';
    if (subs.some((s) => /^symbolic-ref\b/.test(s) && !SYMREF_READ.test(s)))
      return 'git symbolic-ref 쓰기(ref 둘·-d·-m)는 모든 역할에서 차단 (switch 없이 HEAD를 옮기는 우회. 읽기는 git symbolic-ref [--short] HEAD)';
    if (subs.length) {
      const at = subs.length > 1 && subs.some((s) => /^(switch|checkout)\b/.test(s)) ? null : whereOf(cmd, cwd, root); // 한 명령 안에서 브랜치가 바뀌면 모름
      const bad = at === null || /^(main|master)$/.test(branchOf(at)) ? subs.find((s) => !MAIN_READ.test(s)) : undefined;
      if (bad) return `main/master 위에서는 git 읽기·다른 브랜치로 가기·관문을 통과한 merge만 허용 (N2-b): ${bad.split(/\s/)[0]}`;
    }
    // git 쪽 강제(reference-transaction 훅)를 끄거나 비껴가는 모양. 훅은 CLAUDECODE가 있는 명령만 막으므로 그 변수를 건드리는 것도 같다.
    if (/CLAUDECODE|hooksPath|reference-transaction|git-guard\.mjs["']?\s+(?!status\b)/i.test(cmd) || /\benv\s+(-\S*[iu]|--ignore-environment|--unset)/.test(cmd))
      return 'git 쪽 강제(훅)를 끄거나 비껴가는 명령(CLAUDECODE·hooksPath·reference-transaction·env -i/-u·git-guard 설치·제거)은 셸에서 쓸 수 없음 (사람이 Claude 밖에서 한다)';
    if (/\.git[\\/]+hooks/i.test(cmd) && !shellOk(cmd, [inspectShell(g)]))
      return '.git/hooks를 가리키는 셸 명령은 읽기(ls, cat, grep 등) 한 줄만 허용';
    // S13: 모든 역할 공통. 문자열 검사라 우회 가능(gate 스킬 참조).
    if (/disableAllHooks|ORBIT_GATE/i.test(cmd)) return '관문을 끄는 설정(disableAllHooks·ORBIT_GATE)은 셸에서 쓸 수 없음';
    if (/gate\.mjs|hooks\.json|\.claude-plugin|\.claude[\\/]+settings|settings\.local\.json/i.test(cmd) && !shellOk(cmd, [inspectShell(g)]))
      return '관문·설정 파일을 가리키는 셸 명령은 읽기·테스트 실행(git status/log/diff/show, node --test, grep, cat, shasum, cmp, diff, wc, head, tail, ls) 한 줄만 허용. 파이프·리다이렉션·연결을 떼고 다시 실행하거나 Read·Grep 도구를 쓸 것';
    return null;
  }
  return null;
}

function cli(args) {
  if (args[0] === 'ref') {
    let code = 0;
    for (const line of readFileSync(0, 'utf8').split('\n')) {
      const [old, neu, ref] = line.trim().split(/\s+/);
      if (!/^refs\/heads\/(main|master)$/.test(ref ?? '')) continue;
      const why = refFailure(ROOT, old, neu);
      if (why) {
        console.error(`[orbit gate] ${ref}를 바꿀 수 없음 — ${why}. 머지 도중이었다면 git merge --abort로 되돌린다.`);
        code = 1;
      }
    }
    return code;
  }
  if (args[0] !== 'check') {
    console.error('usage: gate.mjs check [plan|review|verify|security|ship]');
    return 64;
  }
  const what = args[1] ?? 'ship';
  const run = currentRun();
  if (!run) return console.log('FAIL 활성 run 없음'), 1;
  const gates = what === 'ship' ? SHIP[run.track] : [what];
  if (!gates.every((g) => Object.hasOwn(GATES, g))) return console.error(`모르는 관문: ${what}`), 64;
  if (what === 'ship' && run.track === 'quick') {
    const t = rev(ROOT, `orbit/${run.id}`);
    if (docsOnly(ROOT, t)) return console.log(`PASS docs-only ${t.slice(0, 7)}: main 대비 문서만 바뀜(VERIFY·COMMIT 생략)\nrun=${run.id} track=${run.track}`), 0;
  }
  let code = 0;
  for (const g of gates) {
    const why = gateFailure(run.dir, g);
    console.log(why ? `FAIL ${g}: ${why}` : `PASS ${g}`);
    if (why) code = 1;
  }
  if (what === 'ship') {
    const t = rev(ROOT, `orbit/${run.id}`);
    const why = commitFailure(run, t, ROOT);
    console.log(why ? `FAIL commit: ${why}${NEXT}` : `PASS commit ${t.slice(0, 7)}`);
    if (why) code = 1;
  }
  console.log(`run=${run.id} track=${run.track}`);
  return code;
}

// PostToolUse 경고(막지 않음): design/tokens.json의 값(문자열·숫자 leaf)에 없는 hex 색·Npx를 additionalContext로 알린다. 어떤 오류도 조용히 통과.
// 색은 소문자·3자리→6자리로 맞춰 비교(4·8자리 알파는 소문자만), 크기는 문자열 정확 일치.
const tokenValues = (n, out = new Set()) => {
  if (n && typeof n === 'object') Object.values(n).forEach((v) => tokenValues(v, out));
  else if (typeof n === 'string' || typeof n === 'number') out.add(String(n));
  return out;
};
const norm = (v) => {
  v = v.toLowerCase();
  return /^#[0-9a-f]{3}$/.test(v) ? '#' + [...v.slice(1)].map((c) => c + c).join('') : v;
};
const STYLE_FILE = /\.(css|scss|less|tsx|jsx|vue|svelte|html)$/i;
export function designWarn(p, root = ROOT) {
  const file = p.tool_input?.file_path;
  if (!['Edit', 'Write'].includes(p.tool_name) || typeof file !== 'string' || !STYLE_FILE.test(file)) return null;
  const tokens = new Set([...tokenValues(JSON.parse(readFileSync(join(root, 'design/tokens.json'), 'utf8')))].map(norm)); // 잘못된 tokens.json은 예외 → 조용히 통과
  const text = readFileSync(resolve(p.cwd ?? root, file), 'utf8');
  const found = new Set((text.match(/#[0-9a-f]{3,8}\b|\b\d+(\.\d+)?px\b/gi) ?? []).map(norm));
  const extra = [...found].filter((v) => !tokens.has(v));
  return extra.length ? `design/tokens.json에 없는 값이 ${file}에 하드코딩됨: ${extra.slice(0, 20).join(', ')}${extra.length > 20 ? ` 외 ${extra.length - 20}개` : ''}. 토큰을 쓰거나 designer와 토큰 추가를 협의할 것.` : null;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'design-warn') {
    try {
      const msg = designWarn(JSON.parse(readFileSync(0, 'utf8')));
      if (msg) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } }));
    } catch {}
    process.exit(0);
  }
  if (process.argv.length > 2) process.exit(cli(process.argv.slice(2)));
  if (process.env.ORBIT_GATE === 'off') process.exit(0);
  let reason;
  try {
    reason = decide(JSON.parse(readFileSync(0, 'utf8')));
  } catch (e) {
    reason = `관문 훅이 입력을 해석하지 못함 (${e.message})`; // 관문은 닫힌 쪽으로 실패
  }
  if (reason) {
    console.error(`[orbit gate] ${reason}`);
    process.exit(2);
  }
}
