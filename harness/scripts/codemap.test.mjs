import test from 'node:test';
import assert from 'node:assert/strict';
import { build, firstLine, exportsOf, MAX_FILES } from './codemap.mjs';

test('firstLine: 머리 주석이나 문서 제목 한 줄, 길면 자르고 백틱·줄바꿈을 없앤다', () => {
  assert.equal(firstLine('#!/usr/bin/env node\n// Orbit 관문. 한 스크립트, 두 모드\nimport x from "y"\n', '.mjs'), 'Orbit 관문. 한 스크립트, 두 모드');
  assert.equal(firstLine('//! 세션 로그 감시\nuse std::fs;\n', '.rs'), '세션 로그 감시');
  assert.equal(firstLine('/* 화면 배치 */\n.a{}\n', '.css'), '화면 배치');
  assert.equal(firstLine('---\nname: x\n---\n\n# 제목 `코드`\n본문\n', '.md'), '제목 코드');
  assert.equal(firstLine('import a from "b";\n// 뒤에 온 주석\n', '.ts'), '');
  assert.equal(firstLine('// ' + '가'.repeat(300), '.ts').length, 110);
});

test('exportsOf: 언어별 내보내는 이름, 8개까지', () => {
  assert.deepEqual(exportsOf('export function a() {}\nexport const b = 1;\nconst c = 2;\nexport default class D {}\nexport type T = 1;', '.ts'), ['a', 'b', 'D', 'T']);
  assert.deepEqual(exportsOf('pub fn poll() {}\nfn private() {}\npub(crate) struct Tail;\n', '.rs'), ['poll', 'Tail']);
  assert.deepEqual(exportsOf('def a():\n  pass\nclass B:\n  def inner(self): pass\n', '.py'), ['a', 'B']);
  assert.equal(exportsOf(Array.from({ length: 20 }, (_, i) => `export const v${i} = 1;`).join('\n'), '.js').length, 8);
  assert.deepEqual(exportsOf('# 글', '.md'), []);
});

test('build: 폴더별로 묶고, 잠금 파일·빌드 산출물·.orbit은 빼고, 읽지 못한 파일은 건너뛴다', () => {
  const files = { 'src/a.ts': '// 화면\nexport const App = 1;\n', 'src-tauri/src/x.rs': '//! 감시\npub fn poll() {}\n', 'README.md': '# 오르빗\n', 'package-lock.json': '{}', 'dist/a.js': 'x', '.orbit/runs/r/PLAN.md': '# p', 'img.png': 'x', 'big.ts': null };
  const text = build(Object.keys(files), (f) => { if (f === 'gone.ts') throw new Error('x'); return files[f]; });
  assert.match(text, /^# 코드 지도\n\n파일 3개\./);
  assert.match(text, /## \(루트\)\/\n- README\.md \(2줄\) — 오르빗\n/);
  assert.match(text, /## src\/\n- a\.ts \(3줄\) — 화면 \[App\]\n/);
  assert.match(text, /## src-tauri\/src\/\n- x\.rs \(3줄\) — 감시 \[poll\]\n/);
  assert.doesNotMatch(text, /package-lock|dist\/|\.orbit|img\.png|big\.ts/);
});

test('build: 파일이 많으면 앞에서 자르고 그렇다고 적는다', () => {
  const names = Array.from({ length: MAX_FILES + 5 }, (_, i) => `src/f${String(i).padStart(4, '0')}.ts`);
  const text = build(names, () => 'export const x = 1;\n');
  assert.match(text, new RegExp(`파일 ${MAX_FILES}개 \\(전체 ${MAX_FILES + 5}개 중 앞 ${MAX_FILES}개만\\)`));
});
