// SPEC-009 电路实验台：对照课堂作品实现的芯片级「电路控制」界面。
//
// 布局与参考图一致：左侧深色实验栏 / 顶部标题与工具栏 / 实验说明卡（进度环 +
// 验证说明 + 分页）/ 大幅仪器面板式 SVG 电路图 / 右侧控制面板 / 底部提交记录。
// 默认使用「大台面」：电路图全宽，说明与控制面板移到下方，可一键切回三栏。
//
// SVG 按真实数字逻辑实验箱绘制：米白面板与网格、铭牌与螺钉、DIP 芯片封装
// （缺口、定位点、金属引脚、丝印）、拨动开关、LED 指示灯、绿色正交导线与
// 焊点、接地符号。所有坐标仍来自后端 spec，前端不猜元件位置。
//
// 所有开关状态与输出都由 circuit-sim.js 的芯片功能表实时求值；后端
// /api/v1/circuit-lab/spec 提供电路定义与 data_ready，/compute 提供权威复核。
// 后台业务数据缺失时页面给出明确引导而不是空白，且电路模拟仍可离线使用。
import { computed, onMounted, ref } from 'vue'
import { readApi } from './api.js'
import { DigitalLabView } from './digital-lab-view.js'
import { lessons } from './digital-lessons.js'
import {
  checkCase, defaultInputs, inputSummary, pinState, setNumeric, simulate, togglePin,
} from './circuit-sim.js'

const RING_LENGTH = 2 * Math.PI * 26
// 仪器面板四角螺钉与左右两侧刻度，纯装饰，不影响电路语义。
const SCREWS = [{ x: 22, y: 24 }, { x: 738, y: 24 }, { x: 22, y: 576 }, { x: 738, y: 576 }]
const TICKS = Array.from({ length: 12 }, (_, index) => 66 + index * 40)

export const CircuitLabView = {
  components: { DigitalLabView },
  props: {
    user: { type: Object, required: true },
    // 测试注入点：不传时使用浏览器 fetch。
    fetcher: { type: Function, default: null },
  },
  setup(props) {
    const spec = ref(null)
    const loaded = ref(false)
    const busy = ref(false)
    const error = ref('')
    const activeId = ref('7485')
    const activeCase = ref('')
    const inputs = ref({})
    const docPage = ref(0)
    const attempts = ref([])
    const feedback = ref('拨动芯片引脚开关，观察输出指示灯与右侧读数。')
    const feedbackTone = ref('info')
    const scale = ref(1)
    const showHelp = ref(false)
    const simulateOnly = ref(false)
    const wide = ref(true)

    const get = path => props.fetcher ? readApi(path, props.fetcher) : readApi(path)

    const experiments = computed(() => [...(spec.value?.experiments ?? []), ...lessons.map(item=>({
      id:`trainer:${item.id}`,title:item.title,category:item.category,trainerLesson:item.id,
      cases:item.steps.map((step,index)=>({id:String(index),name:step.title})),
    }))])
    const experiment = computed(() => experiments.value.find(item => item.id === activeId.value) ?? null)
    const training = computed(() => !!experiment.value?.trainerLesson)
    const dataReady = computed(() => spec.value?.data_ready === true)
    const missing = computed(() => spec.value?.missing ?? [])
    const cases = computed(() => experiment.value?.cases ?? [])
    const output = computed(() => simulate(activeId.value, inputs.value))
    const doc = computed(() => experiment.value?.doc ?? [])
    const currentDoc = computed(() => doc.value[docPage.value] ?? null)
    const passedIds = computed(() => new Set(
      attempts.value.filter(item => item.experimentId === activeId.value && item.passed)
        .map(item => item.caseId)))
    const progress = computed(() => ({ passed: passedIds.value.size, total: cases.value.length }))
    const ring = computed(() => {
      const ratio = progress.value.total ? progress.value.passed / progress.value.total : 0
      return { dash: RING_LENGTH.toFixed(2), offset: (RING_LENGTH * (1 - ratio)).toFixed(2),
        percent: Math.round(ratio * 100) }
    })
    const allPassed = computed(() => progress.value.total > 0 && progress.value.passed === progress.value.total)
    const wires = computed(() => experiment.value?.wires ?? [])
    const points = wire => wire.points.map(pair => pair.join(',')).join(' ')
    // 每条正交导线的折点画成焊点，让走线看起来像接在实验箱端子上。
    const joints = computed(() => {
      const seen = new Set()
      const result = []
      for (const wire of wires.value) {
        for (const [x, y] of wire.points) {
          const key = `${x}:${y}`
          if (!seen.has(key)) {
            seen.add(key)
            result.push({ x, y })
          }
        }
      }
      return result
    })

    // DIP 封装上下两排金属引脚：优先对齐 spec 中落在该芯片宽度内的引脚，
    // 不足 4 个时按芯片宽度均匀分布（7400 这类小芯片走这条分支）。
    function chipLeads(chip, side) {
      if (!chip) return []
      const aligned = (experiment.value?.pins ?? [])
        .filter(pin => pin.side === side && pin.x > chip.x + 8 && pin.x < chip.x + chip.w - 8)
        .map(pin => pin.x)
      if (aligned.length >= 4) return aligned
      return Array.from({ length: 8 }, (_, index) =>
        chip.x + 18 + (chip.w - 36) * (index + 0.5) / 8)
    }

    function note(text, tone = 'info') {
      feedback.value = text
      feedbackTone.value = tone
    }

    function applyExperiment(exp) {
      if (!exp) return
      inputs.value = defaultInputs(exp)
      activeCase.value = exp.cases[0]?.id ?? ''
      docPage.value = 0
    }

    function recordTraining(result) {
      const item=cases.value[result.stepIndex]
      if(!item)return
      attempts.value=[{no:attempts.value.length+1,at:new Date().toLocaleTimeString(),
        experimentId:activeId.value,experiment:experiment.value.title,caseId:item.id,caseName:item.name,
        inputs:`${result.tick} 拍`,actual:result.details.map(item=>`${item.id}=${item.actual}`).join(' '),
        passed:result.passed,score:result.passed?100:0},...attempts.value]
    }

    async function load() {
      if (busy.value) return
      busy.value = true
      error.value = ''
      try {
        const data = await get('/api/v1/circuit-lab/spec')
        spec.value = data
        loaded.value = true
        if (data.experiments?.length && !data.experiments.some(item => item.id === activeId.value)) {
          activeId.value = data.experiments[0].id
        }
        applyExperiment(experiment.value)
        note(data.data_ready
          ? '后台数据已就绪：电路模拟、验算与提交均可用。'
          : `后台数据未初始化（缺少 ${(data.missing ?? []).join('、') || '业务数据'}）；`
            + '电路模拟与验算仍可用，提交为本次会话记录。', data.data_ready ? 'success' : 'warn')
      } catch (failure) {
        error.value = failure.message
        simulateOnly.value = true
        note(`读取电路定义失败：${failure.message}。请确认后端已启动后点击「重新加载」。`, 'error')
      } finally {
        busy.value = false
      }
    }

    function selectExperiment(id) {
      if (id === activeId.value) return
      activeId.value = id
      applyExperiment(experiment.value)
      note(`已切换到「${experiment.value?.title ?? id}」，输入已重置为首个用例。`)
    }

    function useCase(item) {
      activeCase.value = item.id
      inputs.value = { ...item.inputs }
      const index = cases.value.findIndex(candidate => candidate.id === item.id)
      if (index >= 0) docPage.value = Math.min(index, Math.max(0, doc.value.length - 1))
      note(`已载入用例「${item.name}」：${inputSummary(item.inputs)}。点击「验算」或「提交」。`)
    }

    function onPin(pin) {
      if (pin.group === 'control' && pin.id !== 'Cn') {
        note(`${pin.label} 由 7400 依据运算译码，是只读控制位；切换加减请点击 Cn̄。`, 'warn')
        return
      }
      const before = pinState(activeId.value, inputs.value, pin)
      inputs.value = togglePin(activeId.value, inputs.value, pin)
      const after = pinState(activeId.value, inputs.value, pin)
      note(`${pin.label}：${before} → ${after}；当前 ${activeId.value === '7485'
        ? `关系 ${output.value.relation}` : `F=0x${output.value.f.toString(16).toUpperCase()}`}。`)
    }

    function onControl(row, value) {
      inputs.value = setNumeric(activeId.value, inputs.value, row.key, value)
      note(`${row.label} 已设为 ${value}，输出已实时刷新。`)
    }

    function reset() {
      inputs.value = activeId.value === '7485'
        ? { A: 0, B: 0, I_LT: 0, I_EQ: 1, I_GT: 0 }
        : { A: 0, B: 0, OP: 'sub' }
      activeCase.value = ''
      note('输入已复位（A=B=0，级联 A=B=1 / 减法模式）。')
    }

    function evaluate() {
      const exp = experiment.value
      if (!exp) return null
      return checkCase({ ...exp, active_case: activeCase.value || exp.cases[0].id }, inputs.value)
    }

    function verify() {
      const result = evaluate()
      if (!result) return
      const detail = result.details.map(item =>
        `${item.key} 期望 ${item.expected} / 实际 ${item.actual}`).join('，')
      note(result.passed
        ? `用例「${result.case.name}」验算通过：${detail}。`
        : `用例「${result.case.name}」未通过：${detail}。`, result.passed ? 'success' : 'error')
    }

    function submit() {
      const result = evaluate()
      if (!result) return
      const now = new Date()
      const at = Number.isFinite(now.getTime())
        ? `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`
        : '--:--:--'
      attempts.value = [{
        no: attempts.value.length + 1,
        at,
        experimentId: activeId.value,
        experiment: experiment.value?.title ?? activeId.value,
        caseId: result.case.id,
        caseName: result.case.name,
        inputs: inputSummary(inputs.value),
        expected: JSON.stringify(result.case.expected),
        actual: result.details.map(item => `${item.key}=${item.actual}`).join(' '),
        passed: result.passed,
        score: result.passed ? 100 : 0,
      }, ...attempts.value]
      const suffix = dataReady.value ? '' : '（后台数据未初始化，记录仅保存在本次会话）'
      note(result.passed
        ? `用例「${result.case.name}」提交通过，已写入提交记录${suffix}。`
        : `用例「${result.case.name}」提交未通过，请检查输入后重试${suffix}。`,
      result.passed ? 'success' : 'error')
    }

    function page(delta) {
      if (!doc.value.length) return
      docPage.value = (docPage.value + delta + doc.value.length) % doc.value.length
      note(`验证说明 ${docPage.value + 1}/${doc.value.length}：${currentDoc.value?.title ?? ''}。`)
    }

    function zoom(delta) {
      scale.value = Math.min(1.4, Math.max(0.7, Math.round((scale.value + delta) * 10) / 10))
      note(`电路图缩放 ${Math.round(scale.value * 100)}%。`)
    }

    function toggleWide() {
      wide.value = !wide.value
      note(wide.value
        ? '已切换到大台面：电路图全宽显示，实验说明与控制面板移至下方。'
        : '已切换到分栏视图：实验说明 / 电路图 / 控制面板并排显示。')
    }

    const pinValue = pin => pinState(activeId.value, inputs.value, pin)
    const leverY = pin => pin.y + (pinValue(pin) === 1 ? -11 : 1)
    const knobY = pin => pin.y + (pinValue(pin) === 1 ? -6 : 6)

    onMounted(load)

    return {
      spec, loaded, busy, error, activeId, activeCase, inputs, docPage, attempts,
      feedback, feedbackTone, scale, showHelp, simulateOnly, wide, screws: SCREWS, ticks: TICKS,
      experiments, experiment, training, recordTraining, dataReady, missing, cases, output, doc, currentDoc,
      progress, ring, allPassed, passedIds, wires, points, joints,
      load, selectExperiment, useCase, onPin, onControl, reset, verify, submit, page, zoom,
      toggleWide, pinValue, chipLeads, leverY, knobY,
    }
  },
  template: `
  <section class="clab" aria-label="电路实验台">
    <label class="clab-mobile-catalog">实验目录 · {{experiments.length}} 项<select aria-label="实验箱实验目录" :value="activeId" @change="selectExperiment($event.target.value)"><option v-for="item in experiments" :key="item.id" :value="item.id">{{item.title}}</option></select></label>
    <aside class="clab-side">
      <div class="clab-side-title">实验目录</div>
      <p class="clab-catalog-count">{{experiments.length}} 项 · 含存储器与 CPU</p>
      <button v-for="item in experiments" :key="item.id" type="button"
        :class="['clab-side-item', { active: item.id === activeId }]"
        :aria-pressed="item.id === activeId ? 'true' : 'false'"
        @click="selectExperiment(item.id)">
        <span class="clab-side-dot"></span><span>{{ item.title }}<small>{{item.category||'经典芯片实验'}}</small></span>
      </button>
      <div class="clab-side-title">图例</div>
      <ul class="clab-legend">
        <li><i class="lg-sw"></i>拨动开关（上=1 / 下=0）</li>
        <li><i :class="training?'lg-digital-lamp':'lg-lamp'"></i>{{training?'LED / 总线探针（亮起表示有效值）':'LED 指示灯（红色为 1）'}}</li>
        <li><i class="lg-wire"></i>绿色信号导线与焊点</li>
        <li><i class="lg-gnd"></i>{{training?'电源隐含 · / 表示低有效':'接地 / VCC +5V'}}</li>
      </ul>
      <div class="clab-side-status" :class="dataReady ? 'ok' : 'warn'">
        <strong>{{ training ? '本地数字仿真' : dataReady ? '后台数据正常' : '后台数据缺失' }}</strong>
        <span>{{ user.name }} · {{ user.role }}</span>
        <span>{{ progress.passed }}/{{ progress.total }} 用例通过</span>
      </div>
    </aside>

    <div class="clab-main">
      <header v-if="!training" class="clab-head">
        <div>
          <p class="clab-eyebrow">计算机组成原理 · 数字逻辑实验箱</p>
          <h2>{{ experiment ? experiment.title : '电路实验台' }}</h2>
        </div>
        <div class="clab-tools" role="group" aria-label="电路控制工具栏">
          <button type="button" class="clab-tool" @click="reset">复位</button>
          <button type="button" class="clab-tool" @click="page(-1)">上一步</button>
          <button type="button" class="clab-tool" @click="page(1)">下一步</button>
          <button type="button" class="clab-tool" @click="zoom(-0.1)">缩小</button>
          <button type="button" class="clab-tool" @click="zoom(0.1)">放大</button>
          <button type="button" class="clab-tool" @click="toggleWide">
            {{ wide ? '分栏视图' : '台面放大' }}</button>
          <button type="button" class="clab-tool" @click="showHelp = !showHelp">说明</button>
          <button type="button" class="clab-tool" :disabled="busy" @click="load">
            {{ busy ? '读取中…' : '重新加载' }}</button>
          <button type="button" class="clab-tool primary" @click="verify">验算</button>
          <button type="button" class="clab-tool primary" @click="submit">提交</button>
        </div>
      </header>

      <div v-if="error" class="clab-alert error" role="alert">
        读取电路定义失败：{{ error }}。后端未就绪时不会白屏，点击「重新加载」可恢复。
      </div>
      <details v-else-if="!dataReady&&!training" class="clab-alert warn" role="status">
        <summary>后台数据未初始化：部分实验数据缺失（电路模拟与验算不受影响）</summary>
        <p>当前缺少：{{ missing.length ? missing.join(' / ') : '课程与实验业务数据' }}。
          电路模拟、开关控制与验算不依赖后台数据，仍可正常使用；提交记录仅保存在本次会话。
          需要完整判分与统计时，请由教师创建课程/实验/测试集，或运行
          <code>python scripts/seed_teacher_course.py</code> 初始化课程。</p>
      </details>

      <DigitalLabView v-if="training" :key="activeId" :user="user" :trainer-lesson="experiment.trainerLesson" @verified="recordTraining" />
      <div class="clab-grid" :class="{ wide }" v-else-if="experiment">
        <section class="clab-doc">
          <div class="clab-progress">
            <svg class="clab-ring" viewBox="0 0 64 64" aria-hidden="true">
              <circle class="clab-ring-bg" cx="32" cy="32" r="26"></circle>
              <circle class="clab-ring-fg" cx="32" cy="32" r="26"
                :stroke-dasharray="ring.dash" :stroke-dashoffset="ring.offset"></circle>
            </svg>
            <div><strong>{{ ring.percent }}%</strong><span>{{ progress.passed }} / {{ progress.total }} 用例通过</span></div>
          </div>
          <h3>{{ currentDoc ? currentDoc.title : experiment.subtitle }}</h3>
          <p class="clab-doc-body">{{ currentDoc ? currentDoc.body : '' }}</p>
          <p class="clab-hint">{{ currentDoc ? currentDoc.hint : '' }}</p>
          <div class="clab-pager">
            <button type="button" @click="page(-1)" aria-label="上一页">‹</button>
            <span>{{ docPage + 1 }} / {{ doc.length || 1 }}</span>
            <button type="button" @click="page(1)" aria-label="下一页">›</button>
          </div>
          <div class="clab-doc-note" v-if="showHelp">
            <strong>操作说明</strong>
            <p>拨动金属开关切换 0/1（拨杆向上为高电平）；红色 LED 为高电平。S3–S0 与 M 由 7400
              译码，为只读控制位；点击 Cn̄ 可在加法/减法之间切换。右侧面板可直接输入数值或载入用例。</p>
          </div>
        </section>

        <section class="clab-canvas" aria-label="电路图">
          <div class="clab-bench">
            <div class="clab-bench-head">
              <span class="clab-bench-led" :class="{ live: loaded }"></span>
              <span>DIGITAL LOGIC TRAINER · 74 系列 TTL 数字逻辑实验箱</span>
              <span class="clab-bench-id">{{ experiment.id }} / +5V DC</span>
            </div>
            <svg class="clab-svg" viewBox="0 0 760 600" preserveAspectRatio="xMidYMid meet"
              :style="{ transform: 'scale(' + scale + ')' }" role="img"
              :aria-label="experiment.title + ' 电路图'">
              <defs>
                <linearGradient id="clab-board-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#f7f5ec"></stop>
                  <stop offset="1" stop-color="#e9e7db"></stop>
                </linearGradient>
                <linearGradient id="clab-ic-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#4a4643"></stop>
                  <stop offset="0.45" stop-color="#35322f"></stop>
                  <stop offset="1" stop-color="#262422"></stop>
                </linearGradient>
                <linearGradient id="clab-metal-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stop-color="#e6e9ec"></stop>
                  <stop offset="0.5" stop-color="#a9b0b7"></stop>
                  <stop offset="1" stop-color="#7d858c"></stop>
                </linearGradient>
                <radialGradient id="clab-led-off" cx="0.35" cy="0.3" r="0.8">
                  <stop offset="0" stop-color="#ffffff"></stop>
                  <stop offset="0.6" stop-color="#d9dde2"></stop>
                  <stop offset="1" stop-color="#9ba3ad"></stop>
                </radialGradient>
                <radialGradient id="clab-led-on" cx="0.35" cy="0.3" r="0.85">
                  <stop offset="0" stop-color="#ffd6c9"></stop>
                  <stop offset="0.45" stop-color="#ef4b3f"></stop>
                  <stop offset="1" stop-color="#9c1f19"></stop>
                </radialGradient>
                <pattern id="clab-grid-pattern" width="20" height="20" patternUnits="userSpaceOnUse">
                  <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#d8d4c4" stroke-width="0.7"></path>
                </pattern>
                <filter id="clab-ic-shadow" x="-20%" y="-30%" width="140%" height="170%">
                  <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#3b382f" flood-opacity="0.35"></feDropShadow>
                </filter>
                <filter id="clab-led-glow" x="-120%" y="-120%" width="340%" height="340%">
                  <feGaussianBlur stdDeviation="6"></feGaussianBlur>
                </filter>
              </defs>

              <!-- 实验箱面板：米白底板、网格、内框、铭牌、螺钉与刻度 -->
              <rect class="clab-board" x="4" y="4" width="752" height="592" rx="12"></rect>
              <rect class="clab-board-grid" x="4" y="4" width="752" height="592" rx="12"></rect>
              <rect class="clab-board-inner" x="16" y="48" width="728" height="528" rx="5"></rect>
              <g v-for="(tick, index) in ticks" :key="'t' + index" class="clab-scale">
                <line x1="18" :y1="tick" x2="28" :y2="tick"></line>
                <line x1="732" :y1="tick" x2="742" :y2="tick"></line>
              </g>
              <rect class="clab-nameplate" x="16" y="10" width="728" height="30" rx="4"></rect>
              <text class="clab-nameplate-text" x="30" y="30">74-SERIES TTL · DIP IC TEST BENCH · 验证元件实验台</text>
              <text class="clab-nameplate-id" x="730" y="30" text-anchor="end">SPEC-009</text>
              <g v-for="(screw, index) in screws" :key="'s' + index" class="clab-screw">
                <circle :cx="screw.x" :cy="screw.y" r="7"></circle>
                <line :x1="screw.x - 3.5" :y1="screw.y" :x2="screw.x + 3.5" :y2="screw.y"></line>
                <line :x1="screw.x" :y1="screw.y - 3.5" :x2="screw.x" :y2="screw.y + 3.5"></line>
              </g>
              <text class="clab-silk" x="30" y="570">GND ▁  COMMON</text>
              <text class="clab-silk" x="730" y="570" text-anchor="end">VCC +5V  ·  74XX DIP SOCKET</text>

              <!-- 绿色正交导线：底影 + 主线 + 焊点 -->
              <polyline v-for="(wire, index) in wires" :key="'ws' + index"
                :points="points(wire)" class="clab-trace"></polyline>
              <polyline v-for="(wire, index) in wires" :key="'w' + index"
                :points="points(wire)" :class="['clab-wire', 'tone-' + wire.tone]"></polyline>
              <circle v-for="(joint, index) in joints" :key="'j' + index"
                :cx="joint.x" :cy="joint.y" r="3.4" class="clab-joint"></circle>

              <!-- 接地符号 -->
              <g v-if="experiment.ground" class="clab-ground"
                :transform="'translate(' + experiment.ground.x + ',' + experiment.ground.y + ')'">
                <line x1="0" y1="0" x2="0" y2="-10"></line>
                <line x1="-16" y1="0" x2="16" y2="0"></line>
                <line x1="-10" y1="6" x2="10" y2="6"></line>
                <line x1="-5" y1="12" x2="5" y2="12"></line>
                <text x="22" y="4" class="clab-silk">GND</text>
              </g>

              <!-- 主芯片：DIP 封装（缺口、定位点、金属引脚、丝印） -->
              <g v-if="experiment.chip" class="clab-chip">
                <rect class="ic-body" :x="experiment.chip.x" :y="experiment.chip.y"
                  :width="experiment.chip.w" :height="experiment.chip.h" rx="7"
                  filter="url(#clab-ic-shadow)"></rect>
                <path class="ic-notch"
                  :d="'M ' + (experiment.chip.x + experiment.chip.w / 2 - 15) + ' ' + experiment.chip.y
                    + ' a 15 9 0 1 0 30 0 Z'"></path>
                <circle class="ic-dot" :cx="experiment.chip.x + 14" :cy="experiment.chip.y + 15" r="4"></circle>
                <g v-for="(lead, index) in chipLeads(experiment.chip, 'top')" :key="'lt' + index">
                  <rect class="ic-lead" :x="lead - 5" :y="experiment.chip.y - 13" width="10" height="15" rx="1"></rect>
                </g>
                <g v-for="(lead, index) in chipLeads(experiment.chip, 'bottom')" :key="'lb' + index">
                  <rect class="ic-lead" :x="lead - 5"
                    :y="experiment.chip.y + experiment.chip.h - 2" width="10" height="15" rx="1"></rect>
                </g>
                <text :x="experiment.chip.x + experiment.chip.w / 2"
                  :y="experiment.chip.y + experiment.chip.h / 2 - 2" text-anchor="middle"
                  class="clab-chip-name">{{ experiment.chip.label }}</text>
                <text :x="experiment.chip.x + experiment.chip.w / 2"
                  :y="experiment.chip.y + experiment.chip.h / 2 + 20" text-anchor="middle"
                  class="clab-chip-sub">{{ experiment.chip.sub }}</text>
                <text :x="experiment.chip.x + experiment.chip.w - 12"
                  :y="experiment.chip.y + experiment.chip.h - 10" text-anchor="end"
                  class="clab-chip-silk">DIP · TTL</text>
              </g>

              <!-- 第二颗芯片（74181 实验的 7400 控制译码） -->
              <g v-if="experiment.chip2" class="clab-chip">
                <rect class="ic-body" :x="experiment.chip2.x" :y="experiment.chip2.y"
                  :width="experiment.chip2.w" :height="experiment.chip2.h" rx="7"
                  filter="url(#clab-ic-shadow)"></rect>
                <path class="ic-notch"
                  :d="'M ' + (experiment.chip2.x + experiment.chip2.w / 2 - 12) + ' ' + experiment.chip2.y
                    + ' a 12 7 0 1 0 24 0 Z'"></path>
                <circle class="ic-dot" :cx="experiment.chip2.x + 11" :cy="experiment.chip2.y + 12" r="3.4"></circle>
                <g v-for="(lead, index) in chipLeads(experiment.chip2, 'top')" :key="'2t' + index">
                  <rect class="ic-lead" :x="lead - 4" :y="experiment.chip2.y - 11" width="8" height="13" rx="1"></rect>
                </g>
                <g v-for="(lead, index) in chipLeads(experiment.chip2, 'bottom')" :key="'2b' + index">
                  <rect class="ic-lead" :x="lead - 4"
                    :y="experiment.chip2.y + experiment.chip2.h - 2" width="8" height="13" rx="1"></rect>
                </g>
                <text :x="experiment.chip2.x + experiment.chip2.w / 2"
                  :y="experiment.chip2.y + experiment.chip2.h / 2 - 1" text-anchor="middle"
                  class="clab-chip-name small">{{ experiment.chip2.label }}</text>
                <text :x="experiment.chip2.x + experiment.chip2.w / 2"
                  :y="experiment.chip2.y + experiment.chip2.h / 2 + 17" text-anchor="middle"
                  class="clab-chip-sub">{{ experiment.chip2.sub }}</text>
              </g>

              <!-- 引脚元件：金属拨动开关 / LED 指示灯 -->
              <g v-for="pin in experiment.pins" :key="pin.id">
                <g v-if="pin.kind === 'switch'" class="clab-switch" role="button" tabindex="0"
                  :class="{ on: pinValue(pin) === 1, readonly: pin.group === 'control' && pin.id !== 'Cn' }"
                  :aria-pressed="pinValue(pin) === 1 ? 'true' : 'false'"
                  :aria-label="pin.label + ' 输入开关'"
                  @click="onPin(pin)" @keydown.enter.prevent="onPin(pin)" @keydown.space.prevent="onPin(pin)">
                  <rect class="sw-frame" :x="pin.x - 17" :y="pin.y - 17" width="34" height="34" rx="4"></rect>
                  <rect class="sw-well" :x="pin.x - 12" :y="pin.y - 12" width="24" height="24" rx="3"></rect>
                  <rect class="sw-lever" :x="pin.x - 8" :y="leverY(pin)" width="16" height="10" rx="2"></rect>
                  <circle class="sw-knob" :cx="pin.x" :cy="knobY(pin)" r="3"></circle>
                  <rect class="sw-terminal" :x="pin.x - 6" :y="pin.y + 17" width="12" height="8" rx="1"></rect>
                  <text class="sw-mark" :x="pin.x + 10" :y="pin.y - 9" text-anchor="middle">1</text>
                  <text class="sw-mark dim" :x="pin.x + 10" :y="pin.y + 13" text-anchor="middle">0</text>
                  <text :x="pin.x" :y="pin.side === 'top' ? pin.y - 24 : pin.y + 38"
                    text-anchor="middle" class="clab-pin-label">{{ pin.label }}</text>
                </g>
                <g v-else class="clab-lamp" :class="{ on: pinValue(pin) === 1 }"
                  role="img" :aria-label="pin.label + ' 输出 ' + pinValue(pin)">
                  <circle v-if="pinValue(pin) === 1" class="led-halo" :cx="pin.x" :cy="pin.y"
                    r="15" filter="url(#clab-led-glow)"></circle>
                  <circle class="led-ring" :cx="pin.x" :cy="pin.y" r="16"></circle>
                  <circle class="led-glass" :cx="pin.x" :cy="pin.y" r="12"></circle>
                  <circle class="led-core" :cx="pin.x" :cy="pin.y" r="6"></circle>
                  <ellipse class="led-glint" :cx="pin.x - 4" :cy="pin.y - 5" rx="3.5" ry="2"></ellipse>
                  <rect class="sw-terminal" :x="pin.x - 6" :y="pin.y + 17" width="12" height="8" rx="1"></rect>
                  <text :x="pin.x" :y="pin.y + 38" text-anchor="middle"
                    class="clab-pin-label">{{ pin.label }}</text>
                </g>
              </g>
            </svg>
          </div>
          <p class="clab-canvas-caption">拨动金属开关改变输入 · 绿色导线为导通 · 红色 LED 为高电平 · 点击元件或直接验算</p>
        </section>

        <section class="clab-panel">
          <h3>输入设置</h3>
          <table class="clab-table"><tbody>
            <tr v-for="row in experiment.control_rows" :key="row.key">
              <th>{{ row.label }}</th>
              <td>
                <input v-if="row.type === 'numeric'" type="number" min="0" max="15"
                  :aria-label="row.label" :value="inputs[row.key]"
                  @input="onControl(row, $event.target.value)">
                <select v-else-if="row.type === 'choice'" :aria-label="row.label"
                  :value="inputs[row.key]" @change="onControl(row, $event.target.value)">
                  <option v-for="option in row.options" :key="option" :value="option">{{ option }}</option>
                </select>
                <button v-else-if="row.type === 'toggle'" type="button" class="clab-mini-toggle"
                  :class="{ on: inputs[row.key] === 1 }" :aria-label="row.label"
                  @click="onControl(row, inputs[row.key] === 1 ? 0 : 1)">
                  {{ inputs[row.key] === 1 ? '1' : '0' }}</button>
                <span v-else class="clab-mono">{{ output[row.output_key || 's3s2s1s0'] }}</span>
              </td>
              <td class="clab-hint-cell">{{ row.hint || (inputs[row.key] ?? '—') }}</td>
            </tr>
          </tbody></table>

          <h3>验证用例</h3>
          <table class="clab-table clab-cases"><thead><tr><th>用例</th><th>期望</th><th>状态</th></tr></thead>
            <tbody><tr v-for="item in cases" :key="item.id"
              :class="{ picked: item.id === activeCase }" @click="useCase(item)">
              <td><button type="button" class="clab-link" @click.stop="useCase(item)">{{ item.name }}</button></td>
              <td class="clab-mono">{{ JSON.stringify(item.expected) }}</td>
              <td><span :class="['clab-badge',
                passedIds.has(item.id) ? 'pass' : 'idle']">
                {{ passedIds.has(item.id) ? '已通过' : '未提交' }}</span></td>
            </tr></tbody></table>

          <h3>输出读数</h3>
          <ul class="clab-outputs">
            <li v-for="out in experiment.outputs" :key="out.key">
              <span>{{ out.label }}</span>
              <b :class="{ hot: Number(output[out.key]) === 1 }">{{ output[out.key] }}</b>
            </li>
          </ul>
          <p class="clab-panel-note">{{ output.relation ? '比较结果：' + output.relation
            : '表达式：' + output.expression + ' = ' + output.decimal_result + '（F=' + output.f_hex + '）' }}</p>
        </section>
      </div>

      <p v-if="!training" :class="['clab-feedback', 'tone-' + feedbackTone]" role="status" aria-live="polite">
        {{ feedback }}</p>

      <details class="clab-records">
        <summary>验算与提交记录 · {{attempts.length}} 次 <small>本次页面会话 · 不计入课程成绩</small></summary>
        <div class="clab-record-scroll">
        <table class="clab-table"><thead><tr>
          <th>时间</th><th>实验</th><th>用例</th><th>输入</th><th>结果</th><th>得分</th><th>状态</th>
        </tr></thead><tbody>
          <tr v-for="item in attempts" :key="item.no" :class="item.passed ? 'ok' : 'bad'">
            <td>{{ item.at }}</td><td>{{ item.experiment }}</td><td>{{ item.caseName }}</td>
            <td class="clab-mono">{{ item.inputs }}</td><td class="clab-mono">{{ item.actual }}</td>
            <td>{{ item.score }}</td>
            <td><span :class="['clab-badge', item.passed ? 'pass' : 'fail']">
              {{ item.passed ? '通过' : '未通过' }}</span></td>
          </tr>
          <tr v-if="!attempts.length"><td colspan="7" class="clab-empty">暂无提交记录，点击「提交」验证当前用例。</td></tr>
        </tbody></table>
        </div>
      </details>
      <p v-if="allPassed" class="clab-passed" role="status">
        本实验已通过，可前往目录或自行做下一实验。</p>
    </div>
  </section>
  `,
}
