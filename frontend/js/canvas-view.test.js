import assert from 'node:assert/strict'
import test from 'node:test'
import { anchoredZoom, fitRegion } from './canvas-view.js'
test('zoom preserves the world position beneath the pointer at every supported scale',()=>{
  const view={zoom:.5,left:300,top:250},anchor={x:180,y:150}
  for(const target of [.25,.75,1,2,3]) {
    const result=anchoredZoom(view,target,anchor)
    assert.equal((result.left+anchor.x)/result.zoom,(view.left+anchor.x)/view.zoom)
    assert.equal((result.top+anchor.y)/result.zoom,(view.top+anchor.y)/view.zoom)
  }
})
test('fit makes a complete CPU-sized diagram visible in a narrow viewport',()=>{
  const region={x:0,y:0,width:2800,height:900},fit=fitRegion(region,360,430)
  assert.ok(fit.zoom*region.width<=360)
  assert.ok(fit.zoom*region.height<=430)
  assert.ok(fit.zoom>0)
})
