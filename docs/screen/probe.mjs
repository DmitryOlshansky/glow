// In-memory transport only. No desktop access, native events or network listeners.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {compile,encode} from '../../firefly/src/idl/index.js'
import {createNode} from '../../node/src/core.js'
import {identity} from '../../node/src/link.js'

const source = readFileSync(new URL('./probe.firefly',import.meta.url),'utf8')
const schema = compile(source)
const host = createNode({schema,publicModules:[source],prefix:'fd00:1::/64',identity:await identity()})
const viewer = createNode({schema:compile('module viewer'),prefix:'fd00:2::/64',identity:await identity()})
const peer = node => ({id:node.identity.id,prefix:node.prefix})
const link = (a,b) => a.install(peer(b),bytes => {
    queueMicrotask(() => b.deliver(a.identity.id,a.prefix,bytes))
},b.publicModules)

const geometry = {revision:1n,width:1280,height:720,logicalWidth:1280,logicalHeight:720}
const session = crypto.getRandomValues(new Uint8Array(16))
let video, input
const screen = await host.publish({type:'Screen',name:'Synthetic window',
    disclose:ctx => ctx.principal === viewer.identity.id,
    authorize:(op,args,ctx) => ctx.principal === viewer.identity.id &&
        (op.method.name === 'Present' || op.method.name === 'ConnectInput' &&
            args.session.every((byte,i) => byte === session[i])),
    invoke(op,args,ctx) {
        if (op.method.name === 'Present') {
            const stream = ctx.streams.offer('Reader[VideoChunk]')
            video = stream.local
            return {session,geometry,video:stream.transfer}
        }
        const stream = ctx.streams.offer('Writer[UIEvent]')
        input = stream.local
        return stream.transfer
    }
})
const down = link(host,viewer), up = link(viewer,host)
try {
    viewer.reconcile(peer(host),host.revision,[screen])
    const [remote] = viewer.resources()
    const result = await viewer.call(remote,'Present',{profile:'probe',fps:15})
    assert.equal(result.geometry.revision,1n)
    const writer = await viewer.call(remote,'ConnectInput',{session:result.session})
    const part = {revision:1n,frame:1n,timestampUs:0n,index:0,count:1,data:new Uint8Array(56000)}
    const move = {sequence:1n,revision:1n,event:{tag:1,value:{x:0.25,y:0.5}}}
    const [frame,event] = await Promise.all([result.video.next(),input.next(),video.write(part),writer.write(move)])
    assert.equal(frame.value.data.length,part.data.length)
    assert.equal(event.value.event.value.x,0.25)
    assert.equal(event.value.sequence,1n)
    await Promise.all([video.close(),writer.close()])
    console.log('Passed both directions. Encoded video item bytes:',encode(schema,'VideoChunk',part,{bounded:true}).length)
} finally {
    up()
    down()
}
