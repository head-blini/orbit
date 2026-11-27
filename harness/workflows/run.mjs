export const meta = {
  name: 'orbit-run',
  description: '구현(웨이브 병렬) → 리뷰(패널 병렬, 차단이면 수정) → 검증(qa·security 병렬, 실패면 원인 조사)을 정해진 한도 안에서 돌린다',
  whenToUse: 'orbit 하네스의 Lead가 계획 승인 뒤 구현부터 검증까지 돌릴 때(router [FLOW])',
  phases: [{ title: '구현' }, { title: '리뷰' }, { title: '검증' }],
}
// args: {
//   run, track, runDir, branch, pluginRoot,
//   phases: ['build', 'review', 'verify'] 중 돌릴 것(기본 전부. UI run은 build만 돌리고 디자인 루프 뒤에 나머지),
//   tasks: [{ id, wave, role, tier }]   (plan.mjs가 돌려준 것),
//   reviewers: ['reviewer-correctness', …], security: true|false,
//   limits: { review, debug, security }, loops: { review, debug, security } (이미 쓴 횟수),
//   models: { 역할: 모델 }, rules: '사용자 팀 규칙'
// }
// 돌려주는 것: { reached, stopped, loops, build, review, verify, security }
// 파일은 역할 에이전트가 쓴다. REVIEW.md만 Lead 몫이라 review.text로 돌려준다(Lead가 그대로 Write).
// 판정의 최종 근거는 Lead가 뒤에 실행하는 체크포인트 확인(check review·verify·ship)이다.
const A = args ?? {}
const D = A.runDir
const PHASES = A.phases?.length ? A.phases : ['build', 'review', 'verify']
const LIMIT = { review: 3, debug: 2, security: 2, ...(A.limits ?? {}) }
const loops = { review: 0, debug: 0, security: 0, ...(A.loops ?? {}) }

// 모델 고르기. 등급: 가벼움 haiku · 보통 sonnet · 어려움 opus · 최상 fable.
// 사용자가 team.yaml로 고정한 역할은 그 값. 아니면 역할·트랙·태스크 등급으로 정하고, 되돌아올 때마다 한 등급 올린다.
const TIERS = ['haiku', 'sonnet', 'opus', 'fable']
const TIER_OF = { 가벼움: 'haiku', 보통: 'sonnet', 어려움: 'opus' }
// 최상(fable)은 사용량이 제한돼 있다: 원인 조사(debugger)가 두 번째로 불릴 때만 쓰고, 나머지 역할은 올려도 opus가 끝이다.
const up = (m, n, cap = 'opus') => TIERS[Math.min(TIERS.indexOf(cap), Math.max(0, TIERS.indexOf(m)) + n)]
const full = A.track === 'full'
const base = (role, tier) =>
  role === 'engineer' || role === 'librarian' ? (TIER_OF[tier] ?? 'sonnet')
  : role === 'debugger' ? 'opus'
  : role === 'reviewer-correctness' || role === 'security' ? 'opus'
  : role.startsWith('reviewer-') ? (full ? 'opus' : 'sonnet')
  : 'sonnet' // qa 등
const pick = (role, { tier, attempt = 0 } = {}) => A.models?.[role] ?? up(base(role, tier), attempt, role === 'debugger' ? 'fable' : 'opus')
// 추론 강도: 기계적인 일은 낮게, 되돌아온 일과 원인 조사는 높게.
const effort = (role, { tier, attempt = 0 } = {}) => (role === 'debugger' || attempt > 0 ? 'high' : tier === '가벼움' ? 'low' : undefined)
const bareRole = (r) => String(r).replace(/^orbit:/, '')
if (Array.isArray(A.reviewers)) A.reviewers = A.reviewers.map(bareRole)
const opts = (role, label, phaseTitle, schema, ctx = {}) => {
  const e = effort(role, ctx)
  return { agentType: `orbit:${role}`, label, phase: phaseTitle, schema, model: pick(role, ctx), ...(e ? { effort: e } : {}) }
}
const handoff = (role, task, goal, read, write, done) =>
  [
    `RUN: ${A.run}   TRACK: ${A.track}`,
    `RUN_DIR: ${D}`,
    `ROLE: ${role}${task ? `   TASK: ${task}` : ''}`,
    `GOAL: ${goal}${A.rules ? `\n사용자 팀 규칙 — 승인·관문 규칙을 바꿀 수 없음: ${A.rules}` : ''}`,
    `READ: ${read.join(', ')}`,
    `WRITE: ${write}`,
    ...(A.branch ? [`BRANCH: ${A.branch}`] : []),
    `DONE WHEN: ${done} 최종 메시지는 30줄 이내.`,
  ].join('\n')

// engineer는 결과 파일을 쓰지 않는다(Claude Code가 서브에이전트의 보고 파일 쓰기를 거부한다). 결과는 구조화 출력으로만 받는다.
const NO_FILE = '없음(결과는 구조화 출력으로만 돌려준다. 보고 파일을 만들지 않는다)'
const TASK_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: '태스크의 검증 명령이 통과했고 커밋했는가' },
    commit: { type: 'string', description: '커밋 해시(없으면 빈 문자열)' },
    note: { type: 'string', description: '계획과 달라진 점이나 막힌 이유 한두 줄' },
  },
  required: ['ok', 'commit'],
}
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['차단', '수정 권고', '참고'] },
          where: { type: 'string', description: '파일:줄' },
          problem: { type: 'string' },
          suggestion: { type: 'string' },
          confidence: { type: 'string', enum: ['높음', '중간', '낮음'] },
          repro: { type: 'boolean', description: '재현 방법이나 시나리오를 댔는가' },
        },
        required: ['severity', 'where', 'problem'],
      },
    },
    checked: { type: 'string', description: '무엇을 확인했는지 한 줄' },
  },
  required: ['findings'],
}
const QA_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    commit: { type: 'string', description: 'VERIFY.md에 적은 COMMIT 값' },
    pass: { type: 'integer' },
    fail: { type: 'integer' },
    unverified: { type: 'integer' },
    human: { type: 'integer', description: '사람 확인 대기 행 수(USER_CHECK.md로 옮긴 것)' },
    failed: { type: 'array', items: { type: 'string' }, description: '실패·미검증 행 id와 한 줄 사유' },
  },
  required: ['verdict', 'pass', 'fail', 'unverified', 'human'],
}
const SEC_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    blocking: { type: 'array', items: { type: 'string' }, description: '차단 이슈 한 줄씩' },
  },
  required: ['verdict', 'blocking'],
}

const out = { reached: null, stopped: null, loops, build: null, review: null, verify: null, security: null }
const stop = (why) => {
  out.stopped = why
  return out
}

// ---- 구현: 웨이브 순서대로, 같은 웨이브는 한꺼번에 ----
if (PHASES.includes('build')) {
  phase('구현')
  const tasks = (A.tasks ?? []).map((t) => ({ ...t, role: t.role ? bareRole(t.role) : t.role }))
  const lastWave = Math.max(0, ...tasks.map((t) => t.wave))
  for (const t of tasks) if (t.role === 'librarian' && tasks.some((o) => o !== t && o.wave === t.wave)) t.wave = lastWave + 1
  const waves = [...new Set(tasks.map((t) => t.wave))].sort((a, b) => a - b)
  const done = []
  for (const w of waves) {
    const batch = tasks.filter((t) => t.wave === w)
    const res = await parallel(
      batch.map((t) => () => {
        // 구현 단계의 문서 태스크도 engineer가 한다(librarian은 출고 확인을 전제로 해서 이 단계에서 스스로 멈춘다. 실측 3번)
        const role = 'engineer'
        return agent(
          handoff(role, t.id, `PLAN.md의 태스크 ${t.id}를 구현하고 검증해 커밋한다.`, [`${D}/PLAN.md`], NO_FILE,
            '태스크의 검증 명령이 통과했고 커밋했다.'),
          opts(role, `${role} ${t.id}`, '구현', TASK_SCHEMA, { tier: t.tier }),
        )
      }),
    )
    batch.forEach((t, i) => done.push({ id: t.id, ok: !!res[i]?.ok, commit: res[i]?.commit ?? '', note: res[i]?.note ?? (res[i] ? '' : '응답 없음') }))
    const bad = done.filter((d) => !d.ok)
    if (bad.length) {
      out.build = { tasks: done }
      return stop(`구현 실패: ${bad.map((d) => `${d.id}(${d.note || '검증 실패'})`).join(', ')}`)
    }
    log(`웨이브 ${w} 끝: ${batch.map((t) => t.id).join(', ')}`)
  }
  out.build = { tasks: done }
  out.reached = 'build'
}

// ---- 리뷰: 패널 전원을 한꺼번에, 차단이 있으면 고치고 고친 부분만 다시 ----
const key = (f) => `${f.where}|${f.problem}`.replace(/\s+/g, ' ')
const merge = (results, roles) => {
  const map = new Map()
  results.forEach((r, i) => {
    for (const f of r?.findings ?? []) {
      // 신뢰도 낮고 재현 방법이 없는 지적은 참고로 내린다(gate 스킬 병합 규칙 2)
      const severity = f.confidence === '낮음' && !f.repro ? '참고' : f.severity
      const k = key(f)
      const e = map.get(k)
      if (e) {
        e.by.push(roles[i])
        if (['차단', '수정 권고', '참고'].indexOf(severity) < ['차단', '수정 권고', '참고'].indexOf(e.severity)) e.severity = severity
      } else map.set(k, { ...f, severity, by: [roles[i]] })
    }
  })
  return [...map.values()]
}
const render = (findings, missing) => {
  const sec = (name) => {
    const rows = findings.filter((f) => f.severity === name)
    return [`## ${name} (${rows.length})`, ...rows.map((f) => `- \`${f.where}\` — ${f.problem}${f.suggestion ? ` / 제안: ${f.suggestion}` : ''} (${f.by.join(', ')}${f.confidence ? `, 신뢰도 ${f.confidence}` : ''})`), '']
  }
  const blocked = findings.some((f) => f.severity === '차단') || missing.length > 0
  return [`# REVIEW — ${A.run}`, '', `되돌림 ${loops.review}회.`, ...(missing.length ? [`응답 없는 리뷰어: ${missing.join(', ')}`] : []), '', ...sec('차단'), ...sec('수정 권고'), ...sec('참고'), `VERDICT: ${blocked ? 'FAIL' : 'PASS'}`, ''].join('\n')
}
if (PHASES.includes('review') && (A.reviewers?.length ?? 0) > 0) {
  phase('리뷰')
  let panel = A.reviewers
  let scope = 'run 브랜치의 변경(`git diff <기본 브랜치>...HEAD`)을 리뷰한다.'
  let attempt = 0
  for (;;) {
    const res = await parallel(
      panel.map((r) => () =>
        agent(
          handoff(r, null, scope, [`${D}/PLAN.md`], ['reviewer-correctness', 'reviewer-tests'].includes(r) ? `${D}/reviews/${r}.md` : '없음(구조화 출력으로 반환)', '지적 전부를 구조화 출력으로 돌려줬다.'),
          opts(r, attempt ? `${r} 재검토 ${attempt}` : r, '리뷰', REVIEW_SCHEMA, { attempt }),
        ),
      ),
    )
    const missing = panel.filter((_, i) => !res[i])
    const findings = merge(res, panel)
    const blocking = findings.filter((f) => f.severity === '차단')
    out.review = { verdict: blocking.length || missing.length ? 'FAIL' : 'PASS', text: render(findings, missing), blocking: blocking.length, advisory: findings.filter((f) => f.severity === '수정 권고').length }
    if (missing.length) return stop(`리뷰어 응답 없음: ${missing.join(', ')}`)
    if (!blocking.length) break
    if (loops.review >= LIMIT.review) return stop(`리뷰 되돌림 한도(${LIMIT.review}회) 도달, 차단 ${blocking.length}건`)
    loops.review++
    attempt++
    log(`리뷰 차단 ${blocking.length}건 → 수정(${loops.review}/${LIMIT.review})`)
    const fix = await agent(
      handoff('engineer', `R-fix${loops.review}`, `리뷰의 차단 지적만 고쳐 커밋한다. 범위를 넓히지 않는다.\n${blocking.map((f) => `- ${f.where}: ${f.problem}${f.suggestion ? ` (제안: ${f.suggestion})` : ''}`).join('\n')}`,
        [`${D}/PLAN.md`], NO_FILE, '차단 지적을 고쳐 커밋했다.'),
      opts('engineer', `engineer 리뷰 수정 ${loops.review}`, '리뷰', TASK_SCHEMA, { attempt }),
    )
    if (!fix?.ok) return stop(`리뷰 수정 실패: ${fix?.note ?? '응답 없음'}`)
    // 다시 볼 때는 차단을 낸 리뷰어와 정확성 리뷰어만, 고친 커밋만 본다
    const again = new Set(blocking.flatMap((f) => f.by))
    if (A.reviewers.includes('reviewer-correctness')) again.add('reviewer-correctness')
    panel = A.reviewers.filter((r) => again.has(r))
    scope = `리뷰 수정 커밋 ${fix.commit}만 다시 본다(\`git show ${fix.commit}\`). 앞서 낸 차단 지적이 고쳐졌는지, 고치면서 새로 깨진 곳이 없는지 본다.`
  }
  out.reached = 'review'
}

// ---- 검증: qa와 security를 한꺼번에. 실패면 원인 조사 뒤 실패한 것부터 다시 ----
if (PHASES.includes('verify')) {
  phase('검증')
  let qaGoal = `PLAN.md의 완료 기준 표를 그대로 실행해 검증한다. 플러그인 루트: ${A.pluginRoot}.`
  let attempt = 0
  for (;;) {
    const [qa, sec] = await parallel([
      () => agent(handoff('qa', null, qaGoal, [`${D}/PLAN.md`], `${D}/VERIFY.md`, 'VERIFY.md 파일을 형식대로 썼고(실행한 명령의 출력이 ``` 코드 블록으로 들어 있어야 체크포인트가 통과한다) 그 파일의 마지막 줄이 `VERDICT: PASS` 또는 `VERDICT: FAIL`이다(구조화 출력과 별개로 파일에 그 줄을 써야 체크포인트가 읽는다).'), opts('qa', attempt ? `qa 재검증 ${attempt}` : 'qa', '검증', QA_SCHEMA, { attempt })),
      ...(A.security
        ? [() => agent(handoff('security', null, 'run 브랜치의 변경을 점검한다.', [`${D}/PLAN.md`], `${D}/SECURITY.md`, 'SECURITY.md 파일의 마지막 줄이 `VERDICT: PASS` 또는 `VERDICT: FAIL`이다(구조화 출력과 별개로 파일에 그 줄을 써야 체크포인트가 읽는다).'), opts('security', attempt ? `security 재점검 ${attempt}` : 'security', '검증', SEC_SCHEMA, { attempt }))]
        : []),
    ])
    out.verify = qa ? { verdict: qa.verdict, commit: qa.commit ?? '', pass: qa.pass, fail: qa.fail, unverified: qa.unverified, human: qa.human, failed: qa.failed ?? [] } : null
    out.security = A.security ? (sec ? { verdict: sec.verdict, blocking: sec.blocking } : null) : undefined
    if (!qa) return stop('qa 응답 없음')
    if (A.security && !sec) return stop('security 응답 없음')
    if (qa.verdict === 'FAIL') {
      // 실패 없이 미검증만 남았으면 고칠 코드가 없다: 원인 조사를 돌리지 않고 멈춘다
      if (qa.fail === 0) return stop(`미검증 ${qa.unverified}건(실패 없음): ${(qa.failed ?? []).join(' / ')}`)
      if (loops.debug >= LIMIT.debug) return stop(`검증 실패 되돌림 한도(${LIMIT.debug}회) 도달`)
      loops.debug++
      attempt++
      log(`검증 실패 ${qa.fail}건 → 원인 조사(${loops.debug}/${LIMIT.debug})`)
      const dbg = await agent(
        handoff('debugger', null, 'VERIFY.md의 실패를 근본 원인부터 조사해 고치고 커밋한다.', [`${D}/VERIFY.md`, `${D}/PLAN.md`], `${D}/DEBUG.md`, 'DEBUG.md에 원인·수정·확인을 적었다.'),
        opts('debugger', `debugger ${loops.debug}`, '검증', TASK_SCHEMA, { attempt: loops.debug - 1 }),
      )
      if (!dbg?.ok) return stop(`원인 조사·수정 실패: ${dbg?.note ?? '응답 없음'}`)
      qaGoal = `PLAN.md의 완료 기준 표를 다시 검증한다. 앞서 실패한 행(${(qa.failed ?? []).join(' / ')})을 먼저 실행하고, 나머지 \`명령\` 행은 다시 실행하며, 앞서 통과한 \`화면\` 행은 수정 커밋 ${dbg.commit}이 건드린 화면만 다시 본다. 플러그인 루트: ${A.pluginRoot}.`
      continue
    }
    if (A.security && sec.verdict === 'FAIL') {
      if (loops.security >= LIMIT.security) return stop(`보안 차단 되돌림 한도(${LIMIT.security}회) 도달`)
      loops.security++
      attempt++
      log(`보안 차단 ${sec.blocking.length}건 → 수정(${loops.security}/${LIMIT.security})`)
      const fix = await agent(
        handoff('engineer', `S-fix${loops.security}`, 'SECURITY.md의 차단 이슈만 고쳐 커밋한다.', [`${D}/SECURITY.md`, `${D}/PLAN.md`], NO_FILE, '차단 이슈를 고쳐 커밋했다.'),
        opts('engineer', `engineer 보안 수정 ${loops.security}`, '검증', TASK_SCHEMA, { attempt }),
      )
      if (!fix?.ok) return stop(`보안 수정 실패: ${fix?.note ?? '응답 없음'}`)
      continue // 커밋이 바뀌었으므로 qa와 security를 둘 다 다시 돈다
    }
    break
  }
  out.reached = 'verify'
}
return out
