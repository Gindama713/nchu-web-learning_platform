import { computed } from 'vue'
import catalog from './digital-catalog.json' with { type: 'json' }

export function orthogonalWire(a,b) {
  if(b.x>a.x+40){
    const middle=Math.round((a.x+b.x)/20)*10
    return `M${a.x},${a.y} H${middle} V${b.y} H${b.x}`
  }
  const lane=Math.max(a.y,b.y)+34
  return `M${a.x},${a.y} H${a.x+28} V${lane} H${Math.max(8,b.x-28)} V${b.y} H${b.x}`
}

// Package-inspired teaching symbols. External terminals are logical ports,
// including grouped buses; these are deliberately not physical DIP pinouts.
export const DigitalSymbol={
  props:{type:{type:String,required:true},height:{type:Number,default:150},bits:{type:Number,default:1},
    value:{type:[Number,String],default:0},caption:{type:String,default:''},preview:Boolean},
  setup(props){
    const kind=computed(()=>['SWITCH','CONST','CLOCK','LED'].includes(props.type)?props.type
      :catalog[props.type].category==='门电路'?'gate':catalog[props.type].category==='总线工具'?'bus':'ic')
    const contacts=computed(()=>catalog[props.type].pins.map(([name,direction],index,rows)=>{
      const side=rows.filter(p=>p[1]===direction),position=side.findIndex(p=>p[0]===name)
      return {name,direction,y:props.preview?64+position*Math.min(18,58/Math.max(1,side.length-1)):72+position*26}
    }))
    const packageRows=computed(()=>props.type==='7400'?7:props.type==='74181'?12:8)
    const packageY=index=>62+(index-1)*Math.max(40,props.height-94)/Math.max(1,packageRows.value-1)
    return {kind,contacts,packageRows,packageY,on:computed(()=>Number.isInteger(props.value)&&props.value>0)}
  },
  template:`<g :class="['dlab-symbol','dlab-symbol-'+kind,{on}]" aria-hidden="true">
    <template v-if="kind==='ic'">
      <g v-for="pin in contacts" :key="pin.name">
        <path :d="pin.direction==='in'?'M0,'+pin.y+' H68':'M152,'+pin.y+' H220'" class="dlab-lead"/>
      </g>
      <g v-for="n in packageRows" :key="n"><rect x="52" :y="packageY(n)-3" width="18" height="6" rx="1" class="dlab-metal"/><rect x="150" :y="packageY(n)-3" width="18" height="6" rx="1" class="dlab-metal"/></g>
      <rect x="68" y="47" width="84" :height="Math.max(66,height-68)" rx="5" class="dlab-ic-case"/>
      <path d="M69,51 H101 Q110,69 119,51 H151" class="dlab-ic-bevel"/>
      <circle cx="79" cy="66" r="3" fill="#a6adb3"/>
      <text :transform="'translate(116,'+(height/2+19)+') rotate(-90)'" text-anchor="middle" class="dlab-ic-mark">{{type}}</text>
      <text x="110" :y="height-29" text-anchor="middle" class="dlab-package-note">{{/^74/.test(type)?'TTL · LOGIC':'EDU · BUS'}}</text>
    </template>
    <template v-else-if="kind==='SWITCH'&&bits===1">
      <path d="M153,72 H220" class="dlab-lead"/>
      <rect x="62" y="47" width="96" height="59" rx="7" class="dlab-metal"/>
      <rect x="70" y="54" width="80" height="44" rx="5" fill="#303b45" stroke="#111b24"/>
      <path d="M75,65 H145 M75,86 H145" stroke="#727e88" stroke-width="2"/>
      <ellipse cx="110" cy="76" rx="17" ry="8" fill="#15212b" stroke="#8c99a2"/>
      <path :d="on?'M108,76 L103,46':'M108,76 L121,62'" class="dlab-toggle-lever"/>
      <circle :cx="on?103:121" :cy="on?46:62" r="6" class="dlab-metal"/>
      <circle cx="143" cy="59" r="3" :fill="on?'#4ec998':'#77838c'"/>
      <text x="110" y="124" text-anchor="middle" class="dlab-source-value">{{caption}}</text>
    </template>
    <template v-else-if="kind==='CONST'||kind==='SWITCH'">
      <path d="M160,72 H220" class="dlab-lead"/>
      <rect x="56" y="43" width="108" height="65" rx="5" class="dlab-instrument-case"/>
      <rect x="65" y="52" width="90" height="35" rx="2" fill="#142c2b" stroke="#506760"/>
      <text x="110" y="77" text-anchor="middle" class="dlab-display">{{caption||'0x0'}}</text>
      <text x="110" y="100" text-anchor="middle" class="dlab-instrument-label">{{kind==='CONST'?'LOGIC SOURCE':'DATA INPUT'}} · {{bits}} BIT</text>
    </template>
    <template v-else-if="kind==='CLOCK'">
      <path d="M160,72 H220" class="dlab-lead"/>
      <rect x="55" y="43" width="110" height="67" rx="6" class="dlab-instrument-case"/>
      <rect x="64" y="52" width="92" height="34" rx="2" fill="#183630"/>
      <path d="M70,77 H87 V60 H111 V77 H135 V60 H150" fill="none" stroke="#81e5b6" stroke-width="2.5"/>
      <text x="110" y="101" text-anchor="middle" class="dlab-instrument-label">CLOCK · TTL</text>
    </template>
    <template v-else-if="kind==='LED'">
      <path d="M0,72 H79" class="dlab-lead"/>
      <g v-if="bits===1" :class="['dlab-lamp',{high:value===1,unknown:value==='X',floating:value==='Z'}]">
        <path d="M93,86 V105 M126,86 V105" class="dlab-led-legs"/>
        <circle cx="110" cy="70" r="30" class="dlab-led-rim"/>
        <path d="M87,76 V64 A23,23 0 0 1 133,64 V76 Z" class="dlab-led-lens"/>
        <ellipse cx="102" cy="54" rx="10" ry="5" fill="#fff" opacity=".6" transform="rotate(-25 102 54)"/>
        <text x="110" y="126" text-anchor="middle" class="dlab-readout">{{caption}}</text>
      </g>
      <g v-else class="dlab-lamp dlab-bus-display">
        <rect x="62" y="43" width="112" height="63" rx="5" class="dlab-instrument-case"/>
        <rect x="70" y="51" width="96" height="37" rx="2" fill="#182b31"/>
        <text x="118" y="77" text-anchor="middle" class="dlab-display">{{caption||'0x00'}}</text>
        <path v-for="n in 4" :key="n" :d="'M'+(84+n*13)+',99 v5'" stroke="#7a8d99" stroke-width="2"/>
      </g>
    </template>
    <template v-else-if="kind==='gate'">
      <path d="M0,72 H90 M140,85 H186 V72 H220" class="dlab-lead"/>
      <path v-if="type!=='NOT'" d="M0,98 H90" class="dlab-lead"/>
      <path v-if="type==='AND'" d="M65,54 H109 A31,31 0 0 1 109,116 H65 Z" class="dlab-gate-shape"/>
      <path v-else-if="type==='NOT'" d="M68,51 L145,85 L68,118 Z" class="dlab-gate-shape"/>
      <path v-else d="M65,54 Q89,85 65,116 Q123,119 158,85 Q123,51 65,54 Z" class="dlab-gate-shape"/>
      <path v-if="type==='XOR'" d="M55,54 Q79,85 55,116" class="dlab-gate-outline"/>
      <circle v-if="type==='NOT'" cx="152" cy="85" r="7" class="dlab-gate-shape"/>
    </template>
    <template v-else>
      <g v-for="pin in contacts" :key="pin.name"><path :d="pin.direction==='in'?'M0,'+pin.y+' H91':'M129,'+pin.y+' H220'" class="dlab-lead"/></g>
      <rect x="91" y="49" width="38" :height="Math.max(55,height-75)" rx="3" fill="#354f62" stroke="#1e3445"/>
      <path d="M100,61 V91 M110,61 V91 M120,61 V91" stroke="#98b0bf" stroke-width="2"/>
    </template>
  </g>`,
}
