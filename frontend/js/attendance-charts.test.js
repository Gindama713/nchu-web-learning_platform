import assert from 'node:assert/strict'
import test from 'node:test'
import { attendanceSeries } from './attendance-charts.js'

test('考勤图表保留真实状态，结算缺勤不算打卡，并按上海时区分组',()=>{
  const data=attendanceSeries([
    {status:'present',source:'checkin',checked_at:'2026-12-03T23:00:00Z'},
    {status:'late',source:'gesture',checked_at:'2026-12-04T12:00:00+08:00'},
    {status:'absent',source:'close',checked_at:null},
    {status:'leave',checked_at:'bad'},
  ],[{status:'open'},{status:'closed'}])
  assert.deepEqual(data.status.map(x=>x.value),[1,1,1,1])
  assert.deepEqual(data.methods.map(x=>x.value),[1,1,0])
  assert.deepEqual(data.hours.map(x=>x.value),[0,1,1,0])
  assert.deepEqual(data.tasks.map(x=>x.value),[1,1])
  assert.equal(attendanceSeries().status.reduce((a,b)=>a+b.value,0),0)
})
