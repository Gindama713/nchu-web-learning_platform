import assert from 'node:assert/strict'
import test from 'node:test'
import { orthogonalWire } from './digital-symbols.js'

test('forward and returning wires use only orthogonal segments and terminate at both pins',()=>{
  for(const [a,b] of [[{x:260,y:72},{x:420,y:98}],[{x:980,y:360},{x:420,y:150}]]){
    const path=orthogonalWire(a,b)
    assert.ok(path.startsWith(`M${a.x},${a.y} `))
    assert.ok(path.endsWith(`H${b.x}`))
    assert.match(path,new RegExp(`V${b.y} H${b.x}$`))
    assert.ok(!/[CLQ]/.test(path))
  }
})
