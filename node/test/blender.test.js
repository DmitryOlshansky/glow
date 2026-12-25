import {it} from 'node:test'
import assert from 'node:assert/strict'
import {measure} from '../macos/results.mjs'

const before = {pid:100,width:2200,height:1400,elapsed:2,rotation:[1,0,0,0],distance:10,selected:false}
const after = {...before,elapsed:5,rotation:[Math.SQRT1_2,Math.SQRT1_2,0,0],distance:8,selected:true}

it('requires selection, orbit and zoom measured by Blender',() => {
    const result = measure(before,after)
    assert.equal(result.passed,true)
    assert.ok(Math.abs(result.orbitDegrees-90)<0.001)
    assert.equal(result.zoomRatio,0.8)
    for (const patch of [{selected:false},{distance:10},{rotation:[-1,0,0,0]}])
        assert.equal(measure(before,{...after,...patch}).passed,false)
})

it('rejects stale or unrelated Blender telemetry',() => {
    for (const patch of [{elapsed:2},{pid:90},{width:1200},{rotation:[0,0,0,0]}])
        assert.throws(() => measure(before,{...after,...patch}))
})
