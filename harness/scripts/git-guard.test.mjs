// git 쪽 강제: 판정 함수(refFailure)와, 훅을 실제 저장소에 설치해 git 명령이 막히는지 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refFailure } from '../hooks/gate.mjs';
import { install, uninstall, status, MARK } from './git-guard.mjs';

const GATE = fileURLToPath(new URL('../hooks/gate.mjs', import.meta.url));
const ZERO = '0'.repeat(40);
const env = (extra = {}) => {
  const e = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', ...extra };
  if (!('CLAUDECODE' in extra)) delete e.CLAUDECODE;
  delete e.CLAUDE_PROJECT_DIR;
  return e;
};
const git = (root, args, extra) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env(extra) }).trim();
const tryGit = (root, args, extra) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: env(extra) });

// main(base) → orbit/r1(work 커밋). VERIFY는 orbit/r1 끝을 검증했다고 적는다.
function project({ track = 'quick', verify = 'PASS' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'orbit-guard-'));
  git(root, ['init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'a.txt'), '1\n');
  git(root, ['add', 'a.txt']);
  git(root, ['commit', '-q', '-m', 'base']);
  git(root, ['switch', '-q', '-c', 'orbit/r1']);
  writeFileSync(join(root, 'a.txt'), '2\n');
  git(root, ['commit', '-q', '-am', 'work']);
  const tip = git(root, ['rev-parse', 'HEAD']);
  const run = join(root, '.orbit/runs/r1');
  mkdirSync(run, { recursive: true });
  writeFileSync(join(root, '.orbit/current'), 'r1\n');
  writeFileSync(join(run, 'STATE.json'), JSON.stringify({ track }));
  writeFileSync(join(run, 'VERIFY.md'), `COMMIT: ${tip}\n\`\`\`\n$ npm test\n3 passed\n\`\`\`\nVERDICT: ${verify}\n`);
  git(root, ['switch', '-q', 'main']);
  return { root, tip, base: git(root, ['rev-parse', 'main']) };
}

test('refFailure: 검토한 커밋의 머지·fast-forward만 통과', () => {
  const { root, tip, base } = project();
  assert.equal(refFailure(root, base, tip), null); // fast-forward
  git(root, ['merge', '-q', '--no-ff', 'orbit/r1', '-m', 'm']);
  const merge = git(root, ['rev-parse', 'HEAD']);
  assert.equal(refFailure(root, base, merge), null); // --no-ff 머지(둘째 부모가 검토한 커밋)
  git(root, ['commit', '-q', '--allow-empty', '-m', 'empty']);
  const empty = git(root, ['rev-parse', 'HEAD']);
  assert.equal(refFailure(root, merge, empty), null); // 아무것도 바꾸지 않는 커밋은 검토한 내용 그대로다
  writeFileSync(join(root, 'a.txt'), '3\n');
  git(root, ['commit', '-q', '-am', 'x']);
  assert.match(refFailure(root, empty, git(root, ['rev-parse', 'HEAD'])), /검토한 커밋과 다름.*a\.txt/); // main 위에서 코드를 바꾼 직접 커밋
  assert.match(refFailure(root, merge, base), /되감거나/);
  assert.match(refFailure(root, merge, ZERO), /지울 수 없음/);
});

test('refFailure: 검증 실패, 다른 커밋, run 없음은 막고 오르빗 프로젝트가 아니면 관여하지 않는다', () => {
  const failed = project({ verify: 'FAIL' });
  assert.match(refFailure(failed.root, failed.base, failed.tip), /체크포인트 미통과/);
  const other = project();
  git(other.root, ['switch', '-q', '-c', 'feat']);
  writeFileSync(join(other.root, 'b.txt'), 'x\n');
  git(other.root, ['add', 'b.txt']);
  git(other.root, ['commit', '-q', '-m', 'unreviewed']);
  assert.match(refFailure(other.root, other.base, git(other.root, ['rev-parse', 'HEAD'])), /검토한 커밋과 다름/);
  writeFileSync(join(other.root, '.orbit/current'), 'none\n');
  assert.match(refFailure(other.root, other.base, other.tip), /활성 run 없음/);
  const plain = mkdtempSync(join(tmpdir(), 'orbit-guard-'));
  git(plain, ['init', '-q', '-b', 'main']);
  assert.equal(refFailure(plain, ZERO, 'a'.repeat(40)), null);
});

test('훅: 설치·상태·제거, 남의 훅은 건드리지 않는다', () => {
  const { root } = project();
  assert.equal(status(root).state, 'none');
  const file = install(root, GATE);
  assert.ok(readFileSync(file, 'utf8').includes(MARK));
  assert.equal(status(root).state, 'installed');
  assert.equal(uninstall(root), file);
  assert.equal(existsSync(file), false);
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
  assert.equal(status(root).state, 'foreign');
  assert.throws(() => install(root, GATE), /덮어쓰지 않는다/);
  assert.throws(() => uninstall(root), /지우지 않는다/);
});

test('훅(실제 git): Claude가 실행한 명령은 검토한 커밋만 main에 넣고, 사람의 명령은 그대로 된다', () => {
  const { root, tip } = project();
  install(root, GATE);
  const agent = { CLAUDECODE: '1' };
  // main 위 직접 커밋
  writeFileSync(join(root, 'a.txt'), '9\n');
  const direct = tryGit(root, ['commit', '-am', 'x'], agent);
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /\[orbit gate\] refs\/heads\/main를 바꿀 수 없음/);
  git(root, ['checkout', '-q', '--', 'a.txt']);
  git(root, ['reset', '-q']);
  // 명령 모양과 무관: update-ref, 다른 브랜치를 main으로 올리기
  git(root, ['switch', '-q', '-c', 'feat']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'unreviewed'], agent); // main이 아닌 브랜치는 자유
  const feat = git(root, ['rev-parse', 'HEAD']);
  assert.notEqual(tryGit(root, ['update-ref', 'refs/heads/main', feat], agent).status, 0);
  assert.notEqual(tryGit(root, ['branch', '-f', 'main', feat], agent).status, 0);
  assert.notEqual(tryGit(root, ['push', '.', 'feat:main'], agent).status, 0);
  git(root, ['switch', '-q', 'main']);
  assert.notEqual(tryGit(root, ['merge', '--no-ff', 'feat', '-m', 'm'], agent).status, 0);
  git(root, ['merge', '--abort']); // 거부된 머지는 중간 상태로 남는다. 되돌린 뒤 다시 한다
  assert.equal(git(root, ['rev-parse', 'main']), git(root, ['rev-parse', 'orbit/r1~1']), 'main은 그대로다');
  // 검토한 커밋의 머지는 된다
  const ok = tryGit(root, ['merge', '--no-ff', 'orbit/r1', '-m', 'm'], agent);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(git(root, ['rev-parse', 'main^2']), tip);
  // 사람(CLAUDECODE 없음)은 막지 않는다
  writeFileSync(join(root, 'a.txt'), 'human\n');
  assert.equal(tryGit(root, ['commit', '-am', 'human']).status, 0);
});

test('훅(실제 git): 오르빗 프로젝트가 아니거나 gate.mjs가 없으면 아무것도 막지 않는다', () => {
  const plain = mkdtempSync(join(tmpdir(), 'orbit-guard-'));
  git(plain, ['init', '-q', '-b', 'main']);
  install(plain, GATE);
  assert.equal(tryGit(plain, ['commit', '--allow-empty', '-m', 'x'], { CLAUDECODE: '1' }).status, 0);
  const { root } = project();
  const file = install(root, GATE);
  writeFileSync(file, readFileSync(file, 'utf8').replace(GATE, GATE + '.gone'));
  assert.equal(status(root).state, 'stale');
  writeFileSync(join(root, 'a.txt'), 'z\n');
  assert.equal(tryGit(root, ['commit', '-am', 'x'], { CLAUDECODE: '1' }).status, 0);
});
