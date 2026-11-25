#!/usr/bin/env node
// git 쪽 강제: 기본 브랜치(main/master)가 바뀌기 직전에 체크포인트에 묻는 reference-transaction 훅을 설치·제거한다.
//   node <이 파일> install | uninstall | status   [--project <폴더>]
// 사람이 Claude 밖(자기 터미널)에서 실행한다. 에이전트는 .git/과 이 명령의 install·uninstall을 쓸 수 없다(체크포인트가 막는다).
// 훅이 하는 일: Claude Code가 실행한 명령(CLAUDECODE 환경 변수가 있음)이 main/master를 바꾸려 하면
//   체크포인트(gate.mjs ref)에 묻고, 통과하지 못하면 그 참조 변경을 취소한다. 사람이 직접 친 git 명령은 막지 않는다.
// 한계: 환경 변수를 지운 채 git을 부르는 스크립트 파일을 에이전트가 만들어 돌리면 비껴간다. 격리(샌드박스)가 아니다.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARK = '# orbit-git-guard v1';
const HERE = dirname(fileURLToPath(import.meta.url));

// 훅 본문. gate는 설치하는 하네스의 gate.mjs 절대 경로.
export const hookText = (gate) => `#!/bin/sh
${MARK} — harness/scripts/git-guard.mjs가 설치했다. 지우려면: node <하네스>/scripts/git-guard.mjs uninstall
# 기본 브랜치(main/master)는 체크포인트를 통과한 커밋만 받는다. 사람이 직접 친 명령(CLAUDECODE 없음)은 막지 않는다.
[ "$1" = prepared ] || exit 0
[ -n "$CLAUDECODE" ] || exit 0
input=$(cat)
case "$input" in *refs/heads/main*|*refs/heads/master*) ;; *) exit 0 ;; esac
GATE='${gate.replace(/'/g, "'\\''")}'
[ -f "$GATE" ] || exit 0
command -v node >/dev/null 2>&1 || exit 0
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
printf '%s\\n' "$input" | CLAUDE_PROJECT_DIR="$(dirname "$common")" node "$GATE" ref
`;

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// 이 저장소에서 git이 실제로 읽는 훅 폴더(core.hooksPath가 있으면 그곳)
export function hooksDir(project) {
  const common = git(project, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  let custom = '';
  try {
    custom = git(project, ['config', '--get', 'core.hooksPath']);
  } catch {}
  return custom ? resolve(dirname(common), custom) : join(common, 'hooks');
}

export function status(project) {
  const file = join(hooksDir(project), 'reference-transaction');
  if (!existsSync(file)) return { state: 'none', file };
  const text = readFileSync(file, 'utf8');
  if (!text.includes(MARK)) return { state: 'foreign', file };
  const gate = /^GATE='(.*)'$/m.exec(text)?.[1] ?? '';
  return { state: existsSync(gate) ? 'installed' : 'stale', file, gate };
}

export function install(project, gate = join(HERE, '..', 'hooks', 'gate.mjs')) {
  const st = status(project);
  if (st.state === 'foreign') throw new Error(`이미 다른 reference-transaction 훅이 있음(덮어쓰지 않는다): ${st.file}`);
  if (!existsSync(gate)) throw new Error(`gate.mjs가 없음: ${gate}`);
  mkdirSync(dirname(st.file), { recursive: true });
  writeFileSync(st.file, hookText(resolve(gate)));
  chmodSync(st.file, 0o755);
  return st.file;
}

export function uninstall(project) {
  const st = status(project);
  if (st.state === 'none') return null;
  if (st.state === 'foreign') throw new Error(`오르빗이 설치한 훅이 아님(지우지 않는다): ${st.file}`);
  rmSync(st.file);
  return st.file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const i = rest.indexOf('--project');
  const project = resolve(i >= 0 ? rest[i + 1] ?? '.' : '.');
  try {
    if (cmd === 'install') {
      if (process.env.CLAUDECODE) throw new Error('이 명령은 사람이 Claude 밖(자기 터미널)에서 실행한다');
      console.log(`설치함: ${install(project)}\n이제 Claude Code가 실행한 명령은 체크포인트를 통과한 커밋만 main/master에 넣을 수 있다. 직접 친 git 명령은 그대로다.`);
    } else if (cmd === 'uninstall') {
      if (process.env.CLAUDECODE) throw new Error('이 명령은 사람이 Claude 밖(자기 터미널)에서 실행한다');
      const f = uninstall(project);
      console.log(f ? `지움: ${f}` : '설치돼 있지 않음');
    } else if (cmd === 'status') {
      const st = status(project);
      console.log({ none: '설치 안 됨', foreign: '다른 훅이 있음(오르빗 것이 아님)', installed: '설치됨', stale: '설치됐지만 가리키는 gate.mjs가 없음(다시 설치 필요)' }[st.state] + `: ${st.file}`);
      process.exitCode = st.state === 'installed' ? 0 : 1;
    } else {
      console.error('usage: git-guard.mjs install | uninstall | status [--project <폴더>]');
      process.exitCode = 64;
    }
  } catch (e) {
    console.error('git-guard: ' + e.message);
    process.exitCode = 1;
  }
}
