import assert from 'node:assert/strict'
import test from 'node:test'
import { createPoller } from './polling.js'

function fake() {
  const timers = new Map(), listeners = new Map(); let id = 0
  const env = { setTimeout: fn => { timers.set(++id,fn);return id }, clearTimeout: key => timers.delete(key) }
  const doc = { hidden:false, addEventListener:(name,fn)=>listeners.set(name,fn), removeEventListener:name=>listeners.delete(name) }
  return {env,doc,timers,listeners,async run(){const [key,fn]=timers.entries().next().value??[]; if(fn){timers.delete(key);await fn()}}}
}
test('polling has no overlap and unmount cancels pending work without restarting',async()=>{
  const clock=fake();let release,calls=0,signal
  const poll=createPoller(s=>{calls++;signal=s;return new Promise(r=>{release=r})},{...clock})
  poll.start();const pending=clock.run();await Promise.resolve()
  poll.wake(); assert.equal(calls,1)
  poll.stop();assert.equal(signal.aborted,true);release(false);await pending
  assert.equal(clock.timers.size,0);assert.equal(clock.listeners.size,0)
})
test('three failures stop automatic polling until explicit restart',async()=>{
  const clock=fake();let calls=0
  const poll=createPoller(()=>{calls++;throw new Error('offline')},{...clock})
  poll.start();for(let n=0;n<3;n++)await clock.run()
  assert.equal(calls,3);assert.equal(poll.paused,true);assert.equal(clock.timers.size,0)
  poll.start();await clock.run();assert.equal(calls,4);poll.stop()
})
test('hidden pages send no requests and visibility restoration schedules a single refresh',async()=>{
  const clock=fake();let calls=0
  const poll=createPoller(async()=>{calls++;return false},{...clock})
  poll.start();clock.doc.hidden=true;clock.listeners.get('visibilitychange')()
  assert.equal(clock.timers.size,0);await poll.wake();assert.equal(calls,0)
  clock.doc.hidden=false;clock.listeners.get('visibilitychange')();await clock.run()
  assert.equal(calls,1);assert.equal(clock.timers.size,1);poll.stop()
})
test('switching courses while an old request is ending still starts the new poller once',async()=>{
  const clock=fake();let release,calls=0
  const poll=createPoller(async()=>{calls++;if(calls===1)await new Promise(r=>{release=r});return false},{...clock})
  poll.start();const first=clock.run();await Promise.resolve();poll.stop();poll.start()
  const waiting=clock.run();assert.equal(calls,1)
  release();await first;await waiting;await clock.run();assert.equal(calls,2);poll.stop()
})
