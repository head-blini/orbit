#!/usr/bin/env node
// 브라우저 도구(MCP)가 없는 세션에서 qa가 로컬 화면을 직접 조작·확인하는 헤드리스 브라우저 구동기.
//   node <이 파일> <단계 파일.json>
// 단계 파일: { "url": "http://localhost:1420/", "width": 1400, "height": 800, "init": "mock.js", "steps": [ … ] }
//   init  (선택) 페이지가 뜨기 전에 넣을 스크립트 파일. 백엔드를 흉내 낼 때 쓴다(예: Tauri IPC 목)
//   steps 한 항목에 동작 하나:
//     {"goto": "<url>"}  {"size": [w, h]}  {"wait": 500}  {"wait": "<선택자>"}
//     {"click": "<선택자>"}  {"fill": ["<선택자>", "글"]}  {"type": "글"}  {"key": "Tab"}  {"key": "Meta+j"}
//     {"text": "<선택자>"}  {"count": "<선택자>"}  {"style": ["<선택자>", ["font-size", "color"]]}
//     {"eval": "<식>"}  {"shot": "<경로>.png"}
// 출력: 단계마다 `번호 ok|FAIL 동작 결과` 한 줄, 끝에 페이지 오류 수. 하나라도 FAIL이면 종료 코드 1.
// 여는 주소는 로컬(localhost·127.0.0.1·[::1])뿐이고, 브라우저의 이름 풀이도 로컬만 남겨 바깥 요청을 끊는다.
// 필요한 것: Node 22 이상(내장 WebSocket), 설치된 Chrome·Chromium·Edge(또는 CHROME_PATH).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const isLocalUrl = (u) => {
  try {
    const x = new URL(u);
    return (x.protocol === 'http:' || x.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname) && !x.username && !x.password;
  } catch {
    return false;
  }
};

const KINDS = ['goto', 'size', 'wait', 'click', 'fill', 'type', 'key', 'text', 'count', 'style', 'eval', 'shot'];
const str = (v) => typeof v === 'string' && v.length > 0;
// 단계 파일이 맞는 모양인지. 틀리면 이유(문자열), 맞으면 null.
export function invalid(spec) {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.steps)) return 'steps 배열이 없음';
  if (spec.url !== undefined && !isLocalUrl(spec.url)) return 'url은 로컬 주소만(http://localhost·127.0.0.1)';
  if (spec.init !== undefined && !str(spec.init)) return 'init은 파일 경로';
  for (const [i, s] of spec.steps.entries()) {
    const keys = s && typeof s === 'object' ? Object.keys(s) : [];
    if (keys.length !== 1 || !KINDS.includes(keys[0])) return `${i + 1}번 단계: 동작은 ${KINDS.join('·')} 중 하나`;
    const [k, v] = [keys[0], s[keys[0]]];
    const ok =
      k === 'goto' ? isLocalUrl(v)
      : k === 'size' ? Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 100 && n <= 5000)
      : k === 'wait' ? str(v) || (Number.isInteger(v) && v >= 0 && v <= 30000)
      : k === 'fill' ? Array.isArray(v) && v.length === 2 && str(v[0]) && typeof v[1] === 'string'
      : k === 'style' ? Array.isArray(v) && v.length === 2 && str(v[0]) && Array.isArray(v[1]) && v[1].length > 0 && v[1].every(str)
      : k === 'shot' ? str(v) && v.endsWith('.png')
      : str(v);
    if (!ok) return `${i + 1}번 단계(${k}): 값이 맞지 않음${k === 'goto' ? '(로컬 주소만)' : ''}`;
  }
  return null;
}

// 설치된 크롬 계열 실행 파일. 없으면 null.
export function findChrome(env = process.env, exists = existsSync, list = (d) => readdirSync(d)) {
  if (env.CHROME_PATH) return exists(env.CHROME_PATH) ? env.CHROME_PATH : null;
  const home = env.HOME || env.USERPROFILE || homedir();
  const out = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const cache of [join(home, 'Library/Caches/ms-playwright'), join(home, '.cache/ms-playwright')]) {
    let dirs = [];
    try {
      dirs = list(cache).filter((d) => d.startsWith('chromium')).sort().reverse();
    } catch {}
    for (const d of dirs) for (const sub of ['chrome-mac/headless_shell', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/headless_shell', 'chrome-linux/chrome']) out.push(join(cache, d, sub));
  }
  return out.find((p) => exists(p)) ?? null;
}

const KEYS = { Tab: 9, Enter: 13, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36, Space: 32 };
const MODS = { Alt: 1, Ctrl: 2, Control: 2, Meta: 4, Cmd: 4, Shift: 8 };
// "Meta+j" → CDP 키 이벤트 인자. 모르는 키면 null.
export function keySpec(s) {
  const parts = s.split('+');
  const name = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    if (!MODS[m]) return null;
    modifiers |= MODS[m];
  }
  if (KEYS[name]) return { key: name === 'Space' ? ' ' : name, code: name, windowsVirtualKeyCode: KEYS[name], modifiers, ...(name === 'Enter' ? { text: '\r' } : name === 'Space' ? { text: ' ' } : {}) };
  if (/^[a-zA-Z0-9]$/.test(name)) return { key: name, code: (/\d/.test(name) ? 'Digit' : 'Key') + name.toUpperCase(), windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0), modifiers, ...(modifiers & ~8 ? {} : { text: name }) };
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cap = (s, n = 2000) => (s.length > n ? s.slice(0, n) + `…(+${s.length - n}자)` : s);

async function launch(chrome) {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-browse-'));
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const close = () => {
    try { proc.kill('SIGKILL'); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  try {
    const port = await new Promise((ok, no) => {
      let buf = '';
      const t = setTimeout(() => no(new Error('브라우저가 15초 안에 뜨지 않음')), 15000);
      proc.stderr.on('data', (d) => {
        const m = (buf += d).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) (clearTimeout(t), ok(m[1]));
      });
      proc.on('exit', (c) => (clearTimeout(t), no(new Error('브라우저가 바로 끝남(코드 ' + c + ')'))));
    });
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = () => no(new Error('브라우저 연결 실패')))));
    let id = 0;
    const pend = new Map();
    const waiters = new Map();
    const errors = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && pend.has(d.id)) (pend.get(d.id)(d), pend.delete(d.id));
      else if (d.method === 'Runtime.exceptionThrown') errors.push(String(d.params?.exceptionDetails?.exception?.description ?? d.params?.exceptionDetails?.text ?? '오류').split('\n')[0]);
      else if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') errors.push(String(d.params.args?.map((a) => a.value ?? a.description ?? '').join(' ')).split('\n')[0]);
      else if (waiters.has(d.method)) (waiters.get(d.method)(), waiters.delete(d.method));
    };
    const send = (method, params = {}) => new Promise((ok, no) => {
      const i = ++id;
      const t = setTimeout(() => (pend.delete(i), no(new Error(method + ' 응답 없음'))), 20000);
      pend.set(i, (d) => (clearTimeout(t), d.error ? no(new Error(d.error.message)) : ok(d.result)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const once = (method, ms) => Promise.race([new Promise((ok) => waiters.set(method, ok)), sleep(ms)]);
    return { send, once, errors, close: () => (ws.close(), close()) };
  } catch (e) {
    close();
    throw e;
  }
}

export async function run(spec, { chrome = findChrome(), cwd = process.cwd() } = {}) {
  const bad = invalid(spec);
  if (bad) throw new Error(bad);
  if (typeof WebSocket === 'undefined') throw new Error('Node 22 이상이 필요함(내장 WebSocket 없음)');
  if (!chrome) throw new Error('Chrome·Chromium·Edge를 찾지 못함(CHROME_PATH로 지정)');
  const b = await launch(chrome);
  const lines = [];
  let failed = 0;
  try {
    const ev = async (expression) => {
      const r = await b.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0]);
      return r.result?.value;
    };
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const need = async (sel) => {
      if (!(await ev(`!!${q(sel)}`))) throw new Error('요소 없음: ' + sel);
    };
    const goto = async (url) => {
      const loaded = b.once('Page.loadEventFired', 15000);
      const r = await b.send('Page.navigate', { url });
      if (r.errorText) throw new Error(r.errorText);
      await loaded;
      await sleep(300);
    };
    await b.send('Page.enable');
    await b.send('Runtime.enable');
    await b.send('Emulation.setDeviceMetricsOverride', { width: spec.width ?? 1280, height: spec.height ?? 800, deviceScaleFactor: 1, mobile: false });
    if (spec.init) await b.send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(resolve(cwd, spec.init), 'utf8') });
    if (spec.url) await goto(spec.url);
    const act = {
      goto,
      size: ([width, height]) => b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }).then(() => undefined),
      wait: async (v) => {
        if (typeof v === 'number') return void (await sleep(v));
        for (let i = 0; i < 100; i++) {
          if (await ev(`!!${q(v)}`)) return;
          await sleep(100);
        }
        throw new Error('10초 안에 나타나지 않음: ' + v);
      },
      click: async (sel) => {
        await need(sel);
        const [x, y] = await ev(`(() => { const e = ${q(sel)}; e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        await sleep(150);
      },
      fill: async ([sel, text]) => {
        await need(sel);
        await ev(`(() => { const e = ${q(sel)}; e.focus(); if ('value' in e) { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
        await b.send('Input.insertText', { text });
      },
      type: (text) => b.send('Input.insertText', { text }).then(() => undefined),
      key: async (k) => {
        const spec = keySpec(k);
        if (!spec) throw new Error('모르는 키: ' + k);
        await b.send('Input.dispatchKeyEvent', { type: spec.text ? 'keyDown' : 'rawKeyDown', ...spec });
        await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...spec });
        await sleep(100);
      },
      text: async (sel) => (await need(sel), cap(String(await ev(`${q(sel)}.innerText ?? ${q(sel)}.textContent ?? ''`)).replace(/\s+/g, ' ').trim())),
      count: (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`).then(String),
      style: async ([sel, props]) => (await need(sel), JSON.stringify(await ev(`(() => { const c = getComputedStyle(${q(sel)}); return Object.fromEntries(${JSON.stringify(props)}.map((p) => [p, c.getPropertyValue(p)])); })()`))),
      eval: async (expr) => cap(JSON.stringify(await ev(expr)) ?? 'undefined'),
      shot: async (file) => {
        const r = await b.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(resolve(cwd, file), Buffer.from(r.data, 'base64'));
        return resolve(cwd, file);
      },
    };
    for (const [i, s] of spec.steps.entries()) {
      const [k, v] = Object.entries(s)[0];
      try {
        const out = await act[k](v);
        lines.push(`${i + 1} ok ${k}${out === undefined ? '' : ' ' + out}`);
      } catch (e) {
        failed++;
        lines.push(`${i + 1} FAIL ${k} ${e.message}`);
      }
    }
    lines.push(`페이지 오류 ${b.errors.length}건${b.errors.length ? ': ' + b.errors.slice(0, 5).map((e) => cap(e, 200)).join(' / ') : ''}`);
  } finally {
    b.close();
  }
  return { lines, failed, errors: b.errors.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: browse.mjs <단계 파일.json>');
    const r = await run(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(r.lines.join('\n'));
    process.exitCode = r.failed ? 1 : 0;
  } catch (e) {
    console.error('browse: ' + e.message);
    process.exitCode = 64;
  }
}
