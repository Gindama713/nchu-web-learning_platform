import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { catalog, makeComponent, validateBoard, connectPins, initialRuntime, settle, tickCircuit, clockEdge } from './digital-circuit.js'
import { lessons, exerciseStep } from './digital-lessons.js'
import { evaluate181, simulate7485 } from './circuit-sim.js'

test('所有教学实验按实际输入和时钟完成每步，并可 JSON 重开',()=>{
  for(const lesson of lessons) {
    let board=validateBoard(JSON.parse(JSON.stringify(lesson.build()))), runtime=initialRuntime(board)
    for(const step of lesson.steps) {
      const result=exerciseStep(board,runtime,step)
      for(const [id,want] of Object.entries(step.expected)) assert.equal(result.values.get(id),want,`${lesson.id}/${step.title}/${id}`)
      board=result.board; runtime=result.runtime
    }
  }
})

test('7485 全部组合与独立 TI 八行功能表一致',()=>{
  const cascade=[[1,0,1],[1,0,0],[0,1,0],[0,1,0],[0,0,1],[0,0,0],[0,1,0],[0,1,0]]
  for(let a=0;a<16;a++) for(let b=0;b<16;b++) for(let k=0;k<8;k++) {
    const r=simulate7485({A:a,B:b,I_LT:k>>2,I_EQ:(k>>1)&1,I_GT:k&1})
    assert.deepEqual([r.gt,r.eq,r.lt],a>b?[1,0,0]:a<b?[0,0,1]:cascade[k])
  }
})

test('74181 所有控制行与独立正逻辑功能表一致（16384 组）',()=>{
  for(let a=0;a<16;a++) for(let b=0;b<16;b++) for(let s=0;s<16;s++) {
    const arithmetic=[a,a|b,a|(~b&15),15,a+(a&(~b&15)),(a|b)+(a&(~b&15)),a-b-1,(a&(~b&15))-1,
      a+(a&b),a+b,(a|(~b&15))+(a&b),(a&b)-1,a+a,(a|b)+a,(a|(~b&15))+a,a-1]
    const logical=[~a,~(a|b),~a&b,0,~(a&b),~b,a^b,a&~b,~a|b,~(a^b),b,a&b,15,a|~b,a|b,a]
    for(const cn of [0,1]) {
      assert.equal(evaluate181(a,b,s,0,cn).f,(arithmetic[s]+1-cn)&15,`S=${s},A=${a},B=${b},Cn=${cn}`)
      assert.equal(evaluate181(a,b,s,1,cn).f,logical[s]&15)
    }
  }
  assert.equal(evaluate181(15,1,9,0,1).cn4,0)
  assert.equal(evaluate181(1,15,6,0,0).cn4,1)
})

test('八位级联比较器穷举全部 65536 对数值',()=>{
  for(let a=0;a<256;a++) for(let b=0;b<256;b++) {
    const low=simulate7485({A:a&15,B:b&15})
    const high=simulate7485({A:a>>4,B:b>>4,I_LT:low.lt,I_EQ:low.eq,I_GT:low.gt})
    assert.deepEqual([high.gt,high.eq,high.lt],[Number(a>b),Number(a===b),Number(a<b)])
  }
})

test('真实时钟接线、上升沿同时采样与异步清零',()=>{
  const board=lessons.find(l=>l.id==='counter').build()
  let runtime=initialRuntime(board)
  let high=clockEdge(board,runtime,true)
  assert.equal(high.values.get('counter:Q'),1)
  assert.equal(clockEdge(board,high.runtime,true).values.get('counter:Q'),1,'保持高电平不能重复计数')
  board.wires=board.wires.filter(w=>w.to!=='counter:CLK')
  assert.equal(tickCircuit(board,high.runtime).values.get('counter:Q'),1,'未接时钟不能计数')
  board.components.find(c=>c.id==='clear').params.value=0
  const cleared=settle(board,high.runtime)
  assert.equal(cleared.values.get('counter:Q'),0,'异步清零不依赖时钟')
  runtime=cleared.runtime
  board.components.find(c=>c.id==='clear').params.value=1
  assert.equal(settle(board,runtime).values.get('counter:Q'),0)
})

test('161 双片公共时钟级联：低片溢出当拍高片加一',()=>{
  const board=lessons.find(l=>l.id==='counter').build()
  board.components.push(makeComponent('74LS161','hi',1000,0))
  for(const [from,to] of [['clk:OUT','CLK'],['data:OUT','D'],['clear:OUT','CLR_n'],['load:OUT','LOAD_n'],['enp:OUT','ENP'],['counter:RCO','ENT']]) board.wires.push({id:`hi-${to}`,from,to:`hi:${to}`})
  let runtime=initialRuntime(board), result
  for(let n=1;n<=32;n++) {
    result=tickCircuit(board,runtime); runtime=result.runtime
    assert.equal(result.values.get('counter:Q'),n&15)
    assert.equal(result.values.get('hi:Q'),n>>4)
  }
})

test('译码器每路选择和禁用、151 全选择与反相',()=>{
  const board=lessons.find(l=>l.id==='decoder').build()
  for(let a=0;a<8;a++) {
    board.components.find(c=>c.id==='addr').params.value=a
    const result=settle(board,initialRuntime(board))
    for(let n=0;n<8;n++) assert.equal(result.values.get(`dec:Y${n}_n`),Number(a!==n))
  }
  const mux=lessons.find(l=>l.id==='selector').build()
  for(let a=0;a<8;a++) {
    mux.components.find(c=>c.id==='sel').params.value=a
    const r=settle(mux,initialRuntime(mux))
    assert.equal(r.values.get('mux:Y'),a%2); assert.equal(r.values.get('mux:W'),1-a%2)
  }
})

test('全加器八种输入的和与进位',()=>{
  const board=lessons.find(l=>l.id==='full-adder').build()
  for(let n=0;n<8;n++) {
    for(const [id,bit] of [['a',0],['b',1],['cin',2]]) board.components.find(c=>c.id===id).params.value=(n>>bit)&1
    const r=settle(board,initialRuntime(board)), count=(n&1)+((n>>1)&1)+((n>>2)&1)
    assert.equal(r.values.get('sum:IN'),count&1); assert.equal(r.values.get('cout:IN'),count>>1)
  }
})

test('RAM 的片选、写使能、输出使能与时钟',()=>{
  const board=lessons.find(l=>l.id==='ram').build(), set=(id,n)=>{board.components.find(c=>c.id===id).params.value=n}
  let runtime=initialRuntime(board)
  set('we',0); set('cs',1)
  runtime=tickCircuit(board,runtime).runtime
  assert.equal(runtime.nodes.ram.memory[3],0,'未片选不能写入')
  set('cs',0)
  runtime=settle(board,runtime).runtime
  assert.equal(runtime.nodes.ram.memory[3],0,'无时钟不能写入')
  runtime=tickCircuit(board,runtime).runtime
  assert.equal(runtime.nodes.ram.memory[3],42)
  set('we',1); set('oe',1)
  assert.equal(settle(board,runtime).values.get('ram:DOUT'),'Z')
  set('oe',0)
  assert.equal(settle(board,runtime).values.get('ram:DOUT'),42)
  assert.equal(initialRuntime(board).nodes.ram.memory[3],0,'复位恢复初始内存')
})

test('悬空输入不能当零、已知控制输入可决定门输出',()=>{
  const board={schema_version:1,components:[makeComponent('AND','gate'),makeComponent('SWITCH','a')],wires:[]}
  let result=settle(board,initialRuntime(board))
  assert.equal(result.values.get('gate:A'),'Z'); assert.equal(result.values.get('gate:Y'),'X')
  board.wires.push({id:'w',from:'a:OUT',to:'gate:A'})
  result=settle(board,initialRuntime(board)); assert.equal(result.values.get('gate:Y'),0)
  board.components[1].params.value=1
  assert.equal(settle(board,initialRuntime(board)).values.get('gate:Y'),'X')
})

test('导入边界拒绝未知器件、重复编号、越界值、坏内存与非法接线',()=>{
  const base=()=>({schema_version:1,components:[makeComponent('SWITCH','a'),makeComponent('LED','led')],wires:[]})
  assert.throws(()=>validateBoard({...base(),schema_version:2}))
  for(const mutate of [b=>b.components.push({...b.components[0]}),b=>b.components[0].type='__proto__',b=>b.components[0].x=Infinity,
    b=>b.components[0].params.value=2,b=>b.components[0].params.width=32,b=>b.components.push({...makeComponent('RAM16X8','r'),params:{words:[1]}})]) {
    const board=base(); mutate(board); assert.throws(()=>validateBoard(board))
  }
  let b=connectPins(base(),'led:IN','a:OUT','w'); assert.equal(b.wires[0].from,'a:OUT')
  assert.throws(()=>connectPins(b,'a:OUT','led:IN','w2'))
  assert.throws(()=>connectPins(b,'a:OUT','a:OUT','w3'))
  b.components[1].params.width=8; assert.throws(()=>validateBoard(b))
})

test('共享目录包含全部首批芯片和可保存的每个预设',()=>{
  for(const type of ['7400','74LS138','74LS151','74LS161','74LS194','ROM16X8','RAM16X8','7485','74181','CONTROL']) assert.ok(catalog[type])
  const fromDisk=JSON.parse(readFileSync(new URL('./digital-catalog.json',import.meta.url),'utf8'))
  assert.deepEqual(fromDisk,catalog)
})
