import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocalUrl, invalid, findChrome, keySpec, run } from './browse.mjs';

test('isLocalUrl: 로컬 주소만 통과한다(호스트 이름을 끝까지 본다)', () => {
  for (const u of ['http://localhost:1420/', 'http://127.0.0.1:3000/a?b=1', 'https://localhost/', 'http://[::1]:8080/']) assert.equal(isLocalUrl(u), true, u);
  for (const u of ['http://localhost.attacker.example/', 'http://127.0.0.1.example.com/', 'http://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'http://user:pw@localhost/', 'localhost:1420', '', 'http://0.0.0.0/'])
    assert.equal(isLocalUrl(u), false, u);
});

test('invalid: 단계 파일 모양 검사', () => {
  assert.equal(invalid({ url: 'http://localhost:1/', steps: [{ click: '#a' }, { wait: 100 }, { size: [800, 600] }, { style: ['#a', ['color']] }, { shot: 'a.png' }, { fill: ['#i', ''] }] }), null);
  assert.match(invalid({}), /steps/);
  assert.match(invalid({ url: 'http://example.com/', steps: [] }), /로컬/);
  assert.match(invalid({ steps: [{ goto: 'http://example.com/' }] }), /1번 단계\(goto\).*로컬/);
  assert.match(invalid({ steps: [{ click: '#a', text: '#b' }] }), /동작은/);
  assert.match(invalid({ steps: [{ rm: 'x' }] }), /동작은/);
  assert.match(invalid({ steps: [{ shot: 'a.txt' }] }), /shot/);
  assert.match(invalid({ steps: [{ size: [10, 600] }] }), /size/);
  assert.match(invalid({ steps: [{ wait: 99999 }] }), /wait/);
});

test('findChrome: CHROME_PATH가 먼저, 없으면 알려진 위치와 playwright 캐시', () => {
  assert.equal(findChrome({ CHROME_PATH: '/x/chrome' }, (p) => p === '/x/chrome'), '/x/chrome');
  assert.equal(findChrome({ CHROME_PATH: '/x/none' }, () => false), null);
  const pw = '/h/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-mac/headless_shell';
  assert.equal(findChrome({ HOME: '/h' }, (p) => p === pw, (d) => (d.includes('Library') ? ['chromium_headless_shell-1234', 'chromium_headless_shell-1243', 'ffmpeg-1011'] : [])), pw);
  assert.equal(findChrome({ HOME: '/h' }, () => false, () => []), null);
});

test('keySpec: 이름 있는 키, 글자 키, 조합 키', () => {
  assert.deepEqual(keySpec('Tab'), { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 });
  assert.equal(keySpec('Enter').text, '\r');
  assert.deepEqual(keySpec('Meta+j'), { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: 4 });
  assert.equal(keySpec('Shift+a').text, 'a');
  assert.equal(keySpec('Hyper+j'), null);
  assert.equal(keySpec('F13'), null);
});

const PAGE = `<!doctype html><meta charset="utf-8"><title>t</title>
<style>#b{font-size:20px;color:rgb(1,2,3)}</style>
<button id="b" onclick="document.querySelector('#o').textContent='눌림 '+(++n)">누르기</button>
<input id="i"><p id="o">대기</p><ul><li>a</li><li>b</li></ul>
<script>let n=0;document.addEventListener('keydown',e=>{if(e.key==='j'&&e.metaKey)document.querySelector('#o').textContent='단축키'});
fetch('http://example.com/x').then(()=>window.ext='열림',()=>window.ext='막힘');</script>`;

test('run: 실제 브라우저로 클릭·입력·키·스타일·스크린샷, 바깥 요청은 막힘', { skip: !findChrome() || typeof WebSocket === 'undefined' ? 'Chrome 또는 Node 22 없음' : false }, async () => {
  const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const dir = mkdtempSync(join(tmpdir(), 'browse-test-'));
  writeFileSync(join(dir, 'init.js'), 'window.__mock = "넣음";');
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const r = await run({ url, width: 900, height: 600, init: 'init.js', steps: [
      { text: '#o' }, { click: '#b' }, { text: '#o' }, { fill: ['#i', '안녕'] }, { eval: 'document.querySelector("#i").value' },
      { key: 'Meta+j' }, { text: '#o' }, { count: 'li' }, { style: ['#b', ['font-size', 'color']] }, { eval: 'window.__mock' },
      { wait: 600 }, { eval: 'window.ext' }, { eval: '[innerWidth, innerHeight]' }, { shot: 'a.png' }, { click: '#none' }, { wait: '#b' },
    ] }, { cwd: dir });
    const at = (n) => r.lines[n - 1];
    assert.equal(at(1), '1 ok text 대기');
    assert.equal(at(3), '3 ok text 눌림 1');
    assert.equal(at(5), '5 ok eval "안녕"');
    assert.equal(at(7), '7 ok text 단축키');
    assert.equal(at(8), '8 ok count 2');
    assert.equal(at(9), '9 ok style {"font-size":"20px","color":"rgb(1, 2, 3)"}');
    assert.equal(at(10), '10 ok eval "넣음"');
    assert.equal(at(12), '12 ok eval "막힘"');
    assert.equal(at(13), '13 ok eval [900,600]');
    assert.ok(existsSync(join(dir, 'a.png')) && statSync(join(dir, 'a.png')).size > 1000);
    assert.equal(at(15), '15 FAIL click 요소 없음: #none');
    assert.equal(at(16), '16 ok wait');
    assert.equal(r.failed, 1);
    assert.match(r.lines.at(-1), /^페이지 오류 \d+건/);
    await assert.rejects(run({ steps: [{ goto: 'http://example.com/' }] }), /로컬/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
