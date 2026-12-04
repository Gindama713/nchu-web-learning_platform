import { h } from 'vue'
import { MetricChart } from './charts.js'

export function attendanceSeries(records=[],tasks=[]){
  const status=[['present','出勤'],['late','迟到'],['leave','请假'],['absent','缺勤']]
    .map(([key,label])=>({label,value:records.filter(r=>r.status===key).length}))
  const signed=records.filter(r=>typeof r.checked_at==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(r.checked_at)&&Number.isFinite(Date.parse(r.checked_at)))
  const methods=[['checkin','签到码'],['gesture','手势签到'],['other','其他已记录方式']].map(([key,label])=>({label,value:signed.filter(r=>key==='other'?!['checkin','gesture'].includes(r.source):r.source===key).length}))
  const hours=['00—05时','06—11时','12—17时','18—23时'].map(label=>({label,value:0}))
  for(const row of signed)hours[Math.floor(((new Date(row.checked_at).getUTCHours()+8)%24)/6)].value++
  return {status,methods,hours,tasks:[{label:'进行中',value:tasks.filter(t=>t.status==='open').length},{label:'已结算',value:tasks.filter(t=>t.status==='closed').length}]}
}

export const AttendanceCharts={
  props:{records:{type:Array,default:()=>[]},tasks:{type:Array,default:()=>[]},personal:Boolean},
  setup(props){return ()=>{
    const data=attendanceSeries(props.records,props.tasks)
    const scope=props.personal?'本人已加载记录':'本课程已加载记录'
    return h('div',{class:'metric-grid'},[
      h(MetricChart,{title:'考勤记录构成',kind:'donut',note:`${scope}；含进行中任务，不等同于已结算到勤率。`,data:data.status}),
      h(MetricChart,{title:'签到打卡方式',kind:'donut',note:`${scope}中有有效签到时间的记录；系统缺勤结算不算打卡。`,data:data.methods}),
      h(MetricChart,{title:'签到时段分布',note:`${scope}的有效签到时间，按Asia/Shanghai每6小时归组。`,data:data.hours}),
      h(MetricChart,{title:'考勤任务状态',kind:'depth',note:'当前已加载任务（接口最多100项），不推断未加载任务。',data:data.tasks}),
    ])
  }},
}
