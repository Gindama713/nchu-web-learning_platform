import { makeComponent, initialRuntime, settle, tickCircuit, copyBoard } from './digital-circuit.js'

function builder() {
  const board = { schema_version: 1, components: [], wires: [] }
  const add = (type, id, x, y, params = {}, label = '') => {
    const comp = makeComponent(type, id, x, y, params)
    if (label) comp.label = label
    board.components.push(comp)
    return id
  }
  const wire = (from, to) => board.wires.push({ id: `w${board.wires.length + 1}`, from, to })
  const source = (id, value, width, x, y, label = id) => add('SWITCH', id, x, y, { width, value }, label)
  const lamp = (id, from, width, x, y, label = id) => { add('LED', id, x, y, { width, value: 0 }, label); wire(from, `${id}:IN`) }
  return { board, add, wire, source, lamp }
}

function gates() {
  const b = builder()
  b.source('a', 0, 1, 50, 70, '输入 A'); b.source('b', 0, 1, 50, 210, '输入 B')
  b.add('7400', 'nand', 340, 75)
  for (const [from, to] of [['a:OUT','nand:A1'],['b:OUT','nand:B1'],['a:OUT','nand:A2'],['a:OUT','nand:B2'],
    ['nand:Y1','nand:A3'],['a:OUT','nand:B3'],['nand:Y1','nand:A4'],['b:OUT','nand:B4']]) b.wire(from, to)
  b.add('7400','xor',650,190)
  b.wire('nand:Y3','xor:A1'); b.wire('nand:Y4','xor:B1')
  // 未使用的门明确接地，避免把悬空输入当作逻辑 0。
  for (const n of [2,3,4]) { b.wire('a:OUT',`xor:A${n}`); b.wire('a:OUT',`xor:B${n}`) }
  b.lamp('yn','nand:Y1',1,970,65,'与非 NAND')
  b.lamp('yi','nand:Y2',1,970,210,'反相 NOT A')
  b.lamp('yx','xor:Y1',1,970,355,'异或 A⊕B')
  return b.board
}

function adder(full) {
  const b=builder()
  b.source('a',0,1,40,60,'A'); b.source('b',0,1,40,210,'B')
  b.add('XOR','x1',330,70); b.add('AND','g1',330,250)
  for (const gate of ['x1','g1']) { b.wire('a:OUT',`${gate}:A`); b.wire('b:OUT',`${gate}:B`) }
  if (full) {
    b.source('cin',0,1,40,370,'进位 Cin')
    b.add('XOR','x2',610,60); b.add('AND','g2',610,250); b.add('OR','carry',880,250)
    for (const gate of ['x2','g2']) { b.wire('x1:Y',`${gate}:A`); b.wire('cin:OUT',`${gate}:B`) }
    b.wire('g1:Y','carry:A'); b.wire('g2:Y','carry:B')
    b.lamp('sum','x2:Y',1,1150,65,'和 SUM'); b.lamp('cout','carry:Y',1,1150,250,'进位 COUT')
  } else { b.lamp('sum','x1:Y',1,630,70,'和 SUM'); b.lamp('cout','g1:Y',1,630,250,'进位 COUT') }
  return b.board
}

function decoder() {
  const b=builder()
  b.source('addr',0,3,40,60,'地址 A[2:0]'); b.source('enable',1,1,40,210,'高有效 G1')
  b.source('low',0,1,40,370,'低有效使能')
  b.add('74LS138','dec',360,60)
  b.wire('addr:OUT','dec:A'); b.wire('enable:OUT','dec:G1')
  b.wire('low:OUT','dec:G2A_n'); b.wire('low:OUT','dec:G2B_n')
  for(let n=0;n<8;n++) b.lamp(`y${n}`,`dec:Y${n}_n`,1,680+(n%2)*250,30+Math.floor(n/2)*135,`/Y${n}`)
  return b.board
}

function selector() {
  const b=builder()
  for(let n=0;n<8;n++) b.source(`d${n}`,n%2,1,40+(n%2)*230,40+Math.floor(n/2)*145,`数据 D${n}`)
  b.add('74LS151','mux',620,60)
  for(let n=0;n<8;n++) b.wire(`d${n}:OUT`,`mux:D${n}`)
  b.source('sel',0,3,350,650,'选择 S'); b.source('disable',0,1,620,650,'/G：1 禁用')
  b.wire('sel:OUT','mux:S'); b.wire('disable:OUT','mux:G_n')
  b.lamp('y','mux:Y',1,960,70,'选中数据 Y'); b.lamp('w','mux:W',1,960,245,'反相 W')
  return b.board
}

function counter() {
  const b=builder()
  b.add('74LS161','counter',420,60); b.add('CLOCK','clk',40,60)
  b.source('data',9,4,40,210,'并行数据 D'); b.source('clear',1,1,40,370,'/CLR')
  b.source('load',1,1,40,530,'/LOAD'); b.source('enp',1,1,730,390,'ENP'); b.source('ent',1,1,730,550,'ENT')
  for(const [from,to] of [['clk:OUT','CLK'],['data:OUT','D'],['clear:OUT','CLR_n'],['load:OUT','LOAD_n'],['enp:OUT','ENP'],['ent:OUT','ENT']]) b.wire(from,`counter:${to}`)
  b.lamp('q','counter:Q',4,760,60,'计数 Q'); b.lamp('rco','counter:RCO',1,760,220,'级联进位 RCO')
  return b.board
}

function shift() {
  const b=builder()
  b.add('74LS194','shift',420,60); b.add('CLOCK','clk',40,60)
  b.source('data',10,4,40,205,'并行数据 D'); b.source('mode',3,2,40,350,'模式 S1S0')
  b.source('clear',1,1,40,495,'/CLR'); b.source('sr',1,1,750,280,'右移串行 SR'); b.source('sl',0,1,750,440,'左移串行 SL')
  for(const [from,to] of [['clk:OUT','CLK'],['data:OUT','D'],['mode:OUT','S'],['clear:OUT','CLR_n'],['sr:OUT','SR'],['sl:OUT','SL']]) b.wire(from,`shift:${to}`)
  b.lamp('q','shift:Q',4,750,60,'QD QC QB QA')
  return b.board
}

function ram() {
  const b=builder()
  b.add('RAM16X8','ram',440,60); b.add('CLOCK','clk',40,60)
  for(const [id,value,width,y,label] of [['addr',3,4,205,'地址'],['data',42,8,350,'写入数据'],['cs',0,1,495,'/CS 片选'],['we',1,1,640,'/WE 写使能'],['oe',0,1,785,'/OE 输出使能']]) b.source(id,value,width,40,y,label)
  for(const [from,to] of [['clk:OUT','CLK'],['addr:OUT','ADDR'],['data:OUT','DIN'],['cs:OUT','CS_n'],['we:OUT','WE_n'],['oe:OUT','OE_n']]) b.wire(from,`ram:${to}`)
  b.lamp('out','ram:DOUT',8,790,70,'读出数据 DOUT')
  return b.board
}

function memory() {
  const b=builder()
  b.source('addr',19,8,40,50,'地址 A[7:0]'); b.add('SPLIT8','split',320,50); b.add('SPLIT4','bank',600,50)
  b.wire('addr:OUT','split:IN'); b.wire('split:HI','bank:IN')
  b.add('74LS138','dec',900,50); b.wire('bank:LO','dec:A'); b.wire('bank:HI','dec:G2A_n')
  b.source('one',1,1,600,250,'常量 1'); b.source('zero',0,1,600,410,'常量 0')
  b.wire('one:OUT','dec:G1'); b.wire('zero:OUT','dec:G2B_n')
  b.add('ROM16X8','rom',1250,50,{words:Array.from({length:16},(_,n)=>n===3?165:n)})
  b.add('RAM16X8','ram',1250,360)
  b.add('CLOCK','clk',320,400); b.source('data',42,8,40,280,'写入数据'); b.source('we',1,1,40,470,'/WE：0 写入')
  for(const id of ['rom','ram']) { b.wire('split:LO',`${id}:ADDR`); b.wire('zero:OUT',`${id}:OE_n`) }
  b.wire('dec:Y0_n','ram:CS_n'); b.wire('dec:Y1_n','rom:CS_n')
  b.wire('data:OUT','ram:DIN'); b.wire('we:OUT','ram:WE_n'); b.wire('clk:OUT','ram:CLK')
  b.lamp('romout','rom:DATA',8,1560,50,'ROM 读数'); b.lamp('ramout','ram:DOUT',8,1560,360,'RAM 读数')
  return b.board
}

function compare() {
  const b=builder()
  b.source('a',137,8,40,50,'八位 A'); b.source('b',131,8,40,240,'八位 B')
  for(const [id,y] of [['sa',50],['sb',240]]) b.add('SPLIT8',id,320,y)
  b.wire('a:OUT','sa:IN'); b.wire('b:OUT','sb:IN')
  b.add('7485','low',650,50); b.add('7485','high',970,50)
  b.source('zero',0,1,320,440,'级联初值 0'); b.source('one',1,1,650,440,'级联初值 1')
  for(const [src,dst] of [['sa:LO','low:A'],['sb:LO','low:B'],['sa:HI','high:A'],['sb:HI','high:B'],
    ['zero:OUT','low:ILT'],['zero:OUT','low:IGT'],['one:OUT','low:IEQ'],['low:LT','high:ILT'],['low:EQ','high:IEQ'],['low:GT','high:IGT']]) b.wire(src,dst)
  for(const [n,name] of ['GT','EQ','LT'].entries()) b.lamp(name.toLowerCase(),`high:${name}`,1,1300,50+n*170,`八位 A ${name} B`)
  return b.board
}

function alu() {
  const b=builder()
  b.add('74181','alu',450,60)
  for(const [id,value,width,y,label] of [['a',9,4,50,'A'],['b',4,4,200,'B'],['s',6,4,350,'S3S2S1S0'],['m',0,1,500,'M：0 算术 / 1 逻辑'],['cn',0,1,650,'/Cn：0 注入进位']]) b.source(id,value,width,40,y,label)
  for(const [from,to] of [['a:OUT','A'],['b:OUT','B'],['s:OUT','S'],['m:OUT','M'],['cn:OUT','Cn_n']]) b.wire(from,`alu:${to}`)
  b.lamp('f','alu:F',4,800,60,'结果 F'); b.lamp('carry','alu:Cn4_n',1,800,230,'/Cn+4'); b.lamp('zero','alu:ZERO',1,800,400,'零标志')
  return b.board
}

function cpu() {
  const b=builder()
  for(const [type,id,x,y] of [['CLOCK','clk',40,50],['PC4','pc',320,50],['ROM16X8','rom',620,50],['REG8','ir',920,50],
    ['SPLIT8','split',1210,50],['EXTEND4','ext',1490,50],['CONTROL','ctrl',920,400],['ALU8','alu',1490,480],['MUX8','mux',1780,50],['REG8','acc',2070,50]]) b.add(type,id,x,y)
  b.board.components.find(c=>c.id==='rom').params.words=[0x13,0x22,0xF0,...Array(13).fill(0)]
  b.source('reset',0,1,40,240,'RESET'); b.source('en',1,1,40,430,'运行使能'); b.source('zero',0,1,320,440,'常量 0')
  for(const [from,to] of [['pc:Q','rom:ADDR'],['rom:DATA','ir:D'],['ir:Q','split:IN'],['ir:Q','ctrl:IR'],['split:LO','ext:IN'],['split:LO','pc:D'],
    ['ext:OUT','mux:A'],['ext:OUT','alu:B'],['alu:Y','mux:B'],['mux:Y','acc:D'],['acc:Q','alu:A'],['ctrl:PC_INC','pc:INC'],['ctrl:PC_LOAD','pc:LOAD'],
    ['ctrl:IR_EN','ir:EN'],['ctrl:ACC_EN','acc:EN'],['ctrl:ACC_SEL','mux:SEL'],['ctrl:ALU_OP','alu:OP'],['alu:Z','ctrl:ALU_Z'],['alu:C','ctrl:ALU_C'],
    ['en:OUT','pc:EN'],['en:OUT','ctrl:EN'],['zero:OUT','rom:CS_n'],['zero:OUT','rom:OE_n']]) b.wire(from,to)
  for(const id of ['pc','ir','acc','ctrl']) { b.wire('clk:OUT',`${id}:CLK`); b.wire('reset:OUT',`${id}:RESET`) }
  b.lamp('accout','acc:Q',8,2380,60,'累加器 ACC'); b.lamp('phase','ctrl:PHASE',2,2380,230,'0 取指 / 1 译码 / 2 执行')
  b.lamp('halt','ctrl:HALTED',1,2380,400,'停机 HALTED'); b.lamp('error','ctrl:ERROR',1,2380,570,'非法指令 ERROR')
  return b.board
}

const step=(title,body,inputs={},pulses=0,expected={},reset=false)=>({title,body,inputs,pulses,expected,reset})
export const lessons = [
  {id:'gates',title:'7400 与非、反相与异或',category:'门电路',description:'观察每一级与非门如何组成异或。',build:gates,
    steps:[step('00 输入','A=B=0，观察与非、反相和异或。',{a:0,b:0},0,{'nand:Y1':1,'nand:Y2':1,'xor:Y1':0}),step('01 输入','只改变 B，沿导线观察中间门。',{b:1},0,{'nand:Y1':1,'xor:Y1':1}),step('11 输入','两个输入都为 1 时，异或应为 0。',{a:1},0,{'nand:Y1':0,'xor:Y1':0})]},
  {id:'half-adder',title:'半加器',category:'门电路',description:'用异或求和、与门求进位。',build:()=>adder(false),steps:[step('1+1','观察 SUM=0、COUT=1。',{a:1,b:1},0,{'sum:IN':0,'cout:IN':1}),step('1+0','无进位，和为 1。',{b:0},0,{'sum:IN':1,'cout:IN':0})]},
  {id:'full-adder',title:'全加器',category:'门电路',description:'增加进位输入，组合两个半加器。',build:()=>adder(true),steps:[step('三位相加','A=B=Cin=1，结果二进制 11。',{a:1,b:1,cin:1},0,{'sum:IN':1,'cout:IN':1}),step('进位传播','只有 Cin 为 1。',{a:0,b:0},0,{'sum:IN':1,'cout:IN':0})]},
  {id:'decoder',title:'74LS138 地址译码',category:'组合逻辑',description:'低有效输出与三个使能端。',build:decoder,steps:[step('选择第 3 路','地址设为 3；/Y3 为 0，/Y0 为 1。',{addr:3},0,{'dec:Y3_n':0,'dec:Y0_n':1}),step('关闭译码','G1=0 时所有输出为 1。',{enable:0},0,Object.fromEntries(Array.from({length:8},(_,n)=>[`dec:Y${n}_n`,1])))]},
  {id:'selector',title:'74LS151 数据选择',category:'组合逻辑',description:'八路输入、三位选择与互补输出。',build:selector,steps:[step('选择 D5','D5 初值为 1，选择地址设为 5。',{sel:5},0,{'mux:Y':1,'mux:W':0}),step('修改选中数据','把 D5 改为 0，输出立即变化。',{d5:0},0,{'mux:Y':0,'mux:W':1}),step('禁止输出','/G=1 时 Y=0、W=1。',{disable:1,d5:1},0,{'mux:Y':0,'mux:W':1})]},
  {id:'counter',title:'74LS161 计数与装载',category:'时序逻辑',description:'上升沿计数、同步装载、异步清零和级联进位。',build:counter,steps:[step('数三拍','点击单拍 3 次，Q 从 0 增到 3。',{},3,{'counter:Q':3},true),step('装载 9','/LOAD=0 后点击单拍。',{load:0},1,{'counter:Q':9}),step('保持','恢复 /LOAD=1，ENP=0 后点击单拍。',{load:1,enp:0},1,{'counter:Q':9}),step('装载满值','装载 15，ENT=1 时 RCO=1。',{load:0,enp:1,data:15},1,{'counter:Q':15,'counter:RCO':1}),step('溢出回零','恢复计数，再走一拍。',{load:1},1,{'counter:Q':0,'counter:RCO':0}),step('异步清零','/CLR=0 无需时钟即可清零。',{clear:0},0,{'counter:Q':0})]},
  {id:'shift',title:'74LS194 双向移位',category:'时序逻辑',description:'四种模式、串行输入与寄存器保持。',build:shift,steps:[step('并行装载','S=3，单拍后 Q=1010。',{},1,{'shift:Q':10},true),step('向右移位','S=1，QA→QB，SR=1；单拍后 QD..QA=0101。',{mode:1},1,{'shift:Q':5}),step('向左移位','S=2，QD→QC，SL=0；单拍后 Q=0010。',{mode:2},1,{'shift:Q':2}),step('保持','S=0 时两拍后仍保持。',{mode:0},2,{'shift:Q':2}),step('清零','/CLR=0，观察立即清零。',{clear:0},0,{'shift:Q':0})]},
  {id:'ram',title:'RAM 读写与保持',category:'存储器',description:'片选、输出使能、时钟写入和地址保持。',build:ram,steps:[step('写入 42','/WE=0，点击单拍把 42 写入地址 3。',{we:0},1,{'ram:DOUT':'Z'},true),step('读回','/WE=1，读回地址 3。',{we:1},0,{'ram:DOUT':42}),step('另址写入','地址 4 写入 165。',{addr:4,data:165,we:0},1,{'ram:DOUT':'Z'}),step('原址保持','地址 3 仍为 42。',{addr:3,we:1},0,{'ram:DOUT':42}),step('取消片选','/CS=1，输出进入高阻态 Z。',{cs:1},0,{'ram:DOUT':'Z'})]},
  {id:'memory',title:'RAM / ROM 与地址译码',category:'存储器',description:'0x00—0x0F 选择 RAM，0x10—0x1F 选择 ROM，其余地址不选这两片。',build:memory,steps:[step('读取 ROM','地址 0x13（十进制 19），ROM[3]=165。',{addr:19},0,{'rom:DATA':165,'ram:DOUT':'Z'}),step('写 RAM','地址 3，写入数据 42，/WE=0 后单拍。',{addr:3,we:0},1,{'rom:DATA':'Z','ram:DOUT':'Z'}),step('读 RAM','/WE=1，读回 42。',{we:1},0,{'ram:DOUT':42}),step('未映射地址','地址 0x80 不选中 ROM 或 RAM。',{addr:128},0,{'rom:DATA':'Z','ram:DOUT':'Z'})]},
  {id:'compare',title:'7485 双片八位比较',category:'综合实验',description:'观察低位比较的三个结果如何传给高位。',build:compare,steps:[step('低位决定','137 和 131 高四位相等，由低位决定大小。',{},0,{'high:GT':1,'high:EQ':0,'high:LT':0}),step('高位决定','A=16、B=15，高位判断优先。',{a:16,b:15},0,{'high:GT':1}),step('八位相等','A=B=255。',{a:255,b:255},0,{'high:EQ':1,'high:GT':0,'high:LT':0})]},
  {id:'alu',title:'74181 完整功能表',category:'综合实验',description:'自由改变 S/M/Cn；覆盖 16 种逻辑和 32 组算术控制组合。',build:alu,steps:[step('减法','S=6、M=0、/Cn=0：9−4=5。',{},0,{'alu:F':5,'alu:Cn4_n':0}),step('加法进位','S=9、/Cn=1：15+1=16，F=0。',{a:15,b:1,s:9,cn:1},0,{'alu:F':0,'alu:Cn4_n':0}),step('异或','M=1、S=6：1010 XOR 1100=0110。',{a:10,b:12,m:1,s:6},0,{'alu:F':6}),step('与','M=1、S=11，F=1000。',{s:11},0,{'alu:F':8}),step('非 A','M=1、S=0，F=0101。',{s:0},0,{'alu:F':5})]},
  {id:'cpu',title:'CPU-EDU-8 完整数据通路',category:'综合实验',description:'PC→ROM→IR→控制器→ALU→ACC；运行 LDI 3、ADD 2、HLT。',build:cpu,steps:[step('取指','第一拍 IR=0x13、PC=1，进入译码。',{},1,{'ir:Q':19,'pc:Q':1,'ctrl:PHASE':1},true),step('装载立即数','再走译码、执行两拍，把 3 写进 ACC。',{},2,{'acc:Q':3,'ctrl:PHASE':0}),step('加法写回','再走三拍执行 ADD 2。',{},3,{'acc:Q':5,'pc:Q':2}),step('停机','再走三拍执行 HLT，ACC=5。',{},3,{'ctrl:HALTED':1,'acc:Q':5}),step('停机保持','继续两拍，PC 与 ACC 保持。',{},2,{'pc:Q':3,'acc:Q':5,'ctrl:HALTED':1})]},
]

export function loadStep(board, runtime, item) {
  const next = copyBoard(board)
  for(const [id,value] of Object.entries(item.inputs)) {
    const comp=next.components.find(c=>c.id===id)
    if(comp?.type==='SWITCH') comp.params.value=value
  }
  return { board:next, ...settle(next,item.reset?initialRuntime(next):runtime) }
}

export function exerciseStep(board, runtime, item) {
  let result=loadStep(board,runtime,item)
  for(let n=0;n<item.pulses;n++) result={board:result.board,...tickCircuit(result.board,result.runtime)}
  return result
}
