import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarize, slugOf, safeRole, weighted, collect, report } from './run-cost.mjs';

const asst = (id, usage, branch) => ({ type: 'assistant', gitBranch: branch, message: { id, usage } });
const result = (text, is_error = true) => ({ type: 'user', message: { content: [{ type: 'tool_result', content: text, is_error }] } });

test('slugOf: 영숫자 밖의 글자는 모두 -', () => {
  assert.equal(slugOf('/Users/a b/my.proj'), '-Users-a-b-my-proj');
});

test('safeRole: 이상한 글자와 긴 이름을 자른다', () => {
  assert.equal(safeRole('orbit:qa'), 'orbit:qa');
  assert.equal(safeRole('x\u001b[31m<b>'), 'x??31m?b?');
  assert.equal(safeRole(undefined), '(모름)');
  assert.equal(safeRole('a'.repeat(99)).length, 40);
});

test('summarize: 같은 message.id는 마지막 usage 하나만 센다', () => {
  const s = summarize([
    asst('m1', { input_tokens: 10, output_tokens: 1 }, 'orbit/r1'),
    asst('m1', { input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 100 }, 'orbit/r1'),
    asst('m2', { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 50 }, 'orbit/r1'),
  ]);
  assert.deepEqual({ in: s.in, out: s.out, cr: s.cr, cw: s.cw, turns: s.turns }, { in: 15, out: 9, cr: 100, cw: 50, turns: 2 });
  assert.equal(s.ctxMax, 110);
});

test('summarize: 브랜치가 다른 줄은 세지 않는다(브랜치는 앞줄 값을 이어받는다)', () => {
  const lines = [
    asst('a', { input_tokens: 1, output_tokens: 1 }, 'main'),
    asst('b', { input_tokens: 2, output_tokens: 2 }, 'orbit/r1'),
    { type: 'assistant', message: { id: 'c', usage: { input_tokens: 4, output_tokens: 4 } } },
    result('x [orbit gate] 막힘'),
    asst('d', { input_tokens: 8, output_tokens: 8 }, 'orbit/r2'),
    result('y [orbit gate] 막힘'),
  ];
  const s = summarize(lines, 'orbit/r1');
  assert.equal(s.in, 6);
  assert.equal(s.blocked, 1);
  assert.equal(summarize(lines).blocked, 2);
});

test('summarize: 모르는 모양의 줄에 죽지 않는다', () => {
  const s = summarize([null, 3, 'x', {}, { type: 'assistant' }, { type: 'assistant', message: { id: 7, usage: {} } }, { type: 'user', message: { content: [null, { type: 'tool_result', content: [{ text: 5 }] }] } }, asst('ok', { input_tokens: 'NaN', output_tokens: 3 }, 'b')]);
  assert.equal(s.turns, 1);
  assert.equal(s.in, 0);
  assert.equal(s.out, 3);
});

test('summarize: 거부된 호출만 막힘으로 센다(그 문구가 든 파일을 읽은 결과는 세지 않는다)', () => {
  assert.equal(summarize([result('기록: [orbit gate] Lead는 …', false), result('PreToolUse:Bash hook error: [orbit gate] 막힘')]).blocked, 1);
});

test('summarize: 긴 도구 결과 속의 [orbit gate]는 막힘으로 세지 않는다', () => {
  assert.equal(summarize([result('[orbit gate] ' + 'x'.repeat(5000))]).blocked, 0);
});

test('collect·report: 메인 세션은 lead, 서브에이전트는 meta의 역할로 묶는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'run-cost-'));
  try {
    const line = (o) => JSON.stringify(o) + '\n';
    writeFileSync(join(dir, 's1.jsonl'), line(asst('m1', { input_tokens: 100, output_tokens: 10 }, 'orbit/r1')) + '깨진 줄\n' + line(asst('m2', { input_tokens: 1, output_tokens: 1 }, 'main')));
    mkdirSync(join(dir, 's1', 'subagents'), { recursive: true });
    writeFileSync(join(dir, 's1', 'subagents', 'agent-a.jsonl'), line(asst('q1', { input_tokens: 20, output_tokens: 2 }, 'orbit/r1')) + line(result('[orbit gate] 막힘')));
    writeFileSync(join(dir, 's1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ agentType: 'orbit:qa' }));
    writeFileSync(join(dir, 's1', 'subagents', 'agent-b.jsonl'), line(asst('z1', { input_tokens: 3, output_tokens: 3 }, 'orbit/r1')));
    mkdirSync(join(dir, 's1', 'subagents', 'workflows', 'w1'), { recursive: true });
    writeFileSync(join(dir, 's1', 'subagents', 'workflows', 'w1', 'agent-c.jsonl'), line(asst('e1', { input_tokens: 7, output_tokens: 1 }, 'orbit/r1')));
    writeFileSync(join(dir, 's1', 'subagents', 'workflows', 'w1', 'agent-c.meta.json'), JSON.stringify({ agentType: 'orbit:engineer' }));
    const roles = await collect(dir, 'orbit/r1');
    assert.deepEqual([...roles.keys()].sort(), ['(모름)', 'engineer', 'lead', 'qa']);
    assert.equal(roles.get('engineer').in, 7, '조율 스크립트가 띄운 서브에이전트도 센다');
    assert.equal(roles.get('lead').in, 100);
    assert.equal(roles.get('qa').blocked, 1);
    assert.equal(weighted(roles.get('qa')), 20 + 2 * 5);
    const text = report(roles, 'r1');
    assert.match(text, /^run: r1/);
    assert.match(text, /막힘: 체크포인트에 막힌 호출 1회/);
    assert.equal((await collect(dir, 'orbit/none')).size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
