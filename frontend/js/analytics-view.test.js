// Component doubles test races/UI only; actual HTTP/browser evidence is separate.
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createRenderer, nextTick, reactive } from 'vue'
import { AnalyticsView } from './analytics-view.js'

const element = (type, text = '') => ({ type, text, children: [], props: {}, parent: null })
function remove(node) { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); node.parent = null }
const renderer = createRenderer({
  createElement: element, createText: text => element('text', text), createComment: () => element('comment'),
  setText: (node, text) => { node.text = text }, setElementText: (node, text) => { node.text = text; node.children = [] },
  patchProp: (node, name, old, value) => { node.props[name] = value },
  insert: (node, parent, anchor) => { remove(node); parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node); node.parent = parent },
  remove, parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
})
const all = node => [node, ...node.children.flatMap(all)]
const content = node => node.text + node.children.map(content).join('')
const button = (root, label) => all(root).find(n => n.type === 'button' && content(n) === label)
const control = (root, label) => all(root).find(n => ['input', 'select'].includes(n.type) && n.props['aria-label'] === label)
const flush = async () => { await setImmediate(); await nextTick() }
const change = (root, label, value) => {
  const node = control(root, label)
  node.props[node.type === 'select' ? 'onChange' : 'onInput']({ target: { value } })
}
const knowledge = (id = 17) => ({ analysis_run_id: id, dimension: 'knowledge', source_until: '2026-10-14T00:00:00Z', generated_at: 'same',
  algorithm_version: 'knowledge-objective-v1', sample_size: 4, population_basis: 'objective', warnings: ['多标签去重'],
  metrics: { mastery: 0.75, progress: null, answered_count: 4, items: [{ knowledge_id: 1, title: '<script>教学标题</script>', answered_count: 4, correct_count: 3, wrong_count: 1, mastery: 0.75 }] }, series: [] })

async function mount(t, previous = null, courseWait = null) {
  const user = reactive({ id: 1, role: 'teacher' }), paths = [], memory = new Map()
  if (previous) memory.set('010b-snapshot:1:teacher', JSON.stringify(previous))
  const fixture = { data: knowledge(), wait: null, fail: false, userId: 1, courseWait }
  const oldFetch = globalThis.fetch, oldStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: key => memory.get(key), setItem: (key, val) => memory.set(key, val) }
  globalThis.fetch = async path => {
    paths.push(path)
    const ok = data => ({ ok: true, json: async () => ({ data, total: 2 }) })
    if (path.endsWith('/session')) return ok({ user: { id: fixture.userId, role: user.role }, csrf_token: 'current' })
    if (path.startsWith('/api/v1/courses?')) {
      if (fixture.courseWait) await fixture.courseWait
      return ok([{ id: 3, title: 'CPU' }, { id: 4, title: '其他课程' }])
    }
    const data = globalThis.structuredClone(fixture.data)
    if (fixture.wait) await fixture.wait
    if (fixture.fail) return { ok: false, status: 404, json: async () => ({ error: { message: '快照已不可用' } }) }
    return ok(data)
  }
  const root = element('root'), app = renderer.createApp(AnalyticsView, { user })
  app.mount(root)
  t.after(() => { app.unmount(); globalThis.fetch = oldFetch; globalThis.localStorage = oldStorage })
  await flush()
  return { root, fixture, user, paths, memory }
}

test('filters stay disabled until the course list is ready', async t => {
  let release
  const waiting = new Promise(resolve => { release = resolve })
  const { root } = await mount(t, null, waiting)
  assert.equal(control(root, '原快照编号（知识与成绩分析）').props.disabled, true)
  assert.equal(control(root, '统计维度').props.disabled, true)
  release(); await flush()
  assert.equal(control(root, '原快照编号（知识与成绩分析）').props.disabled, false)
  assert.equal(control(root, '统计维度').props.disabled, false)
})

test('renders real zero vs unknown, text escapes, and stores only snapshot pointer', async t => {
  const { root, memory } = await mount(t)
  assert.match(content(root), /75.00%/)
  // 教师视角没有「本人完成进度」：该个人指标不再以「无数据」摆在教师统计里
  assert.doesNotMatch(content(root), /本人完成进度/)
  assert.match(content(root), /<script>教学标题/)
  assert.equal(all(root).some(n => n.type === 'script'), false)
  assert.deepEqual(JSON.parse(memory.get('010b-snapshot:1:teacher')), { course: '3', run: 17 })
  assert.ok(button(root, '导出当前快照 CSV'))
})

test('snapshot times and week boundaries display Shanghai across UTC midnight without changing the snapshot', async t => {
  const { root, fixture } = await mount(t)
  fixture.data = { ...knowledge(), source_until: '2026-10-14T16:00:00Z', generated_at: '2026-10-14T16:00:01Z',
    filters: { from: '2026-10-13T16:00:00Z', to: '2026-10-14T16:00:00Z' },
    series: [{ period_start: '2026-10-13T16:00:00Z', period_end: '2026-10-14T16:00:00Z', metrics: {} }] }
  const original = globalThis.structuredClone(fixture.data)
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(content(root), /数据截止 2026\/10\/15 00:00:00/)
  assert.match(content(root), /生成于 2026\/10\/15 00:00:01/)
  assert.match(content(root), /2026\/10\/14 00:00:00 — 2026\/10\/15 00:00:00/)
  assert.doesNotMatch(content(root), /T16:00:/)
  assert.deepEqual(fixture.data, original)
})

const grading = (id = 21) => ({ analysis_run_id: id, dimension: 'grading', source_until: '2026-10-14T00:00:00Z',
  generated_at: 'same', algorithm_version: 'grading-teaching-v1', sample_size: 5,
  population_basis: 'published_circuit_version_start_at', warnings: ['故障 run 不进教学分母'],
  metrics: { selected_version_ids: [7], student_count: 5, submission_count: 5, effective_count: 5, accepted_count: 2,
    pass_rate: 0.4, mean_score: 50, run_count: 5, system_error_count: 0, timeout_count: 0, resource_limit_count: 0,
    score_bins: [{ label: '[0,60)', count: 3 }, { label: '[60,70)', count: 0 }, { label: '[70,80)', count: 0 },
      { label: '[80,90)', count: 0 }, { label: '[90,100]', count: 2 }],
    suites: [{ suite_id: 3, student_count: 5, submission_count: 5, effective_count: 5, accepted_count: 2,
      pass_rate: 0.4, mean_score: 50, run_count: 5, system_error_count: 0, timeout_count: 0, resource_limit_count: 0 }] },
  series: [] })

test('grading shows pass rate, suite split and reliability, never the scores wording', async t => {
  const { root, fixture, paths } = await mount(t)
  change(root, '统计维度', 'grading'); await flush()
  fixture.data = grading()
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(paths.at(-1), /dimension=grading/)
  assert.match(content(root), /电路评测分析/)
  assert.match(content(root), /教学通过率40.00%/)
  assert.match(content(root), /有效成绩学生5/)
  assert.match(content(root), /实际实验版本：7/)
  assert.match(content(root), /按测试集分组的教学分布与运行可靠性/)
  assert.match(content(root), /#3/)
  assert.match(content(root), /3 个有效成绩/)
  assert.doesNotMatch(content(root), /人卷次/)
})

test('grading empty sample shows unknown rate and no suite table', async t => {
  const { root, fixture } = await mount(t)
  change(root, '统计维度', 'grading'); await flush()
  fixture.data = { ...grading(22), sample_size: 0, metrics: { selected_version_ids: [], student_count: 0,
    submission_count: 0, effective_count: 0, accepted_count: 0, pass_rate: null, mean_score: null, run_count: 0,
    system_error_count: 0, timeout_count: 0, resource_limit_count: 0,
    score_bins: [{ label: '[0,60)', count: 0 }, { label: '[60,70)', count: 0 }, { label: '[70,80)', count: 0 },
      { label: '[80,90)', count: 0 }, { label: '[90,100]', count: 0 }], suites: [] } }
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(content(root), /教学通过率无数据/)
  assert.match(content(root), /无有效样本/)
  assert.match(content(root), /本区间没有可归组的测试集运行记录/)
})

test('reload restores saved ID only and unavailable old ID never silently creates new snapshot', async t => {
  const { root, fixture, paths } = await mount(t, { course: '3', run: 17 })
  assert.equal(paths.at(-1), '/api/v1/courses/3/analytics?analysis_run_id=17')
  fixture.fail = true
  button(root, '恢复原快照').props.onClick(); await flush()
  assert.match(content(root), /快照已不可用/)
  assert.equal(button(root, '导出当前快照 CSV'), undefined)
  assert.equal(paths.filter(p => p.includes('dimension=')).length, 0)
})

test('filter or course change invalidates display and a late request cannot resurrect it', async t => {
  const { root, fixture } = await mount(t)
  let release
  fixture.wait = new Promise(resolve => { release = resolve })
  button(root, '查询统计').props.onClick(); await flush()
  change(root, '统计课程（知识与成绩分析）', '4'); await flush()
  release(); await flush()
  assert.doesNotMatch(content(root), /教学标题/)
  assert.equal(button(root, '导出当前快照 CSV'), undefined)
})

test('scores category and paper filters do not leak to knowledge and empty means are unknown', async t => {
  const { root, fixture, paths } = await mount(t)
  change(root, '统计维度', 'scores'); await flush()
  change(root, '成绩类别', 'quiz'); change(root, '试卷编号（留空本类别全部）', '9'); await flush()
  fixture.data = { ...knowledge(18), dimension: 'scores', sample_size: 0, metrics: { kind: 'quiz', expected_count: 3, submitted_count: 1,
    missing_count: 2, graded_count: 0, partial_count: 1, mean_score: null, mean_percentage: null, selected_paper_ids: [9], score_bins: [] } }
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(paths.at(-1), /dimension=scores&kind=quiz&paper_id=9/)
  assert.match(content(root), /平均百分比无数据/)
  assert.match(content(root), /缺交人卷次2/)
  change(root, '统计维度', 'knowledge'); await flush(); fixture.data = knowledge()
  button(root, '查询统计').props.onClick(); await flush()
  assert.equal(paths.at(-1), '/api/v1/courses/3/analytics?dimension=knowledge')
})

const scores = (id = 19) => ({ analysis_run_id: id, dimension: 'scores', source_until: '2026-10-14T00:00:00Z',
  generated_at: 'same', algorithm_version: 'scores-v1', sample_size: 3, population_basis: 'frozen_paper_attempts',
  warnings: [], metrics: { kind: 'homework', expected_count: 3, submitted_count: 2, missing_count: 1,
    graded_count: 1, partial_count: 1, mean_score: 8, mean_percentage: 80, selected_paper_ids: [5], score_bins: [] },
  series: [] })

test('分类成绩的同卷平均分显示为分，百分比显示为百分号', async t => {
  const { root, fixture } = await mount(t)
  change(root, '统计维度', 'scores'); await flush()
  fixture.data = scores()
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(content(root), /同卷平均分8\.00 分/)
  assert.match(content(root), /平均百分比80\.00%/)
  assert.match(content(root), /分类成绩 · 作业/)
  assert.doesNotMatch(content(root), /分类成绩 · homework/)
})

test('考勤筛选只渲染一个测评卷编号输入', async t => {
  const { root } = await mount(t)
  change(root, '统计维度', 'attendance'); await flush()
  const inputs = all(root).filter(n => n.type === 'input' && n.props['aria-label'] === '参与计算的测评卷 ID（可选，逗号分隔）')
  assert.equal(inputs.length, 1)
})

test('identity switch invalidates late result; students never receive export controls', async t => {
  const { root, fixture, user } = await mount(t)
  let release
  fixture.wait = new Promise(resolve => { release = resolve })
  button(root, '查询统计').props.onClick(); await flush()
  user.id = 2; user.role = 'student'; fixture.userId = 2; fixture.fail = true
  await flush(); release(); await flush()
  assert.equal(button(root, '导出当前快照 CSV'), undefined)
  assert.equal(control(root, '学生编号（留空全班）'), undefined)
  assert.doesNotMatch(content(root), /教学标题/)
})

test('export authorization failure clears old report and requires explicit recovery', async t => {
  const { root, fixture } = await mount(t)
  fixture.fail = true
  button(root, '导出当前快照 CSV').props.onClick(); await flush()
  assert.match(content(root), /快照已不可用/)
  assert.doesNotMatch(content(root), /教学标题/)
  assert.equal(button(root, '导出当前快照 CSV'), undefined)
})

// ---------- SPEC-010A 考勤与学习表现 ----------

const attendance = (id = 31) => ({ analysis_run_id: id, dimension: 'attendance',
  source_until: '2026-10-14T00:00:00Z', generated_at: 'same', algorithm_version: 'attendance-performance-v1',
  sample_size: 6, population_basis: 'closed_task_frozen_participants',
  warnings: ['相关性不代表因果，不自动扣分'],
  metrics: { expected_count: 9, present_count: 6, late_count: 1, leave_count: 0, absent_count: 2,
    attendance_rate: 0.666667, performance_mean_percentage: null, performance_correlation: null,
    correlation_reason: 'insufficient_pairs', candidate_count: 6, paired_count: 0,
    missing_performance_count: 6, selected_paper_ids: [] },
  series: [{ period_start: '2026-10-18T16:00:00Z', period_end: '2026-10-25T16:00:00Z',
    metrics: { expected_count: 9, present_count: 6, late_count: 1, leave_count: 0, absent_count: 2,
      attendance_rate: 0.666667 } }] })

test('考勤维度按冻结名单算分母，并解释算不出相关系数的原因', async t => {
  const { root, fixture, paths } = await mount(t)
  change(root, '统计维度', 'attendance'); await flush()
  fixture.data = attendance()
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(paths.at(-1), /dimension=attendance/)
  assert.match(content(root), /考勤与学习表现/)
  assert.match(content(root), /应到人次（冻结名单）9/)
  assert.match(content(root), /到勤率（出勤\+迟到）66\.67%/)
  assert.match(content(root), /有效配对人数0/)
  assert.match(content(root), /缺成绩人数6/)
  assert.match(content(root), /参与配对的人数不足 3 人/)
  assert.doesNotMatch(content(root), /应交人卷次/)
})

test('零方差时给出 C03 说明，且不把 null 当成 0', async t => {
  const { root, fixture } = await mount(t)
  change(root, '统计维度', 'attendance'); await flush()
  fixture.data = attendance(32)
  fixture.data.metrics = { ...fixture.data.metrics, correlation_reason: 'zero_variance' }
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(content(root), /零方差|方差为零/)
  assert.match(content(root), /考勤-成绩相关系数：无数据/)
  assert.doesNotMatch(content(root), /相关系数 r = 0/)
})

test('考勤快照可恢复，不会退回知识维度', async t => {
  const { root, fixture, paths } = await mount(t, { course: '3', run: 31 })
  fixture.data = attendance(31)
  // 启动时的自动恢复已把编号改成初始快照 id，这里显式填回 31 再恢复。
  control(root, '原快照编号（知识与成绩分析）').props.onInput({ target: { value: '31' } }); await flush()
  button(root, '恢复原快照').props.onClick(); await flush()
  assert.match(paths.at(-1), /analysis_run_id=31/)
  assert.match(content(root), /考勤与学习表现/)
  assert.equal(control(root, '统计维度').props.value, 'attendance')
})

test('个人范围不显示班级配对，只给本人指标', async t => {
  const { root, fixture } = await mount(t)
  change(root, '统计维度', 'attendance'); await flush()
  const personal = attendance(33)
  fixture.data = { ...personal, sample_size: 1, metrics: { ...personal.metrics,
    expected_count: 2, present_count: 1, late_count: 0, leave_count: 0, absent_count: 1,
    attendance_rate: 0.5, performance_correlation: null, correlation_reason: 'personal_scope',
    candidate_count: null, paired_count: null, missing_performance_count: null } }
  button(root, '查询统计').props.onClick(); await flush()
  assert.match(content(root), /只看你本人的到勤与成绩/)
  assert.match(content(root), /不跟班里比/)
  assert.doesNotMatch(content(root), /班级 null 名学生/)
})
