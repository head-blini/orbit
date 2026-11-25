// 프론트만 띄운 화면(npm run dev, http://localhost:1420)에 넣는 가짜 Tauri 백엔드.
// 쓰는 곳: 하네스의 browse.mjs 단계 파일 "init". 다른 화면 상태가 필요하면 이 파일을 RUN_DIR로 복사해 DATA만 바꾼다.
// 이 목이 덮지 못하는 것: 터미널(PTY), 실제 세션 로그·훅, 네이티브 창. 그런 기준은 실제 앱에서 본다.
(() => {
  const NOW = Date.now();
  const agent = (o) => ({ tool_use_id: null, agent_id: null, kind: "orbit:engineer", description: "작업", state: "running", started_ms: NOW - 5 * 60000, duration_ms: null, tokens: null, col: 0, tool: null, ...o });
  const session = (o) => ({ id: "s-1111-2222", cwd: "/work/demo", started_ms: NOW - 3600000, last_ms: NOW - 60000, source: "hook", ver: 1, state: "working", agents: [], stalled: false, run: null, tab: null, tool: null, wait: null, ctx_tokens: 152000, ...o });
  const DATA = {
    sessions: [
      session({ run: "20260101-demo", agents: [
        agent({ tool_use_id: "a", kind: "orbit:qa", description: "화면 점검" }),
        agent({ tool_use_id: "b", description: "T3 구현", state: "waiting", tool: "Bash" }),
        agent({ tool_use_id: "c", state: "done", tokens: 120000, duration_ms: 95000 }),
      ] }),
      session({ id: "s-3333-4444", cwd: "/work/other", state: "waiting", wait: { kind: "permission", tool: "Bash" }, ctx_tokens: null }),
    ],
    raid: { kind: "run", track: "standard", stage: "build", loops: 2, loops_by: { plan: 1, review: 1, debug: 0, security: 0 }, tasks: { done: 2, total: 3 }, gates: { plan: "pass", review: "pending", verify: "pending", security: "missing" } },
    status: { listen_addr: "127.0.0.1:1", server_error: null, installed: true, settings_error: null, projects_error: null, node_missing: false, hooks_disabled: false },
    roadmap: { kind: "found", skipped: false, lines: [{ mark: "heading", text: "1단계" }, { mark: "done", text: "끝난 일" }, { mark: "todo", text: "할 일" }] },
  };
  let cb = 1;
  window.__ORBIT_MOCK__ = { data: DATA, calls: [], callbacks: {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(f) { const i = cb++; window.__ORBIT_MOCK__.callbacks[i] = f; return i; },
    unregisterCallback() {},
    convertFileSrc: (p) => p,
    invoke(cmd, args) {
      window.__ORBIT_MOCK__.calls.push(cmd);
      switch (cmd) {
        case "get_sessions": return Promise.resolve(DATA.sessions);
        case "get_raid": return Promise.resolve(args && args.run ? DATA.raid : (DATA.raid ?? { kind: "none" }));
        case "get_status": return Promise.resolve(DATA.status);
        case "get_roadmap": return Promise.resolve(DATA.roadmap);
        case "list_screens": return Promise.resolve([]);
        case "plugin:event|listen": return Promise.resolve(1);
        default: return Promise.resolve(null);
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();
