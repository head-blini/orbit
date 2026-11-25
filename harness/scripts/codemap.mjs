#!/usr/bin/env node
// 코드 지도: 저장소의 파일마다 "줄 수 · 하는 일 한 줄 · 내보내는 이름"을 모아 한 장으로 만든다.
//   node <이 파일> [--write]      (저장소 루트에서. --write면 .orbit/CODEMAP.md에 쓴다)
// 설계(architect)가 run마다 파일을 하나씩 열어 구조를 다시 파악하지 않게 하려는 것. 모델을 쓰지 않고 파일 머리 주석과 선언만 읽는다.
// 파일 내용은 신뢰할 수 없는 입력이다: 한 줄 요약은 글자 수를 자르고 줄바꿈·백틱을 없앤다.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.rs', '.py', '.go', '.java', '.kt', '.swift', '.rb', '.php', '.cs', '.c', '.h', '.cpp', '.css', '.scss', '.html', '.vue', '.svelte', '.sql', '.sh', '.md', '.json', '.toml', '.yaml', '.yml']);
const SKIP = /(^|\/)(node_modules|dist|build|target|vendor|\.git|\.orbit|coverage|__pycache__)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$|\.min\.(js|css)$|\.snap$/;
export const MAX_FILES = 400;
const MAX_BYTES = 400_000;

const clean = (s, n = 110) => {
  const t = s.replace(/[`\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

// 파일의 첫 설명 줄: 머리 주석(//, #, /*, //!, ///, <!--, --) 또는 .md의 첫 제목. 없으면 ''.
export function firstLine(text, ext) {
  for (const raw of text.split('\n').slice(0, 30)) {
    const l = raw.trim();
    if (!l || l.startsWith('#!')) continue;
    if (ext === '.md') {
      const m = /^#{1,3}\s+(.+)/.exec(l);
      if (m) return clean(m[1]);
      continue; // 머리말(frontmatter)과 본문은 건너뛰고 첫 제목을 찾는다
    }
    const m = /^(?:\/\/[\/!]?|#|\/\*+|\*|<!--|--)\s*(.*?)\s*(?:\*\/|-->)?$/.exec(l);
    if (!m) break; // 주석이 아닌 첫 줄(코드)이 나오면 머리 주석은 없는 것이다
    if (m[1].length >= 2) return clean(m[1]);
  }
  return '';
}

// 내보내는 이름 몇 개(언어별 흔한 선언 모양만)
export function exportsOf(text, ext) {
  const res = {
    '.rs': /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|const|type)\s+(\w+)/gm,
    '.py': /^(?:def|class)\s+(\w+)/gm,
    '.go': /^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/gm,
  };
  const re = res[ext] ?? (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext) ? /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|type|interface|enum)\s+(\w+)/gm : null);
  if (!re) return [];
  const out = [];
  for (const m of text.matchAll(re)) if (!out.includes(m[1])) out.push(m[1]);
  return out.slice(0, 8);
}

export function build(files, read) {
  const picked = files.filter((f) => SOURCE.has(extname(f)) && !SKIP.test(f)).sort();
  const rows = [];
  for (const f of picked.slice(0, MAX_FILES)) {
    let text;
    try {
      text = read(f);
    } catch {
      continue;
    }
    if (text === null) continue;
    const ext = extname(f);
    const names = exportsOf(text, ext);
    rows.push({ f, lines: text.split('\n').length, note: firstLine(text, ext), names });
  }
  const byDir = new Map();
  for (const r of rows) {
    const d = dirname(r.f);
    byDir.set(d, [...(byDir.get(d) ?? []), r]);
  }
  const out = ['# 코드 지도', '', `파일 ${rows.length}개${picked.length > MAX_FILES ? ` (전체 ${picked.length}개 중 앞 ${MAX_FILES}개만)` : ''}. 줄 수 · 머리 주석 한 줄 · 내보내는 이름. 자동 생성이라 고치지 않는다(스크립트: harness/scripts/codemap.mjs).`, ''];
  for (const [d, list] of [...byDir].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push(`## ${d === '.' ? '(루트)' : d}/`);
    for (const r of list) out.push(`- ${r.f.slice(d === '.' ? 0 : d.length + 1)} (${r.lines}줄)${r.note ? ` — ${r.note}` : ''}${r.names.length ? ` [${r.names.join(', ')}]` : ''}`);
    out.push('');
  }
  return out.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--write')) {
    console.error('usage: codemap.mjs [--write]');
    process.exitCode = 64;
  } else {
    const root = process.cwd();
    let files;
    try {
      files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
    } catch {
      console.error('codemap: git 저장소가 아니거나 파일 목록을 읽을 수 없음');
      process.exit(1);
    }
    const text = build(files, (f) => {
      const p = join(root, f);
      const st = statSync(p);
      return st.isFile() && st.size <= MAX_BYTES ? readFileSync(p, 'utf8') : null;
    });
    if (args.includes('--write')) {
      mkdirSync(join(root, '.orbit'), { recursive: true });
      writeFileSync(join(root, '.orbit/CODEMAP.md'), text);
      console.log(`.orbit/CODEMAP.md (${text.split('\n').length}줄)`);
    } else console.log(text);
  }
}
