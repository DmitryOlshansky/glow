import {it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import WebSocket from 'ws'
import {compile} from '../../firefly/src/idl/index.js'
import {createNode} from '../src/core.js'
import {attach,identity,protocol} from '../src/link.js'
import {start} from '../src/server.js'
import {pointerState} from '../src/screen.js'
import {frames,position} from '../shell/screen.js'

const schema = compile(readFileSync(new URL('../../firefly/storage.firefly',import.meta.url),'utf8'))
const options = {profile:'glow.jpeg.v1',fps:15}
const press = {sequence:1n,revision:1n,event:{tag:2,value:{x:0.25,y:0.5,button:1,down:true}}}
async function waitFor(condition) {
    for (let i=0;i<200;i++) {
        if (condition()) return
        await delay(10)
    }
    assert.fail('Timed out')
}

async function connect(t,source) {
    const token = 'a'.repeat(64)
    const app = await start({screen:{source,token}})
    t.after(()=>app.close())
    const client = createNode({schema,prefix:'fd00:2::/64',identity:await identity()})
    const headers = {origin:app.origin,'glow-node':client.identity.id}
    const admit = () => fetch(app.origin+'/admit',{method:'POST',headers})
    assert.equal((await admit()).status,403)
    headers['glow-screen'] = token
    const ticket = await (await admit()).json()
    const socket = new WebSocket(app.origin.replace('http','ws')+'/glow/'+ticket.ticket,
        protocol,{origin:app.origin})
    const link = attach(client,socket,{initiator:true,...ticket})
    await link.ready
    await waitFor(()=>client.resources().length === 1)
    const [screen] = client.resources()
    assert.equal(screen.typeId,'e016c65bd672fa0bb6e361754cf252a18f')
    return {socket,call:(name,args={})=>client.call(screen,name,args)}
}

it('discovers Screen, reassembles frames and releases exclusive input on link loss',async t=>{
    const data = new Uint8Array(130000).map((_,i)=>i%251)
    const events = []
    const {call,socket} = await connect(t,{latest:()=>data,send:e=>events.push(e)})
    const info = await call('GetInfo')
    assert.equal(info.pointer,true)
    const watch = await call('Watch')
    assert.deepEqual((await watch.next()).value,info)
    watch.cancel()
    await assert.rejects(call('Present',{...options,fps:16}))
    const {session,geometry,video} = await call('Present',options)
    const frame = await frames(video,geometry).next()
    assert.deepEqual(new Uint8Array(await frame.value.arrayBuffer()),data)
    const input = await call('ConnectInput',{session})
    const second = await call('Present',options)
    await assert.rejects(call('ConnectInput',{session:second.session}))
    await call('EndPresentation',{session:second.session})
    await input.write(press)
    await waitFor(()=>events.length === 1)
    socket.terminate()
    await waitFor(()=>events.length === 2)
    assert.deepEqual(events.map(e=>e.down),[true,false])
})

it('rejects input at the provider for view-only presentations',async t=>{
    const {call} = await connect(t,{latest:()=>new Uint8Array(10)})
    assert.equal((await call('GetInfo')).pointer,false)
    const {session} = await call('Present',options)
    await assert.rejects(call('ConnectInput',{session}))
    await call('EndPresentation',{session})
})

it('validates workspace coordinates, revision, order and button release',()=>{
    assert.deepEqual(position({left:10,top:20,width:200,height:100},60,70),{x:0.25,y:0.5})
    const events = []
    const state = pointerState(1n,e=>events.push(e))
    state.accept(press)
    state.accept({sequence:2n,revision:1n,event:{tag:4,value:{focused:false}}})
    state.release()
    assert.deepEqual(events.map(e=>e.down),[true,false])
    for (const invalid of [{revision:2n},{sequence:2n},{event:{tag:1,value:{x:1,y:0}}},
        {event:{tag:3,value:{x:0,y:0,dx:0,dy:NaN}}}])
        assert.throws(()=>pointerState(1n,()=>{}).accept({...press,...invalid}))
})

it('discards incomplete and out-of-order video',async ()=>{
    const chunk = {index:0,count:2,frame:1n,revision:1n,data:new Uint8Array(5)}
    await assert.rejects(frames([chunk],chunk).next(),/Incomplete/)
    await assert.rejects(frames([chunk,chunk],chunk).next(),/Invalid/)
})
