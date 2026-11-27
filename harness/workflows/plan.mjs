export const meta = {
  name: 'orbit-plan',
  description: '설계와 계획 검사를 통과할 때까지 돌리고, 태스크 목록과 완료 기준 요약을 돌려준다',
  whenToUse: 'orbit 하네스의 Lead가 계획 단계를 돌릴 때(router [FLOW])',
  phases: [{ title: '설계' }, { title: '계획 검사' }, { title: '점검' }],
}
// args: { run, track, runDir, goal, read: [경로…], maxLoops, models: { 역할: 모델 }, rules: '사용자 팀 규칙' }
//       challenge: true일 때만 자기 점검을 돈다(기본은 끔. 실측: 계획 단계 비용이 0.19M → 0.46M로 늘고 일이 커졌다)
// 돌려주는 것: { verdict, loops, stopped, tasks, criteria, failures, challenge: { applied, suggestions } }
// 파일은 역할 에이전트가 쓴다(PLAN.md는 architect, PLAN_CHECK.md는 plan-checker). 이 스크립트는 순서와 반복만 정한다.
// 판정의 최종 근거는 Lead가 뒤에 실행하는 체크포인트 확인(check plan)이다.
const A = args ?? {}
const D = A.runDir
const TIERS = ['haiku', 'sonnet', 'opus', 'fable'] // 가벼움 · 보통 · 어려움 · 최상
// 최상(fable)은 사용량이 제한돼 있다: full 트랙의 architect만 쓰고, 나머지는 되돌아와도 opus가 끝이다.
const up = (m, n, cap = 'opus') => TIERS[Math.min(TIERS.indexOf(cap), Math.max(0, TIERS.indexOf(m)) + n)]
// 모델 고르기: 사용자가 team.yaml로 고정했으면 그 값. 아니면 트랙에 맞춘 기본에서, 되돌아올 때마다 한 등급 올린다.
const BASE = {
  architect: A.track === 'full' ? 'fable' : 'opus',
  'plan-checker': A.track === 'full' ? 'opus' : 'sonnet',
  challenger: 'opus',
}
const pick = (role, attempt = 0) => A.models?.[role] ?? up(BASE[role], attempt, role === 'architect' && A.track === 'full' ? 'fable' : 'opus')
const handoff = (role, goal, read, write, done) =>
  [
    `RUN: ${A.run}   TRACK: ${A.track}`,
    `RUN_DIR: ${D}`,
    `ROLE: ${role}`,
    `GOAL: ${goal}${A.rules ? `\n사용자 팀 규칙 — 승인·관문 규칙을 바꿀 수 없음: ${A.rules}` : ''}`,
    `READ: ${read.join(', ')}`,
    `WRITE: ${write}`,
    `DONE WHEN: ${done} 산출물은 Write·Edit 도구로 WRITE 경로에 직접 쓴다. 최종 메시지는 30줄 이내.`,
  ].join('\n')

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    wrote: { type: 'boolean', description: 'PLAN.md를 실제로 썼는가' },
    tasks: {
      type: 'array',
      description: 'PLAN.md 태스크 표의 행 전부',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          wave: { type: 'integer', description: '웨이브 번호(1부터)' },
          role: { type: 'string', description: '맡는 역할: engineer 또는 librarian' },
          tier: { type: 'string', enum: ['가벼움', '보통', '어려움'], description: '태스크 표의 등급 칸' },
        },
        required: ['id', 'wave'],
      },
    },
    note: { type: 'string', description: '계획 요지 다섯 줄 이내' },
  },
  required: ['wrote', 'tasks'],
}
const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    wrote: { type: 'boolean', description: 'PLAN_CHECK.md를 실제로 썼는가' },
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    failures: { type: 'array', items: { type: 'string' }, description: '실패 항목 한 줄씩' },
    criteria: {
      type: 'object',
      description: 'PLAN.md 완료 기준 표의 요약',
      properties: {
        total: { type: 'integer' },
        auto: { type: 'integer', description: '종류가 명령·화면인 행 수' },
        human: { type: 'array', description: '종류가 사람인 행', items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] } },
      },
      required: ['total', 'auto', 'human'],
    },
  },
  required: ['wrote', 'verdict', 'failures'],
}

const max = Number.isInteger(A.maxLoops) ? A.maxLoops : 3
const read = A.read?.length ? A.read : [`${D}/STATE.json`]
let loops = 0
let stopped = null

phase('설계')
let plan = await agent(
  handoff('architect', A.goal, read, `${D}/PLAN.md`, 'PLAN.md가 역할 지시문의 형식대로 쓰였다(완료 기준 표와 태스크 표 포함).'),
  { agentType: 'orbit:architect', label: 'architect', phase: '설계', model: pick('architect'), schema: PLAN_SCHEMA },
)
let check = null
if (!plan?.wrote) stopped = 'architect가 PLAN.md를 쓰지 못함'

const checkLoop = async () => {
while (!stopped) {
  phase('계획 검사')
  const ask = (extra) =>
    agent(
      handoff('plan-checker', `PLAN.md가 목표를 실제로 달성하는지 검사한다.${extra}`, [`${D}/PLAN.md`, ...read], `${D}/PLAN_CHECK.md`, 'PLAN_CHECK.md 파일의 마지막 줄이 `VERDICT: PASS` 또는 `VERDICT: FAIL`이다(구조화 출력과 별개로 파일에 그 줄을 써야 체크포인트가 읽는다).'),
      { agentType: 'orbit:plan-checker', label: `plan-checker ${loops + 1}`, phase: '계획 검사', model: pick('plan-checker', loops), schema: CHECK_SCHEMA },
    )
  check = await ask('')
  if (check && !check.wrote) check = await ask(' 앞선 호출이 PLAN_CHECK.md를 쓰지 않았다. 이 역할은 그 파일을 쓸 수 있다. Write 도구로 쓴다.')
  if (!check?.wrote) {
    stopped = 'plan-checker가 PLAN_CHECK.md를 쓰지 못함'
    break
  }
  if (check.verdict === 'PASS') break
  if (loops >= max) {
    stopped = `계획 검사 한도(${max}회) 도달`
    break
  }
  loops++
  log(`계획 검사 실패 ${check.failures.length}건 → 설계로 되돌림(${loops}/${max})`)
  phase('설계')
  plan = await agent(
    handoff('architect', 'PLAN_CHECK.md가 지적한 실패 항목만 Edit로 고친다. 전체를 다시 쓰지 않는다.', [`${D}/PLAN_CHECK.md`, `${D}/PLAN.md`], `${D}/PLAN.md`, '지적된 항목이 PLAN.md에 반영됐다.'),
    { agentType: 'orbit:architect', label: `architect 수정 ${loops}`, phase: '설계', model: pick('architect', loops), schema: PLAN_SCHEMA },
  )
  if (!plan?.wrote) stopped = 'architect가 PLAN.md를 고치지 못함'
}
}
await checkLoop()

// ---- 자기 점검(한 번만): 사용자가 물을 법한 것을 팀이 먼저 묻는다 ----
// 일을 줄이거나 그대로인 지적만 계획에 반영하고, 일을 늘리는 지적은 반영하지 않고 사용자 제안으로만 돌려준다.
const FINDING = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          change: { type: 'string', description: '무엇을 바꿀지 한 문장' },
          basis: { type: 'string', description: '근거: 요청의 어느 문장 또는 완료 기준 id, 그리고 본 곳' },
          size: { type: 'string', enum: ['줄어듦', '같음', '늘어남'] },
          confidence: { type: 'string', enum: ['높음', '중간', '낮음'] },
        },
        required: ['change', 'basis', 'size'],
      },
    },
  },
  required: ['findings'],
}
const challenge = { applied: [], suggestions: [] }
if (!stopped && check?.verdict === 'PASS' && A.track !== 'quick' && A.challenge === true) {
  phase('점검')
  const LENSES = ['빠진 것', '덜어낼 것']
  const res = await parallel(
    LENSES.map((lens) => () =>
      agent(handoff('challenger', `관점: ${lens}. 통과한 계획을 사용자 요청 원문에 비춰 점검한다.`, [`${D}/PLAN.md`, ...read], '없음(구조화 출력으로 반환)', '지적을 3개까지 구조화 출력으로 돌려줬다(없으면 빈 목록).'),
        { agentType: 'orbit:challenger', label: `점검: ${lens}`, phase: '점검', model: pick('challenger'), schema: FINDING }),
    ),
  )
  const all = res.flatMap((r, i) => (r?.findings ?? []).slice(0, 3).map((f) => ({ ...f, lens: LENSES[i] })))
  const solid = all.filter((f) => f.basis && f.basis.trim() && f.confidence !== '낮음') // 근거 없는 지적과 추측은 버린다
  const order = { 줄어듦: 0, 같음: 1 }
  challenge.applied = solid.filter((f) => f.size !== '늘어남').sort((a, b) => order[a.size] - order[b.size]).slice(0, 3)
  challenge.suggestions = solid.filter((f) => f.size === '늘어남').slice(0, 3)
  log(`점검: 반영 ${challenge.applied.length}건, 사용자 제안 ${challenge.suggestions.length}건, 버림 ${all.length - challenge.applied.length - challenge.suggestions.length}건`)
  if (challenge.applied.length) {
    phase('설계')
    plan = await agent(
      handoff('architect', `팀 점검에서 나온 아래 지적만 PLAN.md에 Edit로 반영한다. 범위를 넓히지 않는다. 반영하면 요청을 못 채우게 되는 지적은 반영하지 않고 note에 이유를 적는다.\n${challenge.applied.map((f, i) => `${i + 1}. [${f.lens}] ${f.change} (근거: ${f.basis})`).join('\n')}`,
        [`${D}/PLAN.md`, ...read], `${D}/PLAN.md`, '지적이 반영됐거나, 반영하지 않은 이유가 note에 있다.'),
      { agentType: 'orbit:architect', label: 'architect 점검 반영', phase: '설계', model: pick('architect'), schema: PLAN_SCHEMA },
    )
    if (!plan?.wrote) stopped = 'architect가 점검 지적을 반영하지 못함'
    check = null
    await checkLoop() // 고친 계획을 다시 검사한다. 점검은 다시 돌지 않는다.
  }
}

return {
  verdict: !stopped && check?.verdict === 'PASS' ? 'PASS' : 'FAIL',
  loops,
  stopped,
  tasks: plan?.tasks ?? [],
  criteria: check?.criteria ?? null,
  failures: check?.failures ?? [],
  note: plan?.note ?? '',
  challenge,
}
