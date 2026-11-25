import test from 'node:test';
import assert from 'node:assert/strict';
import { bump, nextPatch } from './release.mjs';

test('nextPatch: 패치 자리만 올린다', () => {
  assert.equal(nextPatch('0.1.11'), '0.1.12');
  assert.equal(nextPatch('1.9.9'), '1.9.10');
  assert.throws(() => nextPatch('1.2'), /버전 모양/);
});

test('bump: package.json·tauri.conf.json은 최상위 version 한 줄만', () => {
  const pkg = '{\n  "name": "orbit",\n  "version": "0.1.11",\n  "dependencies": {\n    "x": "0.1.11"\n  }\n}\n';
  assert.equal(bump('package.json', pkg, '0.1.11', '0.1.12'), pkg.replace('"version": "0.1.11"', '"version": "0.1.12"'));
  assert.throws(() => bump('tauri.conf.json', '{\n  "version": "9.9.9"\n}\n', '0.1.11', '0.1.12'), /하나가 아님/);
});

test('bump: Cargo.lock은 orbit 줄만, 같은 번호의 다른 크레이트는 그대로', () => {
  const lock = '[[package]]\nname = "other"\nversion = "0.1.11"\n\n[[package]]\nname = "orbit"\nversion = "0.1.11"\ndependencies = []\n';
  const out = bump('Cargo.lock', lock, '0.1.11', '0.1.12');
  assert.match(out, /name = "other"\nversion = "0\.1\.11"/);
  assert.match(out, /name = "orbit"\nversion = "0\.1\.12"/);
  assert.throws(() => bump('Cargo.toml', 'name = "orbit_lib"\nversion = "0.1.11"\n', '0.1.11', '0.1.12'), /하나가 아님/);
});

test('bump: package-lock.json은 루트 두 군데, 버전이 다르면 멈춘다', () => {
  const lock = JSON.stringify({ name: 'orbit', version: '0.1.11', packages: { '': { name: 'orbit', version: '0.1.11' }, 'node_modules/x': { version: '0.1.11' } } }, null, 2) + '\n';
  const j = JSON.parse(bump('package-lock.json', lock, '0.1.11', '0.1.12'));
  assert.deepEqual([j.version, j.packages[''].version, j.packages['node_modules/x'].version], ['0.1.12', '0.1.12', '0.1.11']);
  assert.throws(() => bump('package-lock.json', lock, '0.1.10', '0.1.12'), /루트 버전이 다름/);
});
