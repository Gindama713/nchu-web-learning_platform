// 数字功能与离散时钟模型。预设实验和自由实验共用；没有用户脚本或表达式执行。
import catalog from './digital-catalog.json' with { type: 'json' }
import { evaluate181, simulate7485 } from './circuit-sim.js'
import { componentOutputs as teachingOutputs } from './wiring-sim.js'

export { catalog }
export const LIMITS = { components: 128, wires: 512, extent: 12000 }
export const known = value => Number.isInteger(value)
const mask = width => (1 << width) - 1
const clone = value => JSON.parse(JSON.stringify(value))
export const pinLabel = name => name.endsWith('_n') ? `/${name.slice(0, -2)}` : name
export const portsOf = comp => catalog[comp.type].pins.map(([name, direction, width]) => ({
  name, direction, width: width === 'width' ? comp.params.width : width, id: `${comp.id}:${name}`,
}))
export const allPorts = board => new Map(board.components.flatMap(comp => portsOf(comp).map(pin => [pin.id, pin])))

export function makeComponent(type, id, x = 80, y = 80, params = {}) {
  if (!Object.hasOwn(catalog, type)) throw new Error('未知器件')
  return { id, type, x, y, label: catalog[type].label.split(' · ')[0],
    params: { ...(catalog[type].width ? { width: 1, value: 0 } : {}),
      ...(['ROM16X8', 'RAM16X8'].includes(type) ? { words: Array(16).fill(0) } : {}), ...params } }
}

export function validateBoard(value) {
  const fail = text => { throw new Error(text) }
  if (!value || value.schema_version !== 1 || !Array.isArray(value.components) || !Array.isArray(value.wires)) fail('电路文件格式不正确')
  if (value.components.length > LIMITS.components || value.wires.length > LIMITS.wires) fail('电路超过 128 个器件或 512 条导线')
  const board = clone(value), ids = new Set()
  if (Object.keys(board).some(key => !['schema_version','components','wires'].includes(key))) fail('未知电路字段')
  for (const comp of board.components) {
    if (!comp || typeof comp.id !== 'string' || typeof comp.type !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(comp.id) || ids.has(comp.id) || !Object.hasOwn(catalog, comp.type)) fail('器件编号重复或类型未知')
    ids.add(comp.id)
    if (![comp.x, comp.y].every(v => Number.isFinite(v) && v >= 0 && v <= LIMITS.extent)) fail('器件坐标超出范围')
    if (typeof comp.label !== 'string' || comp.label.length > 80) fail('器件名称过长')
    if (!comp.params || Array.isArray(comp.params) || typeof comp.params !== 'object') fail('器件参数不正确')
    const expected = catalog[comp.type].width ? ['width','value'] : ['ROM16X8','RAM16X8'].includes(comp.type) ? ['words'] : []
    if (Object.keys(comp).some(key => !['id','type','x','y','label','params'].includes(key)) || Object.keys(comp.params).sort().join(',') !== expected.sort().join(',')) fail('未知器件参数')
    if (catalog[comp.type].width && ![1, 2, 3, 4, 8].includes(comp.params.width)) fail('位宽只能为 1、2、3、4、8')
    if (catalog[comp.type].width && (!known(comp.params.value) || comp.params.value < 0 || comp.params.value > mask(comp.params.width))) fail('输入值超出位宽')
    if (['ROM16X8', 'RAM16X8'].includes(comp.type) && (!Array.isArray(comp.params.words) || comp.params.words.length !== 16 || !comp.params.words.every(v => known(v) && v >= 0 && v <= 255))) fail('存储器必须包含 16 个 0—255 的字节')
  }
  const pins = allPorts(board), wires = new Set(), targets = new Set()
  for (const wire of board.wires) {
    const from = pins.get(wire?.from), to = pins.get(wire?.to)
    if (!wire || typeof wire.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(wire.id) || wires.has(wire.id)
      || Object.keys(wire).sort().join(',') !== 'from,id,to') fail('导线编号重复或无效')
    if (!from || !to || from.direction !== 'out' || to.direction !== 'in') fail('接线必须从输出端口到输入端口')
    if (from.width !== to.width) fail('接线两端位宽不一致，请使用总线拆分器')
    if (targets.has(wire.to)) fail('一个输入端口只能有一个驱动源')
    targets.add(wire.to); wires.add(wire.id)
  }
  return { schema_version: 1, components: board.components, wires: board.wires }
}

export function connectPins(board, first, second, id) {
  const pins = allPorts(board), a = pins.get(first), b = pins.get(second)
  if (!a || !b) throw new Error('端口不存在')
  const from = a.direction === 'out' ? a.id : b.id
  const to = a.direction === 'out' ? b.id : a.id
  return validateBoard({ ...board, wires: [...board.wires, { id, from, to }] })
}

export function initialRuntime(board) {
  return { tick: 0, clock: 0, nodes: Object.fromEntries(board.components.map(comp => [comp.id, {
    q: 0, phase: 0, halted: 0, error: 0, z: 0, c: 0, prevClock: 0,
    ...(comp.type === 'RAM16X8' ? { memory: [...comp.params.words] } : {}),
  }])) }
}

function gate(type, a, b) {
  if (type === 'NOT') return known(a) ? 1 - a : 'X'
  if (type === 'AND' && (a === 0 || b === 0)) return 0
  if (type === 'OR' && (a === 1 || b === 1)) return 1
  if (!known(a) || !known(b)) return 'X'
  return type === 'AND' ? a & b : type === 'OR' ? a | b : a ^ b
}

function outputs(comp, input, node, runtime) {
  const { type, params } = comp, q = node.q
  const unknown = () => Object.fromEntries(portsOf(comp).filter(p => p.direction === 'out').map(p => [p.name, 'X']))
  if (type === 'SWITCH' || type === 'CONST') return { OUT: params.value }
  if (type === 'CLOCK') return { OUT: runtime.clock }
  if (type === 'LED') return {}
  if (['NOT', 'AND', 'OR', 'XOR'].includes(type)) return { Y: gate(type, input.A, input.B) }
  if (type === '7400') return Object.fromEntries([1, 2, 3, 4].map(n => {
    const value = gate('AND', input[`A${n}`], input[`B${n}`])
    return [`Y${n}`, known(value) ? 1 - value : 'X']
  }))
  if (type === '74LS138') {
    const disabled = input.G1 === 0 || input.G2A_n === 1 || input.G2B_n === 1
    const valid = [input.A, input.G1, input.G2A_n, input.G2B_n].every(known)
    return Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`Y${n}_n`, disabled ? 1 : valid ? Number(input.A !== n) : 'X']))
  }
  if (type === '74LS151') {
    const y = input.G_n === 1 ? 0 : input.G_n === 0 && known(input.S) ? input[`D${input.S}`] : 'X'
    return { Y: known(y) ? y : 'X', W: known(y) ? 1 - y : 'X' }
  }
  if (type === '7485') {
    if (![input.A, input.B].every(known)) return unknown()
    if (input.A === input.B && ![input.ILT, input.IEQ, input.IGT].every(known)) return unknown()
    const result = simulate7485({ A: input.A, B: input.B, I_LT: input.ILT, I_EQ: input.IEQ, I_GT: input.IGT })
    return { LT: result.lt, EQ: result.eq, GT: result.gt }
  }
  if (type === '74181') {
    if (![input.A, input.B, input.S, input.M].every(known) || (input.M === 0 && !known(input.Cn_n))) return unknown()
    const result = evaluate181(input.A, input.B, input.S, input.M, input.Cn_n)
    return { F: result.f, Cn4_n: known(input.Cn_n) ? result.cn4 : 'X', ZERO: result.zero }
  }
  if (['74LS161', '74LS194', 'REG8', 'PC4'].includes(type)) {
    const result = { Q: ['74LS161', '74LS194'].includes(type) && input.CLR_n === 0 ? 0 : q }
    if (type === '74LS161') result.RCO = input.ENT === 0 ? 0 : known(result.Q) && known(input.ENT) ? Number(result.Q === 15 && input.ENT === 1) : 'X'
    return result
  }
  if (type === 'ROM16X8' || type === 'RAM16X8') {
    const key = type === 'ROM16X8' ? 'DATA' : 'DOUT'
    if (input.CS_n === 1 || input.OE_n === 1 || (type === 'RAM16X8' && input.WE_n === 0)) return { [key]: 'Z' }
    const controls = [input.CS_n, input.OE_n, input.ADDR, ...(type === 'RAM16X8' ? [input.WE_n] : [])]
    return { [key]: controls.every(known) ? (type === 'ROM16X8' ? params.words : node.memory)[input.ADDR] : 'X' }
  }
  if (type === 'BIT4') return Object.fromEntries([0, 1, 2, 3].map(n => [`B${n}`, known(input.IN) ? (input.IN >> n) & 1 : 'X']))
  if (type === 'SPLIT4') return { LO: known(input.IN) ? input.IN & 7 : 'X', HI: known(input.IN) ? input.IN >> 3 : 'X' }
  if (type === 'JOIN4') return { OUT: [0, 1, 2, 3].every(n => known(input[`B${n}`])) ? [0, 1, 2, 3].reduce((v, n) => v | (input[`B${n}`] << n), 0) : 'X' }
  // 复用原实验箱的 ALU、总线工具和 CPU 控制逻辑，保持同一指令与进位约定。
  if (type === 'CONTROL') {
    if (input.RESET === 1) return teachingOutputs(comp, input, { ...node, phase: 0, halted: 0, error: 0 })
    return teachingOutputs(comp, input, node)
  }
  return teachingOutputs(comp, input, node)
}

export function solve(board, runtime) {
  const pins = allPorts(board), drivers = new Map(board.wires.map(wire => [wire.to, wire.from]))
  let values = new Map([...pins.keys()].map(id => [id, 'Z']))
  let stable = false
  // ponytail: bounded fixed-point solve for 128 teaching components; use an event queue if larger boards are needed.
  for (let round = 0; round < board.components.length * 2 + 8; round++) {
    const next = new Map(values)
    for (const comp of board.components) {
      const input = Object.fromEntries(portsOf(comp).filter(p => p.direction === 'in').map(p => [p.name, values.get(drivers.get(p.id)) ?? 'Z']))
      const result = outputs(comp, input, runtime.nodes[comp.id] ?? { q: 0, phase: 0 }, runtime)
      for (const [name, value] of Object.entries(result)) next.set(`${comp.id}:${name}`, value)
    }
    stable = [...next].every(([id, value]) => value === values.get(id))
    values = next
    if (stable) break
  }
  if (!stable) {
    // 不把震荡回路某一轮的偶然值显示成确定结果。
    for (const comp of board.components) if (!['SWITCH', 'CONST', 'CLOCK'].includes(comp.type)) {
      for (const p of portsOf(comp)) if (p.direction === 'out') values.set(p.id, 'X')
    }
  }
  for (const [id, pin] of pins) if (pin.direction === 'in') values.set(id, values.get(drivers.get(id)) ?? 'Z')
  const warnings = []
  if (!stable) warnings.push('电路未稳定：检查组合反馈回路，相关输出标为 X。')
  const floating = [...pins.values()].filter(p => p.direction === 'in' && !drivers.has(p.id))
  if (floating.length) warnings.push(`${floating.length} 个输入悬空（Z），请连接逻辑源；未知计算显示 X。`)
  return { values, stable, warnings }
}

function latchNode(comp, input, old, rising) {
  const node = { ...old }, { type } = comp
  if (['74LS161', '74LS194'].includes(type) && input.CLR_n === 0) node.q = 0
  else if (rising) {
    if (type === '74LS161') {
      if (input.CLR_n !== 1) node.q = 'X'
      else if (input.LOAD_n === 0) node.q = known(input.D) ? input.D : 'X'
      else if (input.LOAD_n !== 1) node.q = 'X'
      else if (input.ENP === 1 && input.ENT === 1) node.q = known(old.q) ? (old.q + 1) & 15 : 'X'
      else if (input.ENP !== 0 && input.ENT !== 0) node.q = 'X'
    } else if (type === '74LS194') {
      if (input.CLR_n !== 1 || !known(input.S)) node.q = 'X'
      else if (input.S === 3) node.q = known(input.D) ? input.D : 'X'
      else if (input.S === 1) node.q = known(old.q) && known(input.SR) ? ((old.q << 1) | input.SR) & 15 : 'X'
      else if (input.S === 2) node.q = known(old.q) && known(input.SL) ? (old.q >> 1) | (input.SL << 3) : 'X'
    } else if (type === 'REG8' || type === 'PC4') {
      if (input.RESET === 1) node.q = 0
      else if (input.RESET !== 0) node.q = 'X'
      else if (input.EN === 1) {
        if (type === 'REG8' || input.LOAD === 1) node.q = known(input.D) ? input.D : 'X'
        else if (input.INC === 1) node.q = known(old.q) ? (old.q + 1) & 15 : 'X'
        else if (input.LOAD !== 0 || input.INC !== 0) node.q = 'X'
      } else if (input.EN !== 0) node.q = 'X'
    } else if (type === 'RAM16X8' && input.CS_n === 0 && input.WE_n === 0) {
      if (known(input.ADDR) && known(input.DIN)) { node.memory = [...old.memory]; node.memory[input.ADDR] = input.DIN }
    } else if (type === 'CONTROL') {
      if (input.RESET === 1) Object.assign(node, { phase: 0, halted: 0, error: 0, z: 0, c: 0 })
      else if (input.EN === 1 && !old.halted && !old.error) {
        node.phase = (old.phase + 1) % 3
        if (old.phase === 2) {
          const op = known(input.IR) ? input.IR >> 4 : -1
          if (op === 15) node.halted = 1
          else if (op < 0 || op > 6) node.error = 1
          else if (op === 1) { node.z = Number((input.IR & 15) === 0); node.c = 0 }
          else if (op >= 2 && op <= 5) { node.z = input.ALU_Z; node.c = input.ALU_C }
        }
      }
    }
  }
  return node
}

/** 先求组合稳定态，再同时锁存所有器件；CLK 的上升沿来自实际接线。 */
export function settle(board, runtime) {
  const before = solve(board, runtime), next = { ...runtime, nodes: { ...runtime.nodes } }
  for (const comp of board.components) {
    const input = Object.fromEntries(portsOf(comp).filter(p => p.direction === 'in').map(p => [p.name, before.values.get(p.id)]))
    const old = runtime.nodes[comp.id] ?? initialRuntime({ components: [comp] }).nodes[comp.id]
    const rising = old.prevClock === 0 && input.CLK === 1
    next.nodes[comp.id] = { ...latchNode(comp, input, old, rising), prevClock: input.CLK ?? 0 }
  }
  return { runtime: next, ...solve(board, next) }
}

export function clockEdge(board, runtime, high) {
  return settle(board, { ...runtime, clock: high ? 1 : 0 })
}

export function tickCircuit(board, runtime) {
  const low = clockEdge(board, runtime, false), high = clockEdge(board, low.runtime, true)
  const end = clockEdge(board, { ...high.runtime, tick: runtime.tick + 1 }, false)
  return { ...end, samples: [low, high, end] }
}

export const copyBoard = clone
