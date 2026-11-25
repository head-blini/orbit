#!/usr/bin/env node
// 앱 버전을 올리고(원하면) dmg까지 빌드한다. 버전 숫자 하나 때문에 작업(run)을 열지 않으려는 것.
//   node scripts/release.mjs            패치 자리 +1 (0.1.11 → 0.1.12)
//   node scripts/release.mjs 0.2.0      그 버전으로
//   node scripts/release.mjs --build    올린 뒤 `npm run tauri build`를 돌리고 dmg 경로·크기·sha256을 출력
// 고치는 곳: package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, src-tauri/Cargo.lock(orbit 줄만).
// 커밋은 하지 않는다.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER = /^\d+\.\d+\.\d+$/;
export const nextPatch = (v) => {
  if (!SEMVER.test(v)) throw new Error('버전 모양이 아님: ' + v);
  const [a, b, c] = v.split('.').map(Number);
  return `${a}.${b}.${c + 1}`;
};

// 파일 종류별로 버전 문자열 한 군데(lock은 두 군데)만 바꾼다. 못 찾으면 던진다(다른 패키지의 같은 번호를 건드리지 않게).
export function bump(kind, text, from, to) {
  const once = (re, rep) => {
    if ((text.match(new RegExp(re.source, re.flags + 'g')) ?? []).length !== 1) throw new Error(`${kind}: 바꿀 자리가 하나가 아님`);
    return text.replace(re, rep);
  };
  const f = from.replace(/\./g, '\\.');
  if (kind === 'package.json' || kind === 'tauri.conf.json') return once(new RegExp(`^(  "version": ")${f}(")`, 'm'), `$1${to}$2`);
  if (kind === 'package-lock.json') {
    const j = JSON.parse(text);
    if (j.version !== from || j.packages?.['']?.version !== from) throw new Error('package-lock.json: 루트 버전이 다름');
    j.version = to;
    j.packages[''].version = to;
    return JSON.stringify(j, null, 2) + '\n';
  }
  if (kind === 'Cargo.toml' || kind === 'Cargo.lock') return once(new RegExp(`(name = "orbit"\\r?\\nversion = ")${f}(")`), `$1${to}$2`);
  throw new Error('모르는 파일: ' + kind);
}

const FILES = [
  ['package.json', 'package.json'],
  ['package-lock.json', 'package-lock.json'],
  ['tauri.conf.json', 'src-tauri/tauri.conf.json'],
  ['Cargo.toml', 'src-tauri/Cargo.toml'],
  ['Cargo.lock', 'src-tauri/Cargo.lock'],
];

function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const build = argv.includes('--build');
  const rest = argv.filter((a) => a !== '--build');
  if (rest.length > 1 || (rest[0] && !SEMVER.test(rest[0]))) return console.error('usage: release.mjs [<x.y.z>] [--build]'), 64;
  const from = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const to = rest[0] ?? nextPatch(from);
  if (to === from) return console.error('이미 그 버전임: ' + from), 1;
  // 전부 계산한 뒤에 쓴다(하나라도 안 맞으면 아무것도 바꾸지 않는다)
  const out = FILES.map(([kind, rel]) => [rel, bump(kind, readFileSync(join(root, rel), 'utf8'), from, to)]);
  for (const [rel, text] of out) writeFileSync(join(root, rel), text);
  console.log(`버전 ${from} → ${to}`);
  for (const [rel] of out) console.log('  고침 ' + rel);
  if (!build) return 0;
  const r = spawnSync('npm', ['run', 'tauri', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) return console.error('빌드 실패(종료 코드 ' + r.status + ')'), 1;
  const dmg = join(root, 'src-tauri/target/release/bundle/dmg', `Orbit_${to}_aarch64.dmg`);
  if (!existsSync(dmg)) return console.log('빌드는 끝났지만 dmg를 찾지 못함(다른 플랫폼이면 src-tauri/target/release/bundle 아래를 본다)'), 0;
  console.log(`dmg  ${dmg}`);
  console.log(`크기 ${(statSync(dmg).size / 1e6).toFixed(1)}MB`);
  console.log(`sha256 ${createHash('sha256').update(readFileSync(dmg)).digest('hex')}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error('release: ' + e.message);
    process.exitCode = 1;
  }
}
