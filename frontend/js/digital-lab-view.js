import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { apiRequest, readApi } from './api.js'
import { catalog, makeComponent, portsOf, allPorts, validateBoard, connectPins,
  initialRuntime, settle, tickCircuit, copyBoard, known, pinLabel } from './digital-circuit.js'
import { lessons, loadStep } from './digital-lessons.js'
import { anchoredZoom, fitRegion } from './canvas-view.js'
import { DigitalSymbol, orthogonalWire } from './digital-symbols.js'
import { createPoller } from './polling.js'

const emptyBoard = () => ({ schema_version: 1, components: [], wires: [] })
const uid = prefix => `${prefix}-${globalThis.crypto.randomUUID()}`
const sizeOf = comp => ({ width: 220, height: Math.max(124, 96 + 26 * Math.max(
  portsOf(comp).filter(p => p.direction === 'in').length, portsOf(comp).filter(p => p.direction === 'out').length)) })
const format = (value, width = 1) => known(value) ? width === 1 ? String(value) : `0x${value.toString(16).toUpperCase().padStart(Math.ceil(width / 4), '0')}` : value ?? 'Z'

export const DigitalLabView = {
  components:{DigitalSymbol},
  props: { user: { type: Object, required: true }, courseId:{type:Number,default:0}, trainerLesson:{type:String,default:''} },
  emits:['ask','verified'],
  setup(props,{emit}) {
    const viewId=useId()
    const svgPaint=Object.fromEntries(['metal','case','led-on','led-off'].map(name=>[`--dlab-${name}`,`url(#${viewId}-${name})`]))
    const board = ref(emptyBoard()), runtime = ref(initialRuntime(board.value))
    const evaluated = ref(settle(board.value, runtime.value))
    const lessonId = ref(''), stepIndex = ref(0), selected = ref(''), selectedWire = ref(''), pending = ref('')
    const title = ref('我的数字电路'), dirty = ref(false), busy = ref(false), error = ref(''), notice = ref('')
    const projectId = ref(null), revision = ref(null), projects = ref([]), openId = ref('')
    const search = ref(''), zoom = ref(0.8), viewport = ref(null), root = ref(null), svg = ref(null), importer = ref(null)
    const running = ref(false), hz = ref(1), history = ref([]), future = ref([]), samples = ref([]), watched = ref([])
    const progress = ref({}), showLibrary = ref(true)
    const pointer = ref({ x: 0, y: 0 })
    const shareUrl = ref('')
    const mode=ref('lesson'),category=ref(''),paletteDrag=ref(null)
    const presenting=ref(false),following=ref(false),projecting=ref(false),presentationBusy=ref(false),presentationUpdated=ref('')
    let presentationRevision=0,broadcastDirty=false,localBeforeFollow=null,disposed=false
    const touches = new Map()
    let pan = null, pinch = null
    let timer = null, drag = null, initialized = false
    const draftKey = `cpu-digital-draft:v1:${props.user.id}`
    const progressKey = `cpu-digital-progress:v1:${props.user.id}`
    const lesson = computed(() => lessons.find(item => item.id === lessonId.value))
    const step = computed(() => lesson.value?.steps[stepIndex.value])
    const selectedComp = computed(() => board.value.components.find(c => c.id === selected.value))
    const memoryText=computed(()=>(selectedComp.value?.params.words??[]).map(hexByte).join(' '))
    const memoryCells=computed(()=>selectedComp.value?.params.words?.map((initial,address)=>({address,initial,current:selectedComp.value.type==='RAM16X8'?runtime.value.nodes[selected.value]?.memory?.[address]:initial}))??[])
    const hexByte=value=>Number.isInteger(value)?value.toString(16).toUpperCase().padStart(2,'0'):'??'
    function memoryByte(address,text){
      if(!/^(?:0x)?[0-9a-f]{1,2}$/i.test(text.trim())){error.value='字节请输入00—FF的十六进制值。';return}
      const words=[...selectedComp.value.params.words];words[address]=parseInt(text.replace(/^0x/i,''),16)
      changeProperty('words',words.map(hexByte).join(' '))
    }
    const pins = computed(() => allPorts(board.value))
    const positions = computed(() => new Map(board.value.components.flatMap(comp => ['in','out'].flatMap(direction =>
      portsOf(comp).filter(pin=>pin.direction===direction).map((pin,index)=>[pin.id,{x:comp.x+(direction==='out'?220:0),y:comp.y+72+index*26}])))))
    const wireInfo = computed(()=>{
      const wire=board.value.wires.find(w=>w.id===selectedWire.value)
      return wire?{...wire,width:pins.value.get(wire.from).width}:null
    })
    const bounds = computed(() => ({ width: Math.max(1100, ...board.value.components.map(c => c.x + 320)),
      height: Math.max(640, ...board.value.components.map(c => c.y + sizeOf(c).height + 100)) }))
    const sourceComponents = computed(() => board.value.components.filter(c => c.type === 'SWITCH'))
    const library = computed(() => Object.entries(catalog).filter(([type, item]) =>
      (!category.value||item.category===category.value)&&`${type} ${item.label} ${item.category}`.toLowerCase().includes(search.value.toLowerCase())))
    const groups = computed(() => ['输入与观察','门电路','组合芯片','时序芯片','存储器','教学模块','总线工具']
      .filter(group => library.value.some(([,item]) => item.category === group)))
    const lessonGroups = [...new Set(lessons.map(item => item.category))]
    const tracePins = computed(() => {
      const automatic = board.value.components.filter(c => c.type === 'CLOCK' || c.type === 'LED')
        .map(c => portsOf(c)[0].id)
      return [...new Set([...watched.value, ...automatic])].filter(id => pins.value.has(id)).slice(0, 10)
    })
    const valueOf = id => evaluated.value.values.get(id) ?? 'Z'
    const signalClass = value => value === 1 ? 'high' : value === 'X' ? 'unknown' : value === 'Z' ? 'floating' : known(value) && value > 1 ? 'bus' : 'low'
    const labelOf = id => {
      const [compId, name] = id.split(':')
      const comp = board.value.components.find(c => c.id === compId)
      return `${comp?.label ?? compId}.${pinLabel(name)}`
    }
    function remember() {
      if (!initialized||following.value||props.trainerLesson) return
      try {
        globalThis.localStorage.setItem(draftKey, JSON.stringify({ document: board.value, title: title.value,
          lessonId: lessonId.value, mode:mode.value,stepIndex: stepIndex.value, projectId: projectId.value, revision: revision.value, dirty: dirty.value }))
      } catch { error.value = '浏览器无法保存草稿，请点击导出文件或保存作品，避免关闭后丢失。' }
    }
    function record(result = evaluated.value) {
      const values = Object.fromEntries(tracePins.value.map(id => [id, result.values.get(id) ?? 'Z']))
      samples.value = [...samples.value, { values, tick: result.runtime.tick, clock: result.runtime.clock }].slice(-96)
    }
    function evaluate(recordSample = true) {
      evaluated.value = settle(board.value, runtime.value)
      runtime.value = evaluated.value.runtime
      if (recordSample) record()
    }
    function stop() {
      if (timer !== null) globalThis.clearInterval(timer)
      timer = null; running.value = false
    }
    function resetRuntime() { if(following.value)return;stop(); runtime.value = initialRuntime(board.value); samples.value = []; evaluate() }
    function checkpoint(before) { history.value = [...history.value.slice(-39), before]; future.value = []; dirty.value = true }
    function edit(next) {
      if(following.value){error.value='正在跟随老师，退出跟随后可编辑自己的电路。';return false}
      if (busy.value) return false
      try {
        const checked = validateBoard(next)
        stop(); checkpoint(copyBoard(board.value)); board.value = checked
        const fresh = initialRuntime(checked)
        runtime.value = { ...runtime.value, nodes: Object.fromEntries(checked.components.map(c => [c.id, runtime.value.nodes[c.id] ?? fresh.nodes[c.id]])) }
        pending.value = ''; error.value = ''; evaluate(); remember()
        return true
      } catch (failure) { error.value = failure.message; return false }
    }
    function confirmReplace() {
      if(following.value){error.value='先退出跟随，再切换自己的电路。';return false}
      return !dirty.value || globalThis.confirm('当前电路尚未保存到作品。确定替换吗？可先取消并保存或导出。')
    }
    function fit() {
      const nodes=board.value.components
      const x=Math.max(0,Math.min(...nodes.map(c=>c.x))-40),y=Math.max(0,Math.min(...nodes.map(c=>c.y))-40)
      const box=nodes.length?{x,y,width:Math.max(...nodes.map(c=>c.x+220))+40-x,
        height:Math.max(...nodes.map(c=>c.y+sizeOf(c).height))+40-y}:{x:0,y:0,width:600,height:420}
      applyView(fitRegion(box,viewport.value?.clientWidth??900,viewport.value?.clientHeight??600))
    }
    function applyView(view) {
      zoom.value=view.zoom
      nextTick(()=>{if(viewport.value){viewport.value.scrollLeft=view.left;viewport.value.scrollTop=view.top}})
    }
    function changeZoom(target,anchor=null) {
      const el=viewport.value
      if(!el)return
      applyView(anchoredZoom({zoom:zoom.value,left:el.scrollLeft,top:el.scrollTop},target,anchor??{x:el.clientWidth/2,y:el.clientHeight/2}))
    }
    function zoomWheel(event) {
      if(!event.ctrlKey&&!event.metaKey)return
      event.preventDefault()
      const box=viewport.value.getBoundingClientRect()
      changeZoom(zoom.value*Math.exp(-event.deltaY*.002),{x:event.clientX-box.left,y:event.clientY-box.top})
    }
    function focusComponent(id=selected.value) {
      const comp=board.value.components.find(c=>c.id===id)
      if(!comp||!viewport.value)return
      selectComp(comp)
      applyView(fitRegion({x:comp.x-35,y:comp.y-35,width:290,height:sizeOf(comp).height+70},viewport.value.clientWidth,viewport.value.clientHeight))
    }
    function focusWire() {
      if(!wireInfo.value||!viewport.value)return
      const a=portPosition(wireInfo.value.from),b=portPosition(wireInfo.value.to)
      applyView(fitRegion({x:Math.min(a.x,b.x)-50,y:Math.min(a.y,b.y)-60,width:Math.abs(a.x-b.x)+100,height:Math.abs(a.y-b.y)+120},viewport.value.clientWidth,viewport.value.clientHeight))
    }
    function pointerTrack(event) {
      if(event.pointerType!=='touch')return
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY})
      if(touches.size===2){
        for(const id of touches.keys())svg.value.setPointerCapture(id)
        dragEnd();pan=null
        const [a,b]=[...touches.values()],rect=viewport.value.getBoundingClientRect()
        pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),zoom:zoom.value,left:viewport.value.scrollLeft,top:viewport.value.scrollTop,
          x:(a.x+b.x)/2-rect.left,y:(a.y+b.y)/2-rect.top}
      }
    }
    function panStart(event) {
      if(event.button!==0||pinch||pending.value||event.target.closest('.dlab-node,.dlab-wire'))return
      pan={x:event.clientX,y:event.clientY,left:viewport.value.scrollLeft,top:viewport.value.scrollTop}
      svg.value.setPointerCapture(event.pointerId)
    }
    function pointerMove(event) {
      if(touches.has(event.pointerId))touches.set(event.pointerId,{x:event.clientX,y:event.clientY})
      if(pinch&&touches.size>=2){
        const [a,b]=[...touches.values()],rect=viewport.value.getBoundingClientRect()
        const center={x:(a.x+b.x)/2-rect.left,y:(a.y+b.y)/2-rect.top}
        const next=anchoredZoom(pinch,pinch.zoom*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.distance),{x:pinch.x,y:pinch.y})
        next.left=Math.max(0,next.left+pinch.x-center.x);next.top=Math.max(0,next.top+pinch.y-center.y);applyView(next)
      } else if(pan){viewport.value.scrollLeft=pan.left+pan.x-event.clientX;viewport.value.scrollTop=pan.top+pan.y-event.clientY}
      else dragMove(event)
    }
    function pointerEnd(event) {touches.delete(event.pointerId);if(touches.size<2)pinch=null;pan=null;dragEnd()}
    async function copyLink() {
      if(!lesson.value)return
      const url=new globalThis.URL(globalThis.location.href);url.hash=new globalThis.URLSearchParams({lab:lesson.value.id}).toString()
      shareUrl.value=url.href
      try{await globalThis.navigator.clipboard.writeText(url.href);notice.value='实验链接已复制，登录后可直达这个实验；不包含个人作品。'}
      catch{notice.value='请从下方链接框手动复制实验地址。'}
    }
    function openHash() {
      const id=new globalThis.URLSearchParams(globalThis.location.hash.slice(1)).get('lab')
      const target=lessons.find(item=>item.id===id)
      if(target&&target.id!==lessonId.value)openLesson(target)
      else if(id==='free')freeMode()
    }
    function askAssistant() {
      emit('ask',{question:'请解释当前实验，并检查当前电路接线。',lab_context:{lesson_id:lessonId.value,
        document:validateBoard(board.value),...(selected.value?{selected_component_id:selected.value}:{})}})
    }
    function install(document, name, { id = null, version = null, lessonKey = '', isDirty = false } = {}) {
      board.value = validateBoard(document); title.value = name; projectId.value = id; revision.value = version
      lessonId.value = lessonKey; stepIndex.value = 0; selected.value = ''; selectedWire.value = ''; pending.value = ''
      history.value = []; future.value = []; watched.value = []; dirty.value = isDirty
      resetRuntime(); remember(); nextTick(fit)
    }
    function openLesson(item) {
      if (busy.value) return
      if (!confirmReplace()) return
      mode.value='lesson'
      install(item.build(), item.title, { lessonKey: item.id })
      notice.value = '模板已载入。按学习步骤改变输入、单拍运行并验证，也可以继续自由修改。'
    }
    function freeMode() { if (busy.value) return;mode.value='free';remember();notice.value='自由搭建：从器件库拖入画布，松手的位置就是器件的位置。当前电路已保留。' }
    function courseMode(){mode.value='lesson';remember()}
    function newBoard() {
      if (busy.value) return
      if (!confirmReplace()) return
      mode.value='free';install(emptyBoard(), '我的数字电路'); notice.value = '将左侧器件拖到画布中，松手放置；先点一个输出端口，再点输入端口接线。'
    }
    function add(type,position=null) {
      const x = Math.round((position?.x??((viewport.value?.scrollLeft??0)/zoom.value+80+board.value.components.length%5*280))/10)*10
      const y = Math.round((position?.y??((viewport.value?.scrollTop??0)/zoom.value+80+Math.floor(board.value.components.length/5)*420))/10)*10
      const comp = makeComponent(type, uid('n'), Math.min(x, 12000), Math.min(y, 12000))
      if (edit({ ...board.value, components: [...board.value.components, comp] })) { selected.value = comp.id; notice.value = `已添加 ${catalog[type].label}，拖动标题移动；点击端口连接。` }
    }
    function paletteStart(event,type){
      if(event.button!==0||busy.value||following.value)return
      paletteDrag.value={type,id:event.pointerId,startX:event.clientX,startY:event.clientY,x:event.clientX,y:event.clientY,moved:false,inside:false}
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    function paletteMove(event){
      const current=paletteDrag.value
      if(!current||current.id!==event.pointerId)return
      const rect=viewport.value.getBoundingClientRect()
      current.x=event.clientX;current.y=event.clientY
      current.moved||=Math.hypot(current.x-current.startX,current.y-current.startY)>5
      current.inside=current.x>=rect.left&&current.x<=rect.right&&current.y>=rect.top&&current.y<=rect.bottom
      if(current.moved&&event.clientY>globalThis.innerHeight-35)globalThis.scrollBy(0,18)
      if(current.moved&&event.clientY<35)globalThis.scrollBy(0,-18)
    }
    function paletteEnd(event){
      const current=paletteDrag.value
      if(!current||current.id!==event.pointerId)return
      paletteMove(event);paletteDrag.value=null
      if(event.type==='pointercancel')return
      if(current.moved&&current.inside){const point=coordinate(event);add(current.type,{x:Math.max(0,point.x-110),y:Math.max(0,point.y-70)})}
      else notice.value=current.moved?'未放置：请把器件拖到方格画布内松手。':'将器件拖到画布放置；键盘可用 Enter 添加。'
    }
    function selectComp(comp) { selected.value = comp.id; selectedWire.value = '' }
    function portPosition(id) {
      return positions.value.get(id)??{x:0,y:0}
    }
    function wirePath(wire) {
      return orthogonalWire(portPosition(wire.from),portPosition(wire.to))
    }
    function pinClick(id) {
      if(following.value)return
      error.value = ''
      if (pending.value === id) { pending.value = ''; return }
      if (!pending.value) { pending.value = id; notice.value = `已选 ${labelOf(id)}，再点另一端口；Esc 取消。`; return }
      try {
        const next = connectPins(board.value, pending.value, id, uid('w'))
        if (edit(next)) notice.value = '导线已连接，信号已更新。'
      } catch (failure) { error.value = failure.message }
    }
    function remove() {
      if(following.value)return
      if (selectedWire.value) {
        edit({ ...board.value, wires: board.value.wires.filter(w => w.id !== selectedWire.value) }); selectedWire.value = ''
      } else if (selected.value) {
        const id = selected.value
        edit({ ...board.value, components: board.value.components.filter(c => c.id !== id), wires: board.value.wires.filter(w => !w.from.startsWith(`${id}:`) && !w.to.startsWith(`${id}:`)) })
        selected.value = ''
      }
    }
    function undo(redo = false) {
      if(following.value)return
      const from = redo ? future : history, to = redo ? history : future
      if (!from.value.length) return
      to.value = [...to.value, copyBoard(board.value)]
      board.value = from.value.at(-1); from.value = from.value.slice(0, -1)
      selected.value = ''; selectedWire.value = ''; pending.value = ''; dirty.value = true
      resetRuntime(); remember(); notice.value = '已恢复电路设计，模拟状态已复位。'
    }
    function setSource(id, raw) {
      const next = copyBoard(board.value), comp = next.components.find(c => c.id === id)
      const text = String(raw).trim(), value = /^0x[0-9a-f]+$/i.test(text) ? Number.parseInt(text.slice(2),16) : /^\d+$/.test(text) ? Number(text) : NaN
      if (!known(value) || value < 0 || value >= 2 ** comp.params.width) { error.value = `请输入 0—${2 ** comp.params.width - 1} 的整数（可用 0x 十六进制）。`; return }
      comp.params.value = value; edit(next)
    }
    function changeProperty(key, value) {
      const next = copyBoard(board.value), comp = next.components.find(c => c.id === selected.value)
      if (!comp) return
      if (key === 'label') comp.label = value.trim()
      if (key === 'width') { comp.params.width = Number(value); comp.params.value &= (1 << comp.params.width) - 1 }
      if (key === 'value') { setSource(comp.id, value); return }
      if (key === 'words') {
        const words = value.trim().split(/[\s,]+/)
        if (words.length !== 16 || words.some(v => !/^(?:0x)?[0-9a-f]{1,2}$/i.test(v))) { error.value = '请输入 16 个十六进制字节，用空格或逗号分隔。'; return }
        comp.params.words = words.map(v => Number.parseInt(v.replace(/^0x/i,''),16))
      }
      if (edit(next)) { if (key === 'words') resetRuntime(); selectComp(board.value.components.find(c => c.id === comp.id)) }
    }
    function coordinate(event) {
      const point = svg.value.createSVGPoint(); point.x = event.clientX; point.y = event.clientY
      return point.matrixTransform(svg.value.getScreenCTM().inverse())
    }
    function dragStart(event, comp) {
      if (event.button !== 0 || busy.value || pinch||following.value) return
      stop(); selectComp(comp)
      const pos = coordinate(event)
      drag = { id: comp.id, dx: pos.x - comp.x, dy: pos.y - comp.y, before: copyBoard(board.value) }
      svg.value.setPointerCapture(event.pointerId)
    }
    function dragMove(event) {
      const pos = coordinate(event); pointer.value = { x: pos.x, y: pos.y }
      if (!drag) return
      const comp = board.value.components.find(c => c.id === drag.id)
      comp.x = Math.max(0, Math.min(12000, Math.round((pos.x - drag.dx) / 10) * 10))
      comp.y = Math.max(0, Math.min(12000, Math.round((pos.y - drag.dy) / 10) * 10))
    }
    function dragEnd() {
      if (drag && JSON.stringify(drag.before) !== JSON.stringify(board.value)) { checkpoint(drag.before); remember() }
      drag = null
    }
    function keydown(event) {
      const tag = event.target?.tagName?.toUpperCase()
      if (['INPUT','TEXTAREA','SELECT'].includes(tag)) return
      if (event.key === 'Escape') { pending.value = ''; return }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(event.shiftKey); return }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); return }
      const movement = { ArrowLeft:[-20,0], ArrowRight:[20,0], ArrowUp:[0,-20], ArrowDown:[0,20] }[event.key]
      if (movement && selected.value) {
        event.preventDefault()
        const next = copyBoard(board.value), comp = next.components.find(c=>c.id===selected.value)
        if (!comp) return
        comp.x = Math.max(0,Math.min(12000,comp.x+movement[0])); comp.y = Math.max(0,Math.min(12000,comp.y+movement[1])); edit(next)
      }
    }
    function pulse() {
      if(following.value)return
      const result = tickCircuit(board.value, runtime.value)
      for (const sample of result.samples) record(sample)
      runtime.value = result.runtime; evaluated.value = result
      if (!result.stable || board.value.components.some(c => c.type === 'CONTROL' && (runtime.value.nodes[c.id].halted || runtime.value.nodes[c.id].error))) stop()
    }
    function run() {
      if(following.value)return
      if (running.value) { stop(); return }
      if (!board.value.components.some(c => c.type === 'CLOCK')) { error.value = '先添加时钟，并将 OUT 接到器件 CLK。'; return }
      running.value = true; timer = globalThis.setInterval(pulse, 1000 / Number(hz.value))
    }
    function chooseStep(index) {
      if (busy.value||following.value) return
      stepIndex.value = index
      const result = loadStep(board.value, runtime.value, step.value)
      if (edit(result.board)) {
        runtime.value = result.runtime; evaluated.value = result; samples.value = []; record(result)
        notice.value = `已载入条件：${step.value.body}${step.value.pulses ? `需要 ${step.value.pulses} 拍。` : ''}`
      }
    }
    function verify() {
      if (!step.value||following.value) return
      const details = Object.entries(step.value.expected).map(([id,want]) => ({ id,want,actual:valueOf(id) }))
      const failures = details.filter(item => item.actual !== item.want)
      emit('verified',{lessonId:lessonId.value,stepIndex:stepIndex.value,passed:failures.length===0,details,tick:runtime.value.tick})
      if (failures.length) { error.value = failures.map(v=>`${labelOf(v.id)}：期望 ${v.want}，实际 ${v.actual}`).join('；'); return }
      error.value = ''; notice.value = `验证通过：${details.map(v=>`${labelOf(v.id)}=${v.actual}`).join('，')}。`
      const completed = new Set(Array.isArray(progress.value[lessonId.value])?progress.value[lessonId.value]:[]); completed.add(stepIndex.value)
      progress.value = { ...progress.value, [lessonId.value]: [...completed] }
      try { if(!props.trainerLesson)globalThis.localStorage.setItem(progressKey,JSON.stringify(progress.value)) } catch { error.value = '验证通过，但浏览器无法保存学习进度。' }
    }
    async function authenticatedWrite(path, method, data) {
      const session = await readApi('/api/v1/auth/session')
      if (session.user?.id !== props.user.id || !session.csrf_token) throw new Error('登录状态已变化，请重新登录；当前电路仍可导出。')
      return apiRequest(path,method,data,session.csrf_token)
    }
    const presentationPath=()=>`/api/v1/courses/${props.courseId}/digital-presentation`
    function displayFrame(){
      return {title:title.value,mode:mode.value,lesson_id:lessonId.value,step:stepIndex.value,document:copyBoard(board.value),tick:runtime.value.tick,clock:runtime.value.clock,
        values:Object.fromEntries([...pins.value.keys()].map(id=>[id,valueOf(id)])),
        memories:Object.fromEntries(board.value.components.filter(c=>c.type==='RAM16X8').map(c=>[c.id,[...runtime.value.nodes[c.id].memory]]))}
    }
    function applyFrame(frame){
      const document=validateBoard(frame.document),state=initialRuntime(document)
      state.tick=frame.tick;state.clock=frame.clock
      for(const [id,memory] of Object.entries(frame.memories))state.nodes[id].memory=[...memory]
      board.value=document;runtime.value=state;evaluated.value={values:new Map(Object.entries(frame.values)),runtime:state,warnings:[],stable:true}
      title.value=frame.title;mode.value=frame.mode;lessonId.value=frame.lesson_id;stepIndex.value=Math.min(frame.step,(lesson.value?.steps.length??1)-1)
      if(!document.components.some(c=>c.id===selected.value))selected.value=''
      record()
    }
    const publisher=createPoller(async()=>{
      if(!broadcastDirty)return false
      broadcastDirty=false
      try{
        const value=await authenticatedWrite(presentationPath(),'PUT',{revision:presentationRevision,active:true,frame:displayFrame()})
        if(!presenting.value||disposed)return false
        presentationRevision=value.revision;presentationUpdated.value=value.updated_at;return true
      }catch(failure){broadcastDirty=true;throw failure}
    },{base:1000,max:2000,active:()=>presenting.value&&!disposed,
      onError:(failure,paused)=>{error.value=paused?'展示同步已暂停，请结束后重新开始：'+failure.message:failure.message}})
    const follower=createPoller(async signal=>{
      const course=props.courseId
      const value=await readApi(presentationPath()+`?after_revision=${presentationRevision}`,undefined,{signal})
      if(signal.aborted||disposed||props.courseId!==course||!following.value)return false
      if(!value.active){stopFollowing();notice.value='老师已结束展示，已恢复你的电路。';return false}
      if(value.unchanged)return false
      presentationRevision=value.revision;presentationUpdated.value=value.updated_at;applyFrame(value.frame);return true
    },{base:3000,max:12000,active:()=>following.value&&!disposed,
      onError:(failure,paused)=>{error.value=paused?'跟随更新已暂停，退出后可重新跟随：'+failure.message:failure.message}})
    watch([board,runtime,title,mode,stepIndex],()=>{if(presenting.value)broadcastDirty=true},{deep:true})
    async function startPresentation(){
      if(!props.courseId||props.user.role!=='teacher'||presentationBusy.value||busy.value)return
      presentationBusy.value=true;error.value=''
      try{
        const course=props.courseId,path=presentationPath(),old=await readApi(path)
        if(disposed||props.courseId!==course)return
        if(old.active&&!globalThis.confirm('本课程已有展示，确定用当前电路接替吗？'))return
        const value=await authenticatedWrite(path,'PUT',{revision:old.revision,active:true,frame:displayFrame()})
        if(disposed||props.courseId!==course)return
        presentationRevision=value.revision;presentationUpdated.value=value.updated_at;presenting.value=true;broadcastDirty=false
        publisher.start();nextTick(fit);notice.value='教师展示已开始，学生可点击“跟随老师”。输入、接线、单拍与运行状态会同步。'
      }catch(failure){error.value=failure.message}finally{presentationBusy.value=false}
    }
    async function endPresentation(){
      if(presentationBusy.value)return
      presenting.value=false;projecting.value=false;publisher.stop();presentationBusy.value=true;error.value=''
      try{
        for(let attempt=0;attempt<2;attempt++){
          const old=await readApi(presentationPath())
          if(!old.active)break
          try{await authenticatedWrite(presentationPath(),'PUT',{revision:old.revision,active:false});break}
          catch(failure){if(failure.code!=='REVISION_CONFLICT'||attempt===1)throw failure}
        }
        notice.value='教师展示已结束，学生将恢复自己的电路。'
      }catch(failure){error.value='结束展示失败，请再次结束：'+failure.message;presenting.value=true}
      finally{presentationBusy.value=false}
    }
    async function followTeacher(){
      if(!props.courseId||presentationBusy.value||busy.value)return
      presentationBusy.value=true;error.value=''
      try{
        const course=props.courseId,value=await readApi(presentationPath())
        if(disposed||props.courseId!==course)return
        if(!value.active){notice.value='本课程暂无教师展示，请老师点击“开始教师展示”。';return}
        stop();pending.value='';selectedWire.value='';localBeforeFollow={board:copyBoard(board.value),runtime:JSON.parse(JSON.stringify(runtime.value)),title:title.value,lessonId:lessonId.value,step:stepIndex.value,mode:mode.value,dirty:dirty.value}
        following.value=true;presentationRevision=value.revision;presentationUpdated.value=value.updated_at
        applyFrame(value.frame);follower.start();nextTick(fit);notice.value='正在只读跟随老师；你原来的电路已暂存，退出后恢复。'
      }catch(failure){error.value=failure.message}finally{presentationBusy.value=false}
    }
    function stopFollowing(copyTeacher=false){
      if(!following.value)return
      const shared=copyTeacher?copyBoard(board.value):null,sharedTitle=title.value
      follower.stop();following.value=false
      if(localBeforeFollow){const saved=localBeforeFollow;board.value=saved.board;runtime.value=saved.runtime;title.value=saved.title;lessonId.value=saved.lessonId;stepIndex.value=saved.step;mode.value=saved.mode;dirty.value=saved.dirty;evaluate()}
      localBeforeFollow=null;selected.value='';selectedWire.value='';samples.value=[]
      if(shared){mode.value='free';install(shared,sharedTitle+'（我的副本）',{isDirty:true})}
      else{remember();nextTick(fit)}
    }
    watch(()=>props.courseId,()=>{presenting.value=false;projecting.value=false;publisher.stop();stopFollowing()})
    async function loadProjects() { projects.value = await readApi('/api/v1/circuit-projects') }
    async function save(asNew = false) {
      if (busy.value||following.value) return
      busy.value = true; error.value = ''; stop()
      try {
        const doc = validateBoard(board.value), savedTitle = title.value, updating = projectId.value && !asNew
        const value = await authenticatedWrite(`/api/v1/circuit-projects${updating ? `/${projectId.value}` : ''}`, updating ? 'PUT' : 'POST',
          { title: savedTitle, document: doc, ...(updating ? { revision: revision.value } : {}) })
        projectId.value = value.id; revision.value = value.revision; dirty.value = title.value !== savedTitle
        await loadProjects(); openId.value = String(value.id); remember()
        notice.value = '作品已保存到账号：电路、输入和初始存储内容均已保存；重开后从复位态运行。'
      } catch (failure) { error.value = `${failure.message}。当前电路保留在画布，可导出文件。` }
      finally { busy.value = false }
    }
    async function openProject() {
      if (!openId.value || busy.value || !confirmReplace()) return
      busy.value = true; error.value = ''
      try {
        const value = await readApi(`/api/v1/circuit-projects/${openId.value}`)
        install(value.document,value.title,{id:value.id,version:value.revision})
        notice.value = '已打开作品，模拟状态已复位。'
      } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    async function deleteProject() {
      const item = projects.value.find(p=>String(p.id)===openId.value)
      if (!item || busy.value || following.value || !globalThis.confirm(`删除账号作品「${item.title}」？当前画布会保留。`)) return
      busy.value = true; error.value = ''
      try {
        await authenticatedWrite(`/api/v1/circuit-projects/${item.id}`,'DELETE',{revision:item.revision})
        if (projectId.value === item.id) { projectId.value = null; revision.value = null; dirty.value = true; remember() }
        openId.value = ''; await loadProjects(); notice.value = '账号作品已删除，画布保留，可另存。'
      } catch (failure) { error.value = failure.message }
      finally { busy.value = false }
    }
    function exportFile() {
      const document = validateBoard(board.value)
      const blob = new globalThis.Blob([JSON.stringify({format:'cpu-digital-circuit',version:1,title:title.value,document},null,2)],{type:'application/json'})
      const url = globalThis.URL.createObjectURL(blob), anchor = globalThis.document.createElement('a')
      anchor.href = url; anchor.download = `${title.value.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g,'_') || 'circuit'}.json`
      anchor.click(); globalThis.setTimeout(()=>globalThis.URL.revokeObjectURL(url),1000)
      notice.value = '电路文件已导出，可以导入继续学习。'
    }
    async function importFile(event) {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file || busy.value) return
      try {
        if (file.size > 256 * 1024) throw new Error('文件不得超过 256 KiB')
        const data = JSON.parse(await file.text())
        const doc = validateBoard(data.document ?? data)
        if (!confirmReplace()) return
        install(doc, typeof data.title === 'string' ? data.title.slice(0,80) : '导入的电路', {isDirty:true})
        notice.value = '电路已导入并校验，可以保存到自己的账号。'
      } catch (failure) { error.value = `导入失败：${failure.message}；原电路未改变。` }
    }
    async function fullscreen() {
      try { if (globalThis.document.fullscreenElement) await globalThis.document.exitFullscreen(); else await root.value.requestFullscreen() }
      catch { error.value = '当前浏览器无法进入全屏，可用适应画布和缩放按钮。' }
    }
    function watchPin(id) { watched.value = [id,...watched.value.filter(p=>p!==id)].slice(0,10); samples.value = []; record(); notice.value = `${labelOf(id)} 已加入波形。` }
    function wavePath(id,index) {
      const y = index * 38 + 40
      return samples.value.map((sample,n)=>{
        const value = sample.values[id], level = value === 1 ? y-14 : value === 0 ? y : y-7
        return `${n===0?'M':'H'}${160+n*22}${n===0?',':' V'}${level} H${182+n*22}`
      }).join(' ')
    }
    function unload(event) { if (dirty.value) { event.preventDefault(); event.returnValue = '' } }
    watch(title,()=>{ if (initialized&&!following.value) { dirty.value=true; remember() } },{flush:'sync'})
    onMounted(async()=>{
      if(props.trainerLesson){
        const item=lessons.find(item=>item.id===props.trainerLesson)
        if(!item){error.value='未找到实验定义。';return}
        install(item.build(),item.title,{lessonKey:item.id})
        initialized=true;showLibrary.value=false;chooseStep(0);dirty.value=false
        return
      }
      try {
        const savedProgress=JSON.parse(globalThis.localStorage.getItem(progressKey) ?? '{}')
        if (savedProgress && typeof savedProgress==='object' && !Array.isArray(savedProgress)) progress.value=savedProgress
        const saved=JSON.parse(globalThis.localStorage.getItem(draftKey) ?? 'null')
        if (saved) {
          install(saved.document,typeof saved.title==='string'?saved.title.slice(0,80):'我的数字电路',
            {id:saved.projectId,version:saved.revision,lessonKey:saved.lessonId,isDirty:saved.dirty===true})
          stepIndex.value=Number.isInteger(saved.stepIndex)?Math.max(0,Math.min(saved.stepIndex,(lesson.value?.steps.length??1)-1)):0
          mode.value=saved.mode==='free'?'free':'lesson'
          notice.value='已恢复本浏览器草稿；模拟从复位态开始。'
        } else install(lessons[0].build(),lessons[0].title,{lessonKey:lessons[0].id})
      } catch { install(emptyBoard(),'我的数字电路'); error.value='本地草稿无法读取，未覆盖原草稿。可导入备份文件。' }
      initialized=true
      openHash()
      globalThis.addEventListener('hashchange',openHash)
      if (globalThis.matchMedia?.('(max-width:620px)').matches) showLibrary.value=false
      globalThis.addEventListener('beforeunload',unload)
      try { await loadProjects() } catch { notice.value += ' 暂时无法读取账号作品，仍可搭建和导出。' }
    })
    onUnmounted(()=>{disposed=true;publisher.stop();follower.stop();stopFollowing();stop(); remember(); globalThis.removeEventListener('beforeunload',unload);globalThis.removeEventListener('hashchange',openHash) })
    return { viewId,svgPaint,board,runtime,evaluated,lessonId,lesson,stepIndex,step,selected,selectedComp,selectedWire,pending,title,dirty,busy,error,notice,
      projectId,revision,projects,openId,search,zoom,viewport,root,svg,importer,running,hz,history,future,samples,progress,showLibrary,memoryText,pointer,
      nextFit:()=>nextTick(fit),shareUrl,wireInfo,changeZoom,zoomWheel,focusComponent,focusWire,pointerTrack,panStart,pointerMove,pointerEnd,copyLink,askAssistant,
      mode,category,paletteDrag,paletteStart,paletteMove,paletteEnd,courseMode,selectLesson:id=>{const item=lessons.find(l=>l.id===id);if(item)openLesson(item)},
      memoryCells,memoryByte,hexByte,
      presenting,following,projecting,presentationBusy,presentationUpdated,startPresentation,endPresentation,followTeacher,stopFollowing,
      pendingPath:()=>orthogonalWire(portPosition(pending.value),pointer.value),
      library,groups,lessons,lessonGroups,bounds,sourceComponents,tracePins,pins,catalog,sizeOf,portsOf,pinLabel,format,valueOf,signalClass,labelOf,
      openLesson,freeMode,newBoard,add,selectComp,portPosition,wirePath,pinClick,remove,undo,setSource,changeProperty,dragStart,dragMove,dragEnd,keydown,
      pulse,run,stop,resetRuntime,fit,chooseStep,verify,save,openProject,deleteProject,exportFile,importFile,fullscreen,watchPin,wavePath,
      clearWave:()=>{samples.value=[];record()}, valueChanged:()=>{dirty.value=true;remember()},
    }
  },
  template: `
  <section class="dlab" :class="{presenting,following,projecting,trainer:!!trainerLesson}" :style="svgPaint" ref="root" aria-label="数字电路实验室" @keydown="keydown">
    <header v-if="trainerLesson" class="clab-trainer-head"><div><p class="clab-eyebrow">DIGITAL LOGIC TRAINER · 扩展实验</p><h2>{{title}}</h2><p>实体器件教学模型 · 自由接线 · 时钟与存储器 · 本地验算</p></div><button type="button" class="secondary" @click="mode==='lesson'?freeMode():courseMode()">{{mode==='lesson'?'自由修改':'返回步骤'}}</button></header>
    <template v-else>
    <header class="dlab-header">
      <div><p class="dlab-kicker">DIGITAL LOGIC LAB</p><h2>数字电路实验室<span class="dlab-live-badge"><i></i>交互实验台</span></h2><p>从一盏灯到一台 CPU，亲手连接、运行与探索。</p></div>
      <div class="dlab-header-actions"><div class="dlab-mode" role="group" aria-label="实验模式"><button type="button" :disabled="following" :class="{active:mode==='lesson'}" :aria-pressed="mode==='lesson'" @click="courseMode">实验课程</button>
        <button type="button" :disabled="following" :class="{active:mode==='free'}" :aria-pressed="mode==='free'" @click="freeMode">自由搭建</button></div><button type="button" :disabled="!lesson" class="secondary" @click="copyLink">复制实验链接</button></div>
    </header>
    <div class="dlab-navigation"><nav v-if="mode==='lesson'" class="dlab-course-picker" aria-label="实验课程目录"><label>实验课程<select aria-label="实验课程" :value="lessonId" @change="selectLesson($event.target.value);$event.target.value=lessonId"><option value="" disabled>选择实验</option><optgroup v-for="group in lessonGroups" :key="group" :label="group"><option v-for="item in lessons.filter(l=>l.category===group)" :key="item.id" :value="item.id">{{item.title}}</option></optgroup></select></label><span v-if="lesson">{{stepIndex+1}} / {{lesson.steps.length}} 步</span></nav>
    <div class="dlab-memory-shortcuts"><span class="dlab-section-index">16 × 8</span><strong>存储器实验</strong><button type="button" class="secondary" @click="selectLesson('ram')">RAM 读写与保持</button><button type="button" class="secondary" @click="selectLesson('memory')">RAM / ROM 与地址译码</button></div></div>
    <div class="dlab-presentation"><span class="dlab-broadcast-mark" aria-hidden="true">◉</span><strong>{{following?'正在跟随老师 · 只读':presenting?'教师正在展示当前电路':'课堂展示'}}</strong><template v-if="user.role==='teacher'"><button type="button" :disabled="!courseId||presentationBusy||busy" @click="presenting?endPresentation():startPresentation()">{{presenting?'结束教师展示':'开始教师展示'}}</button><button v-if="presenting" type="button" class="secondary" @click="projecting=!projecting;nextFit()">{{projecting?'返回编辑布局':'投屏布局'}}</button><button v-if="presenting" type="button" class="secondary" @click="fullscreen">全屏投屏</button></template><template v-else><button v-if="!following" type="button" :disabled="!courseId||presentationBusy||busy" @click="followTeacher">跟随老师</button><button v-else type="button" @click="stopFollowing()">退出跟随</button><button v-if="following" type="button" class="secondary" @click="stopFollowing(true)">复制老师电路到我的画布</button></template><small>{{courseId?'本课学生可跟随；仅同步展示，不计入成绩。':'先选择课程，即可展示或跟随。'}}<span v-if="presentationUpdated"> · 更新于 {{new Date(presentationUpdated).toLocaleTimeString()}}</span></small></div>
    <div v-if="paletteDrag?.moved" class="dlab-drag-preview" :class="{inside:paletteDrag.inside}" :style="{left:paletteDrag.x+'px',top:paletteDrag.y+'px'}"><svg viewBox="0 0 220 155"><DigitalSymbol :type="paletteDrag.type" :height="150" preview /></svg><span>{{paletteDrag.inside?'松开放置':catalog[paletteDrag.type].label+' · 拖入画布'}}</span></div>
    <fieldset class="dlab-project" :disabled="following">
      <label class="dlab-title">作品名称<input aria-label="电路作品名称" maxlength="80" v-model="title"></label>
      <span class="dlab-save-state">{{dirty?'有未保存的修改':projectId?'已保存到账号':'浏览器草稿'}} · {{board.components.length}} 个器件</span>
      <button type="button" :disabled="busy" @click="save(false)">保存作品</button><details class="dlab-project-more"><summary>作品与文件</summary><div class="dlab-project-menu"><button type="button" class="secondary" :disabled="busy" @click="save(true)">另存为</button>
      <button type="button" class="secondary" @click="exportFile">导出文件</button><button type="button" class="secondary" @click="importer.click()">导入文件</button>
      <input ref="importer" type="file" accept=".json,application/json" class="dlab-file" aria-label="导入电路 JSON" @change="importFile">
      <label class="dlab-open">账号作品<select v-model="openId" aria-label="已保存的电路作品"><option value="">选择作品</option><option v-for="p in projects" :key="p.id" :value="String(p.id)">{{p.title}} · v{{p.revision}}</option></select></label>
      <button type="button" class="secondary" :disabled="!openId||busy" @click="openProject">打开作品</button><button type="button" class="secondary" :disabled="!openId||busy" @click="deleteProject">删除作品</button></div></details>
    </fieldset>
    </template>
    <div v-if="error" class="dlab-message error" role="alert">{{error}}</div>
    <p v-if="notice" class="dlab-message" role="status" aria-live="polite">{{notice}}</p>
    <label v-if="shareUrl" class="dlab-share">实验直达链接<input aria-label="实验直达链接" :value="shareUrl" readonly @focus="$event.target.select()"></label>
    <div v-if="lesson&&mode==='lesson'" class="dlab-journey"><div><span class="dlab-kicker">本次实验</span><strong>{{lesson.title}}</strong><small>{{stepIndex+1}} / {{lesson.steps.length}}</small></div><progress :value="stepIndex+1" :max="lesson.steps.length" aria-label="当前实验步骤"></progress><ol><li v-for="(item,index) in lesson.steps" :key="index" :class="{current:index===stepIndex,passed:Array.isArray(progress[lessonId])&&progress[lessonId].includes(index)}"><span>{{String(index+1).padStart(2,'0')}}</span>{{item.title}}</li></ol></div><div class="dlab-workspace">
      <aside class="dlab-library" :class="{collapsed:!showLibrary}" aria-label="器件库">
        <button type="button" class="dlab-library-toggle secondary" @click="showLibrary=!showLibrary">{{showLibrary?'收起器件库':'展开器件库'}}</button>
        <template v-if="showLibrary"><h3>器件库 <small>拖入画布</small></h3><input v-model="search" type="search" aria-label="搜索器件" placeholder="搜索芯片、门电路…"><select v-model="category" aria-label="器件分类"><option value="">全部器件</option><option v-for="group in ['输入与观察','门电路','组合芯片','时序芯片','存储器','教学模块','总线工具']" :key="group" :value="group">{{group}}</option></select>
          <div v-for="group in groups" :key="group" class="dlab-library-group"><h4>{{group}}</h4>
            <div class="dlab-parts"><button v-for="[type,item] in library.filter(([,v])=>v.category===group)" :key="type" type="button" :data-part="type" @pointerdown="paletteStart($event,type)" @pointermove="paletteMove" @pointerup="paletteEnd" @pointercancel="paletteEnd" @keydown.enter.prevent="add(type)" @keydown.space.prevent="add(type)"><svg class="dlab-part-preview" viewBox="0 0 220 155" aria-hidden="true"><DigitalSymbol :type="type" :height="150" :value="type==='LED'?1:0" :caption="type==='LED'?'1':'0'" preview /></svg><span>{{item.label}}</span><small>{{type}}</small><b>⤵</b></button></div>
          </div><p v-if="!library.length">没有匹配的器件。</p></template>
      </aside>
      <main class="dlab-center">
        <div class="dlab-toolbar" role="group" aria-label="自由电路控制">
          <div class="dlab-control-group"><button type="button" :disabled="following" @click="pulse"><span aria-hidden="true">▷</span> 单拍</button><button type="button" :disabled="following" :class="{running}" @click="run"><span aria-hidden="true">{{running?'Ⅱ':'▶'}}</span> {{running?'暂停':'运行'}}</button>
          <label class="dlab-hz"><select v-model="hz" :disabled="running||following" aria-label="时钟频率"><option :value="1">1 Hz</option><option :value="2">2 Hz</option><option :value="5">5 Hz</option></select></label>
          <button type="button" class="secondary" :disabled="following" @click="resetRuntime">复位状态</button><span class="dlab-tick">{{runtime.tick}} 拍</span></div><div class="dlab-control-group">
          <button type="button" class="secondary" :disabled="following||!history.length" @click="undo(false)" aria-label="撤销电路编辑">↶</button><button type="button" class="secondary" :disabled="following||!future.length" @click="undo(true)" aria-label="重做电路编辑">↷</button>
          <button type="button" class="secondary" :disabled="following||(!selected&&!selectedWire)" @click="remove">删除选中</button><button type="button" class="secondary" :disabled="following" @click="newBoard">新建空白</button></div><div class="dlab-control-group">
          <button type="button" class="secondary" @click="changeZoom(zoom/1.25)" aria-label="缩小画布">−</button><span class="dlab-zoom-level">{{Math.round(zoom*100)}}%</span><button type="button" class="secondary" @click="changeZoom(zoom*1.25)" aria-label="放大画布">＋</button>
          <button type="button" class="secondary" @click="fit">适应画布</button><button type="button" class="secondary" :disabled="!selected&&!selectedWire" @click="selected?focusComponent():focusWire()">定位选中</button><button type="button" class="secondary" @click="fullscreen">全屏</button></div><button v-if="!trainerLesson" type="button" class="secondary" :disabled="!courseId" title="选课后可携带当前电路向教学助手提问" @click="askAssistant">问问助手</button>
        </div>
        <div class="dlab-canvas" ref="viewport" tabindex="0" aria-label="电路画布，可滚动，选择器件后方向键移动" @wheel="zoomWheel" @pointerdown.capture="pointerTrack" @pointerdown="panStart" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd">
          <svg ref="svg" :width="bounds.width*zoom" :height="bounds.height*zoom" :viewBox="'0 0 '+bounds.width+' '+bounds.height">
            <defs><pattern :id="viewId+'-grid'" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20,0 H0 V20" fill="none" stroke="#dce5ef" stroke-width=".8"/></pattern>
              <linearGradient :id="viewId+'-metal'" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#e7edf0"/><stop offset=".42" stop-color="#b6c1c9"/><stop offset=".55" stop-color="#f7fafb"/><stop offset="1" stop-color="#8c9aa5"/></linearGradient>
              <linearGradient :id="viewId+'-case'" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#4a535d"/><stop offset=".15" stop-color="#2e3741"/><stop offset=".8" stop-color="#222b35"/><stop offset="1" stop-color="#121b25"/></linearGradient>
              <radialGradient :id="viewId+'-led-on'" cx=".35" cy=".25"><stop stop-color="#edffb8"/><stop offset=".55" stop-color="#9ae956"/><stop offset="1" stop-color="#47a722"/></radialGradient>
              <radialGradient :id="viewId+'-led-off'" cx=".35" cy=".25"><stop stop-color="#a1c18a"/><stop offset="1" stop-color="#4b6443"/></radialGradient>
            </defs>
            <rect width="100%" height="100%" :fill="'url(#'+viewId+'-grid)'" @click="selected='';selectedWire=''"></rect>
            <g v-for="wire in board.wires" :key="wire.id" :class="['dlab-wire',signalClass(valueOf(wire.from)),{selected:selectedWire===wire.id,related:selected&&((wire.from.split(':')[0]===selected)||(wire.to.split(':')[0]===selected))}]">
              <path :d="wirePath(wire)" class="dlab-wire-line"></path><path :d="wirePath(wire)" class="dlab-wire-hit" role="button" tabindex="0" :aria-label="'选择导线 '+labelOf(wire.from)+' → '+labelOf(wire.to)" @click="selectedWire=wire.id;selected=''" @keydown.enter.prevent="selectedWire=wire.id;selected=''"></path>
            </g>
            <path v-if="pending" class="dlab-pending-wire" :d="pendingPath()"></path>
            <g v-for="comp in board.components" :key="comp.id" :transform="'translate('+comp.x+','+comp.y+')'" :class="['dlab-node',{selected:selected===comp.id}]" tabindex="0" role="group" :aria-label="comp.label+' '+comp.type" @click.stop="selectComp(comp)" @focus="selectComp(comp)">
              <rect class="dlab-node-body" x="-8" y="0" width="236" :height="sizeOf(comp).height+12" rx="3"></rect>
              <DigitalSymbol :type="comp.type" :height="sizeOf(comp).height" :bits="comp.params.width||1" :value="['SWITCH','CONST'].includes(comp.type)?comp.params.value:comp.type==='CLOCK'?runtime.clock:valueOf(comp.id+':IN')" :caption="format(['SWITCH','CONST'].includes(comp.type)?comp.params.value:valueOf(comp.id+':IN'),comp.params.width||1)" />
              <path class="dlab-node-header" d="M10,0 H210 Q220,0 220,10 V38 H0 V10 Q0,0 10,0" @pointerdown.stop.prevent="dragStart($event,comp)"></path>
              <text class="dlab-node-name" x="110" y="25" text-anchor="middle" @pointerdown.stop.prevent="dragStart($event,comp)">{{comp.label.slice(0,18)}}</text>
              <g v-if="comp.type==='SWITCH'||comp.type==='CONST'" class="dlab-source" role="button" tabindex="0" :aria-label="'操作输入 '+comp.label" @click.stop="comp.type==='SWITCH'&&comp.params.width===1?setSource(comp.id,1-comp.params.value):selectComp(comp)" @keydown.enter.prevent="comp.type==='SWITCH'&&comp.params.width===1?setSource(comp.id,1-comp.params.value):selectComp(comp)"><rect x="50" y="40" width="120" height="88" fill="transparent"/></g>
              <g v-for="direction in ['in','out']" :key="direction"><g v-for="(pin,index) in portsOf(comp).filter(p=>p.direction===direction)" :key="pin.id" :transform="'translate('+(direction==='out'?220:0)+','+(72+index*26)+')'" :class="['dlab-pin',signalClass(valueOf(pin.id)),{pending:pending===pin.id}]" role="button" tabindex="0" :aria-label="'接线 '+comp.label+'.'+pinLabel(pin.name)+' '+pin.width+'位 '+(direction==='out'?'输出':'输入')" @click.stop="pinClick(pin.id)" @keydown.enter.stop.prevent="pinClick(pin.id)" @keydown.space.stop.prevent="pinClick(pin.id)">
                <title>{{pinLabel(pin.name)}} · {{pin.width}}位 · {{direction==='out'?'输出':'输入'}} · {{format(valueOf(pin.id),pin.width)}}</title>
                <circle class="dlab-pin-hit" r="14"></circle><circle class="dlab-pin-dot" r="6"></circle>
                <text :x="direction==='out'?-10:10" y="-7" :text-anchor="direction==='out'?'end':'start'">{{pinLabel(pin.name)}}<tspan v-if="pin.width>1">[{{pin.width-1}}:0]</tspan></text><text class="dlab-pin-value" :x="direction==='out'?-10:10" y="8" :text-anchor="direction==='out'?'end':'start'">{{format(valueOf(pin.id),pin.width)}}</text>
              </g></g>
            </g>
            <text v-if="!board.components.length" x="50" y="130" class="dlab-empty-title">从器件库拖入芯片</text><text v-if="!board.components.length" x="50" y="165" class="dlab-empty-sub">松手放置 · 拖标题移动 · 点两个端口接线</text>
          </svg>
        </div>
        <div class="dlab-canvas-foot"><span><i class="dlab-dot high"></i>1 高电平 <i class="dlab-dot low"></i>0 低电平 <i class="dlab-dot unknown"></i>X 未知 <i class="dlab-dot floating"></i>Z 高阻</span><span>{{pending?'接线中 · Esc 取消':'拖标题移动器件 · 拖背景平移 · Ctrl+滚轮或双指缩放'}}</span></div>
        <details class="dlab-diagnostics" v-if="evaluated.warnings.length"><summary>电路提示（{{evaluated.warnings.length}}）</summary><p v-for="text in evaluated.warnings" :key="text">{{text}}</p></details>
      </main>
      <aside class="dlab-inspector" aria-label="实验与属性">
        <fieldset v-if="lesson&&mode==='lesson'" :disabled="following" class="dlab-lesson"><p class="dlab-kicker">GUIDED EXPERIMENT</p><h3>{{lesson.title}}</h3><p>{{lesson.description}}</p>
          <div class="dlab-step-nav"><button type="button" class="secondary" :disabled="stepIndex===0" @click="chooseStep(stepIndex-1)">上一步</button><span>{{stepIndex+1}} / {{lesson.steps.length}}</span><button type="button" class="secondary" :disabled="stepIndex===lesson.steps.length-1" @click="chooseStep(stepIndex+1)">下一步</button></div>
          <h4>{{step.title}}</h4><p>{{step.body}}</p><p v-if="step.pulses">本步骤需要 <strong>{{step.pulses}} 个时钟周期</strong>。</p>
          <button type="button" class="secondary" @click="chooseStep(stepIndex)">载入本步条件</button><button type="button" @click="verify">验证本步</button><small>本地学习进度，不计入课程成绩。</small>
          <button type="button" class="dlab-free-link secondary" @click="freeMode">自由修改本实验 →</button>
        </fieldset>
        <details class="dlab-inputs" open><summary>输入与控制（{{sourceComponents.length}}）</summary><fieldset :disabled="following" class="dlab-control-fields">
          <div v-for="comp in sourceComponents" :key="comp.id" class="dlab-input-row"><label :for="viewId+'-source-'+comp.id">{{comp.label}}<small>{{comp.params.width}} 位</small></label>
            <button v-if="comp.params.width===1" :id="viewId+'-source-'+comp.id" type="button" class="dlab-bit" :class="{on:comp.params.value===1}" :aria-label="'切换 '+comp.label" :aria-pressed="comp.params.value===1" @click="setSource(comp.id,1-comp.params.value)"><span class="dlab-switch-track" aria-hidden="true"><i></i></span><output>{{comp.params.value}}</output></button>
            <input v-else :id="viewId+'-source-'+comp.id" :aria-label="'输入 '+comp.label" :value="comp.params.value" inputmode="numeric" @change="setSource(comp.id,$event.target.value)"><div v-if="comp.params.width>1" class="dlab-bit-strip" aria-hidden="true"><span v-for="bit in comp.params.width" :key="bit" :class="{on:comp.params.value & (1 << (comp.params.width-bit))}">{{comp.params.value & (1 << (comp.params.width-bit))?'1':'0'}}</span></div>
          </div><p v-if="!sourceComponents.length">添加输入开关后，可在此设置数据。</p>
        </fieldset></details>
        <section v-if="selectedComp" class="dlab-properties"><h3>器件属性</h3><p>{{catalog[selectedComp.type].label}}</p>
          <fieldset :disabled="following" class="dlab-control-fields"><label>名称<input aria-label="选中器件名称" :value="selectedComp.label" maxlength="80" @change="changeProperty('label',$event.target.value)"></label>
          <template v-if="catalog[selectedComp.type].width"><label>位宽<select aria-label="选中器件位宽" :value="selectedComp.params.width" @change="changeProperty('width',$event.target.value)"><option v-for="width in [1,2,3,4,8]" :key="width" :value="width">{{width}} 位</option></select></label><label v-if="selectedComp.type!=='LED'">数值<input aria-label="选中器件数值" :value="selectedComp.params.value" @change="changeProperty('value',$event.target.value)"></label></template>
          <p>{{catalog[selectedComp.type].description}}</p>
          <small v-if="['组合芯片','时序芯片','存储器','教学模块'].includes(catalog[selectedComp.type].category)">接线端口按逻辑功能与总线分组；实体芯片的供电与脚位请对照器件资料。</small>
          <label v-if="selectedComp.params.words">初始内容（16 个十六进制字节）<textarea aria-label="存储器初始内容" rows="2" :value="memoryText" @change="changeProperty('words',$event.target.value)"></textarea></label>
          <div v-if="memoryCells.length" class="dlab-memory-grid" aria-label="存储器地址与字节"><p>编辑初始字节会复位仿真；RAM运行值由实际接线和时钟写入。</p><table><thead><tr><th>地址</th><th>初始字节</th><th>{{selectedComp.type==='RAM16X8'?'运行值':'ROM读值'}}</th></tr></thead><tbody><tr v-for="cell in memoryCells" :key="cell.address"><th>0x{{hexByte(cell.address)}}</th><td><input :aria-label="'初始字节 0x'+hexByte(cell.address)" maxlength="4" :value="hexByte(cell.initial)" @change="memoryByte(cell.address,$event.target.value)"></td><td><output>{{hexByte(cell.current)}}</output></td></tr></tbody></table><p>地址：{{format(valueOf(selectedComp.id+':ADDR'),4)}} · /CS={{format(valueOf(selectedComp.id+':CS_n'))}} · /OE={{format(valueOf(selectedComp.id+':OE_n'))}}<template v-if="selectedComp.type==='RAM16X8'"> · /WE={{format(valueOf(selectedComp.id+':WE_n'))}} · CLK={{format(valueOf(selectedComp.id+':CLK'))}}</template></p></div>
          <div v-if="selectedComp.type==='RAM16X8'" class="dlab-memory"><strong>运行中的 RAM</strong><code>{{runtime.nodes[selectedComp.id]?.memory.map(v=>v.toString(16).padStart(2,'0')).join(' ')}}</code></div>
          </fieldset><a v-if="catalog[selectedComp.type].source" :href="catalog[selectedComp.type].source" target="_blank" rel="noopener noreferrer">查看器件资料 ↗</a>
          <ul class="dlab-port-list"><li v-for="pin in portsOf(selectedComp)" :key="pin.id"><span>{{pinLabel(pin.name)}} = {{format(valueOf(pin.id),pin.width)}}</span><button type="button" class="secondary" @click="watchPin(pin.id)">观察波形</button></li></ul>
        </section>
        <section v-else-if="wireInfo" class="dlab-properties"><h3>已选中导线</h3><p>{{labelOf(wireInfo.from)}} → {{labelOf(wireInfo.to)}}</p><p>{{wireInfo.width}} 位 · 当前信号 {{format(valueOf(wireInfo.from),wireInfo.width)}}</p><button type="button" class="secondary" @click="focusComponent(wireInfo.from.split(':')[0])">定位起点</button><button type="button" class="secondary" @click="focusComponent(wireInfo.to.split(':')[0])">定位终点</button><p>点击“删除选中”断开。可以撤销。</p></section>
        <p v-else class="dlab-select-hint">选择一个器件，查看端口、编辑名称、位宽或存储内容。</p>
      </aside>
    </div>
    <section class="dlab-wave" aria-label="逻辑分析仪"><header><div><p class="dlab-kicker">SIGNAL TIMELINE</p><h3>逻辑分析仪</h3></div><p>记录时钟边沿与信号变化 · 最多 96 个采样</p><button type="button" class="secondary" @click="clearWave">清空波形</button></header>
      <div class="dlab-wave-scroll"><svg v-if="tracePins.length" :width="Math.max(800,190+samples.length*22)" :height="tracePins.length*38+42" role="img" aria-label="电路信号波形">
        <g v-for="(id,index) in tracePins" :key="id"><line x1="156" :y1="index*38+48" :x2="190+samples.length*22" :y2="index*38+48" stroke="#e5eaf1"></line><text x="8" :y="index*38+35" class="dlab-wave-label">{{labelOf(id).slice(0,22)}}</text>
          <path :d="wavePath(id,index)" :class="['dlab-wave-path',pins.get(id)?.width>1?'bus':'']"></path>
          <template v-for="(sample,n) in samples" :key="n"><text v-if="n===0||sample.values[id]!==samples[n-1].values[id]" :x="164+n*22" :y="index*38+23" class="dlab-wave-value">{{format(sample.values[id],pins.get(id)?.width)}}</text></template>
        </g>
      </svg><p v-else>连接时钟或灯后会自动记录；也可以选择器件，把任意端口加入波形。</p></div>
    </section>
    <footer class="dlab-model-note">数字功能与离散时钟实验 · 芯片端口按逻辑总线分组，电源隐含 · / 表示低有效 · 保存电路设计与初始内容，重开从复位态运行。</footer>
  </section>`,
}
