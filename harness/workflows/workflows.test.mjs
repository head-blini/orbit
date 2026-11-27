// 조율 스크립트(plan.mjs·run.mjs)의 순서·반복·모델 고르기를 가짜 에이전트로 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
// 워크플로 스크립트를 실행기처럼 돌린다. reply(호출)이 각 에이전트의 응답을 정한다.
async function runScript(file, args, reply) {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8').replace('export const meta', 'const meta');
  const calls = [];
  const logs = [];
  const agent = async (prompt, opts = {}) => {
    const call = { prompt, role: opts.agentType?.replace('orbit:', ''), label: opts.label, model: opts.model, effort: opts.effort, phase: opts.phase, n: calls.length };
    calls.push(call);
    return reply(call, calls);
  };
  const parallel = (thunks) => Promise.all(thunks.map((t) => t().catch(() => null)));
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', src);
  const result = await fn(agent, parallel, null, () => {}, (m) => logs.push(m), args, { total: null });
  return { result, calls, logs };
}
const count = (calls, role) => calls.filter((c) => c.role === role).length;

const PLAN = { wrote: true, tasks: [{ id: 'T1', wave: 1, tier: '보통' }], note: 'n' };
const PASS = { wrote: true, verdict: 'PASS', failures: [], criteria: { total: 3, auto: 2, human: [{ id: 'C3', text: '창 크기' }] } };
const FAIL = { wrote: true, verdict: 'FAIL', failures: ['C2 명령 없음'], criteria: { total: 3, auto: 3, human: [] } };
const planArgs = (o = {}) => ({ run: 'r1', track: 'standard', runDir: '/p/.orbit/runs/r1', goal: '요청', ...o });

test('meta는 순수 리터럴이고 phase 제목이 본문과 맞는다', () => {
  for (const f of ['./plan.mjs', './run.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(src.startsWith('export const meta = {'), f);
    const head = src.slice(0, src.indexOf('\n}\n') + 2);
    assert.doesNotMatch(head, /\$\{|\.\.\.|\bargs\b/, f + ' meta에 보간·전개가 없어야 한다');
    const titles = [...head.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
    for (const p of new Set([...src.matchAll(/phase\('([^']+)'\)/g)].map((m) => m[1]))) assert.ok(titles.includes(p), `${f}: phase ${p}`);
    assert.doesNotMatch(src, /Date\.now|Math\.random|new Date\(\)|require\(|import /, f + ' 금지된 API');
  }
});

test('plan: 한 번에 통과하면 architect 1 · plan-checker 1, 요약을 돌려준다', async () => {
  const { result, calls } = await runScript('./plan.mjs', planArgs(), (c) => (c.role === 'architect' ? PLAN : PASS));
  assert.deepEqual([count(calls, 'architect'), count(calls, 'plan-checker')], [1, 1]);
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.loops, 0);
  assert.deepEqual(result.criteria.human, [{ id: 'C3', text: '창 크기' }]);
  assert.deepEqual(result.tasks, PLAN.tasks);
  assert.match(calls[0].prompt, /^RUN: r1 {3}TRACK: standard\nRUN_DIR: \/p\/\.orbit\/runs\/r1\nROLE: architect\nGOAL: 요청\n/);
  assert.match(calls[1].prompt, /WRITE: \/p\/\.orbit\/runs\/r1\/PLAN_CHECK\.md/);
});

test('plan: 실패하면 설계로 되돌리고, 되돌릴 때마다 모델을 한 등급 올리되 opus까지만', async () => {
  let n = 0;
  const { result, calls } = await runScript('./plan.mjs', planArgs(), (c) => (c.role === 'architect' ? PLAN : ++n < 3 ? FAIL : PASS));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.loops, 2);
  assert.deepEqual(calls.filter((c) => c.role === 'architect').map((c) => c.model), ['opus', 'opus', 'opus']);
  assert.deepEqual(calls.filter((c) => c.role === 'plan-checker').map((c) => c.model), ['sonnet', 'opus', 'opus']);
  assert.match(calls[2].prompt, /PLAN_CHECK\.md가 지적한 실패 항목만 Edit로/);
});

test('plan: 한도를 넘으면 멈추고 FAIL', async () => {
  const { result, calls } = await runScript('./plan.mjs', planArgs({ maxLoops: 1 }), (c) => (c.role === 'architect' ? PLAN : FAIL));
  assert.equal(result.verdict, 'FAIL');
  assert.match(result.stopped, /한도\(1회\)/);
  assert.deepEqual([count(calls, 'architect'), count(calls, 'plan-checker')], [2, 2]);
});

test('plan: 결과 파일을 안 쓰면 한 번 더 시키고, 그래도 안 쓰면 멈춘다', async () => {
  let n = 0;
  const a = await runScript('./plan.mjs', planArgs(), (c) => (c.role === 'architect' ? PLAN : ++n === 1 ? { ...PASS, wrote: false } : PASS));
  assert.equal(a.result.verdict, 'PASS');
  assert.equal(count(a.calls, 'plan-checker'), 2);
  assert.match(a.calls[2].prompt, /Write 도구로 쓴다/);
  const b = await runScript('./plan.mjs', planArgs(), (c) => (c.role === 'architect' ? PLAN : { ...PASS, wrote: false }));
  assert.equal(b.result.verdict, 'FAIL');
  assert.match(b.result.stopped, /쓰지 못함/);
});

test('plan: 트랙과 사용자 고정이 모델을 정한다', async () => {
  const models = async (args) => (await runScript('./plan.mjs', planArgs(args), (c) => (c.role === 'architect' ? PLAN : c.role === 'challenger' ? { findings: [] } : PASS))).calls.filter((c) => c.role !== 'challenger').map((c) => c.model);
  assert.deepEqual(await models({ track: 'standard' }), ['opus', 'sonnet']);
  assert.deepEqual(await models({ track: 'full' }), ['fable', 'opus']);
  assert.deepEqual(await models({ models: { architect: 'haiku' } }), ['haiku', 'sonnet']);
});

const OK = { ok: true, commit: 'abc1234' };
const CLEAN = { findings: [], checked: 'diff' };
const QA_PASS = { verdict: 'PASS', commit: 'c'.repeat(40), pass: 3, fail: 0, unverified: 0, human: 1, failed: [] };
const QA_FAIL = { verdict: 'FAIL', commit: 'c'.repeat(40), pass: 2, fail: 1, unverified: 0, human: 0, failed: ['C2 버튼 글자 다름'] };
const runArgs = (o = {}) => ({
  run: 'r1', track: 'standard', runDir: '/p/.orbit/runs/r1', branch: 'orbit/r1', pluginRoot: '/plug',
  tasks: [{ id: 'T1', wave: 1, tier: '가벼움' }, { id: 'T2', wave: 1, tier: '어려움' }, { id: 'T3', wave: 2, role: 'librarian' }],
  reviewers: ['reviewer-correctness', 'reviewer-rules'], security: false, ...o,
});
const happy = (c) => (c.role === 'qa' ? QA_PASS : c.role?.startsWith('reviewer-') ? CLEAN : c.role === 'security' ? { verdict: 'PASS', blocking: [] } : OK);

test('run: 웨이브 순서, 같은 웨이브는 함께, 태스크 등급대로 모델과 추론 강도', async () => {
  const { result, calls } = await runScript('./run.mjs', runArgs(), happy);
  assert.deepEqual(calls.map((c) => c.label), ['engineer T1', 'engineer T2', 'engineer T3', 'reviewer-correctness', 'reviewer-rules', 'qa']);
  assert.deepEqual(calls.slice(0, 3).map((c) => c.model), ['haiku', 'opus', 'sonnet']);
  assert.deepEqual(calls.slice(0, 3).map((c) => c.effort), ['low', undefined, undefined]);
  assert.deepEqual(calls.slice(3).map((c) => c.model), ['opus', 'sonnet', 'sonnet']);
  assert.equal(result.reached, 'verify');
  assert.equal(result.stopped, null);
  assert.equal(result.review.verdict, 'PASS');
  assert.match(result.review.text, /VERDICT: PASS\n$/);
  assert.equal(result.verify.human, 1);
  assert.match(calls[0].prompt, /BRANCH: orbit\/r1/);
  assert.match(calls[5].prompt, /플러그인 루트: \/plug/);
});

test('run: 웨이브 2는 웨이브 1이 끝난 뒤에 시작한다', async () => {
  const order = [];
  await runScript('./run.mjs', runArgs({ phases: ['build'] }), async (c) => {
    order.push('start ' + c.label);
    await new Promise((r) => setTimeout(r, c.label === 'engineer T1' ? 20 : 1));
    order.push('end ' + c.label);
    return OK;
  });
  assert.ok(order.indexOf('start engineer T2') < order.indexOf('end engineer T1'), '같은 웨이브는 겹쳐 돈다');
  assert.ok(order.indexOf('start engineer T3') > order.indexOf('end engineer T1'), '다음 웨이브는 기다린다');
});

test('run: 구현이 실패하면 리뷰로 가지 않는다', async () => {
  const { result, calls } = await runScript('./run.mjs', runArgs(), (c) => (c.label === 'engineer T2' ? { ok: false, commit: '', note: '테스트 실패' } : happy(c)));
  assert.match(result.stopped, /구현 실패: T2\(테스트 실패\)/);
  assert.equal(count(calls, 'reviewer-correctness'), 0);
  assert.equal(calls.some((c) => c.label === 'engineer T3'), false);
});

test('run: 리뷰 차단 → 수정 → 고친 커밋만 다시 리뷰(차단 낸 리뷰어 + 정확성), 중복 지적은 합친다', async () => {
  const block = { severity: '차단', where: 'src/a.ts:3', problem: '빈 입력에서 크래시', confidence: '높음', repro: true };
  const weak = { severity: '차단', where: 'src/b.ts:9', problem: '느릴 수 있음', confidence: '낮음' };
  let round = 0;
  const { result, calls } = await runScript('./run.mjs', runArgs({ reviewers: ['reviewer-correctness', 'reviewer-rules', 'reviewer-tests'] }), (c, all) => {
    if (c.role?.startsWith('reviewer-')) {
      if (c.label === 'reviewer-correctness') round = 1;
      if (!c.label.includes('재검토')) return c.role === 'reviewer-rules' ? CLEAN : { findings: c.role === 'reviewer-tests' ? [block, weak] : [block] };
      return CLEAN;
    }
    return happy(c);
  });
  assert.equal(result.loops.review, 1);
  assert.equal(result.review.verdict, 'PASS');
  const labels = calls.map((c) => c.label);
  assert.ok(labels.includes('engineer 리뷰 수정 1'));
  assert.deepEqual(labels.filter((l) => l.includes('재검토')), ['reviewer-correctness 재검토 1', 'reviewer-tests 재검토 1']);
  const fix = calls.find((c) => c.label === 'engineer 리뷰 수정 1');
  assert.match(fix.prompt, /src\/a\.ts:3: 빈 입력에서 크래시/);
  assert.doesNotMatch(fix.prompt, /느릴 수 있음/, '신뢰도 낮고 재현 없는 지적은 참고로 내려가 수정 대상이 아니다');
  assert.equal(fix.effort, 'high');
  assert.match(calls.find((c) => c.label === 'reviewer-correctness 재검토 1').prompt, /리뷰 수정 커밋 abc1234만 다시 본다/);
  assert.equal(calls.find((c) => c.label === 'reviewer-tests 재검토 1').model, 'opus', '되돌아오면 한 등급 위');
  assert.ok(round === 1);
});

test('run: 리뷰 한도를 넘으면 멈추고 REVIEW 글은 FAIL', async () => {
  const block = { severity: '차단', where: 'a:1', problem: 'x', confidence: '높음' };
  const { result } = await runScript('./run.mjs', runArgs({ limits: { review: 1 } }), (c) => (c.role === 'reviewer-correctness' ? { findings: [block] } : happy(c)));
  assert.match(result.stopped, /리뷰 되돌림 한도\(1회\)/);
  assert.match(result.review.text, /## 차단 \(1\)\n- `a:1` — x \(reviewer-correctness, 신뢰도 높음\)/);
  assert.match(result.review.text, /VERDICT: FAIL\n$/);
  assert.equal(result.reached, 'build');
});

test('run: 검증 실패 → 원인 조사 → 실패한 행부터 재검증, security도 다시', async () => {
  let qa = 0;
  const { result, calls } = await runScript('./run.mjs', runArgs({ track: 'full', security: true }), (c) => (c.role === 'qa' ? (++qa === 1 ? QA_FAIL : QA_PASS) : happy(c)));
  assert.equal(result.loops.debug, 1);
  assert.equal(result.verify.verdict, 'PASS');
  assert.equal(count(calls, 'qa'), 2);
  assert.equal(count(calls, 'security'), 2);
  const dbg = calls.find((c) => c.role === 'debugger');
  assert.deepEqual([dbg.model, dbg.effort], ['opus', 'high']);
  assert.match(calls.filter((c) => c.role === 'qa')[1].prompt, /앞서 실패한 행\(C2 버튼 글자 다름\)을 먼저/);
  assert.equal(calls.find((c) => c.label === 'reviewer-rules').model, 'opus', 'full 트랙은 리뷰어 전원 어려움 등급');
});

test('run: 실패 없이 미검증만 남으면 원인 조사를 돌리지 않고 멈춘다', async () => {
  const { result, calls } = await runScript('./run.mjs', runArgs(), (c) => (c.role === 'qa' ? { ...QA_FAIL, fail: 0, unverified: 1, failed: ['C4 실제 창 필요'] } : happy(c)));
  assert.match(result.stopped, /미검증 1건\(실패 없음\): C4 실제 창 필요/);
  assert.equal(count(calls, 'debugger'), 0);
});

test('run: 보안 차단 → 수정 → qa와 security 다시, 한도에서 멈춤', async () => {
  let s = 0;
  const a = await runScript('./run.mjs', runArgs({ track: 'full', security: true }), (c) => (c.role === 'security' ? (++s === 1 ? { verdict: 'FAIL', blocking: ['토큰이 로그에 찍힘'] } : { verdict: 'PASS', blocking: [] }) : happy(c)));
  assert.equal(a.result.loops.security, 1);
  assert.equal(a.result.reached, 'verify');
  assert.equal(count(a.calls, 'qa'), 2);
  const b = await runScript('./run.mjs', runArgs({ track: 'full', security: true, limits: { security: 0 } }), (c) => (c.role === 'security' ? { verdict: 'FAIL', blocking: ['x'] } : happy(c)));
  assert.match(b.result.stopped, /보안 차단 되돌림 한도\(0회\)/);
});

test('run: phases로 일부만 돌리고, 리뷰어가 없으면 리뷰를 건너뛴다(quick)', async () => {
  const a = await runScript('./run.mjs', runArgs({ phases: ['build'] }), happy);
  assert.equal(a.result.reached, 'build');
  assert.equal(count(a.calls, 'qa'), 0);
  const b = await runScript('./run.mjs', runArgs({ track: 'quick', tasks: [{ id: 'T1', wave: 1, tier: '가벼움' }], reviewers: [] }), happy);
  assert.deepEqual(b.calls.map((c) => c.label), ['engineer T1', 'qa']);
  assert.equal(b.result.review, null);
  const c = await runScript('./run.mjs', runArgs({ phases: ['review', 'verify'], loops: { review: 2 }, limits: { review: 3 } }), happy);
  assert.equal(count(c.calls, 'engineer'), 0);
  assert.equal(c.result.loops.review, 2);
});

test('run: 사용자가 고정한 모델은 올리지 않는다', async () => {
  let qa = 0;
  const { calls } = await runScript('./run.mjs', runArgs({ models: { qa: 'haiku', engineer: 'sonnet' } }), (c) => (c.role === 'qa' ? (++qa === 1 ? QA_FAIL : QA_PASS) : happy(c)));
  assert.deepEqual(calls.filter((c) => c.role === 'qa').map((c) => c.model), ['haiku', 'haiku']);
  assert.deepEqual(calls.filter((c) => c.role === 'engineer').map((c) => c.model), ['sonnet', 'sonnet', 'sonnet']);
});

const F = (change, size, o = {}) => ({ change, basis: '요청 2번째 문장, src/a.ts:3', size, confidence: '높음', ...o });
const challengeReply = (found) => (c) => (c.role === 'architect' ? PLAN : c.role === 'plan-checker' ? PASS : { findings: found[c.label] ?? [] });

test('plan 점검: 줄이는 지적만 반영하고 늘리는 지적은 제안으로만, 한 번만 돈다', async () => {
  const { result, calls } = await runScript('./plan.mjs', planArgs({ challenge: true }), challengeReply({
    '점검: 빠진 것': [F('저장 실패 때 알림 추가', '늘어남'), F('C2 확인 방법을 테스트로', '같음')],
    '점검: 덜어낼 것': [F('T2와 T3를 합친다', '줄어듦'), F('설정 옵션 제거', '줄어듦'), F('근거 없음', '줄어듦', { basis: ' ' }), F('추측', '줄어듦', { confidence: '낮음' })],
  }));
  assert.deepEqual(result.challenge.applied.map((f) => f.change), ['T2와 T3를 합친다', '설정 옵션 제거', 'C2 확인 방법을 테스트로']);
  assert.deepEqual(result.challenge.suggestions.map((f) => f.change), ['저장 실패 때 알림 추가']);
  assert.deepEqual(calls.map((c) => c.role), ['architect', 'plan-checker', 'challenger', 'challenger', 'architect', 'plan-checker']);
  assert.equal(result.verdict, 'PASS');
  const apply = calls[4];
  assert.match(apply.prompt, /1\. \[덜어낼 것\] T2와 T3를 합친다/);
  assert.doesNotMatch(apply.prompt, /저장 실패 때 알림/, '늘어나는 지적은 설계에 넘기지 않는다');
  assert.deepEqual(calls.filter((c) => c.role === 'challenger').map((c) => c.model), ['opus', 'opus']);
});

test('plan 점검: 지적이 없으면 계획을 건드리지 않고, 반영은 3개까지', async () => {
  const none = await runScript('./plan.mjs', planArgs({ challenge: true }), challengeReply({}));
  assert.deepEqual(none.calls.map((c) => c.role), ['architect', 'plan-checker', 'challenger', 'challenger']);
  assert.deepEqual(none.result.challenge, { applied: [], suggestions: [] });
  const many = await runScript('./plan.mjs', planArgs({ challenge: true }), challengeReply({
    '점검: 빠진 것': [F('a', '같음'), F('b', '같음'), F('c', '같음'), F('넘침', '같음')],
    '점검: 덜어낼 것': [F('d', '줄어듦'), F('e', '줄어듦'), F('f', '줄어듦')],
  }));
  assert.deepEqual(many.result.challenge.applied.map((f) => f.change), ['d', 'e', 'f']);
});

test('plan 점검: quick, 꺼짐, 계획 검사 실패에서는 돌지 않는다', async () => {
  const roles = async (args, reply) => (await runScript('./plan.mjs', planArgs(args), reply)).calls.map((c) => c.role);
  assert.equal((await roles({ track: 'quick', challenge: true }, challengeReply({}))).includes('challenger'), false);
  assert.equal((await roles({}, challengeReply({}))).includes('challenger'), false);
  assert.equal((await roles({ maxLoops: 0, challenge: true }, (c) => (c.role === 'architect' ? PLAN : FAIL))).includes('challenger'), false);
});

test('plan 점검: 반영 뒤 검사가 실패하면 기존 되돌림 한도 안에서 고친다', async () => {
  let checks = 0;
  const { result, calls } = await runScript('./plan.mjs', planArgs({ challenge: true }), (c) => {
    if (c.role === 'architect') return PLAN;
    if (c.role === 'challenger') return { findings: c.label.includes('덜어낼') ? [F('옵션 제거', '줄어듦')] : [] };
    return ++checks === 2 ? FAIL : PASS;
  });
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.loops, 1);
  assert.equal(count(calls, 'challenger'), 2, '점검은 다시 돌지 않는다');
});

test('run: 같은 웨이브에 낀 문서(librarian 표시) 태스크는 engineer가 맨 뒤에 혼자 돌리고, orbit: 접두어가 붙은 이름도 받는다', async () => {
  const order = [];
  const types = [];
  await runScript('./run.mjs', runArgs({ phases: ['build', 'review'], tasks: [{ id: 'T1', wave: 1, role: 'orbit:engineer', tier: '보통' }, { id: 'T4', wave: 1, role: 'librarian', tier: '가벼움' }], reviewers: ['orbit:reviewer-correctness'] }), async (c) => {
    order.push('start ' + c.label);
    types.push(c.role);
    await new Promise((r) => setTimeout(r, 5));
    order.push('end ' + c.label);
    return OK;
  });
  assert.ok(order.indexOf('start engineer T4') > order.indexOf('end engineer T1'), order.join(' / '));
  assert.ok(types.includes('reviewer-correctness') && !types.some((t) => t.startsWith('orbit:')), types.join(' '));
});
