import {keyboard,blenderKey} from '../src/keys.js'
import {adaptation,telemetry} from '../shell/quality.js'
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
import {frames,position,videoProfile,pictureType} from '../shell/screen.js'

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
    assert.equal(info.keyboard,true)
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
    assert.equal((await call('GetInfo')).keyboard,false)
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

const avc = 'glow.avc.annexb.v1'
const idr = new Uint8Array([0,0,0,1,39,77,0,31,0,0,0,1,40,1,0,0,0,1,37,2])
const delta = new Uint8Array([0,0,0,1,33,3])

it('negotiates low-latency AVC with JPEG fallback',async ()=>{
    const info = {profile:avc}
    const supported = {isConfigSupported:async config=>({supported:
        config.codec === 'avc1.4d001f' && config.optimizeForLatency &&
        config.hardwareAcceleration === 'prefer-hardware'})}
    assert.equal(await videoProfile(info,supported),avc)
    assert.equal(await videoProfile(info,null),options.profile)
    assert.equal(await videoProfile(info,{isConfigSupported:async()=>({supported:false})}),options.profile)
    assert.equal(await videoProfile(info,{isConfigSupported:async()=>{throw Error()}}),options.profile)
    assert.equal(await videoProfile(options,supported),options.profile)
})

it('validates Annex B boundaries, IDR parameters and frame continuity',async ()=>{
    assert.equal(pictureType(idr),'key')
    assert.equal(pictureType(delta),'delta')
    assert.throws(()=>pictureType(idr.subarray(8)),/parameter/)
    assert.throws(()=>pictureType(new Uint8Array(4)),/Missing/)
    const chunk = {frame:1n,revision:1n,index:0,count:2,timestampUs:1n,data:idr.subarray(0,6)}
    const tail = {...chunk,index:1,data:idr.subarray(6)}
    const stream = frames([chunk,tail,{...chunk,count:1,frame:3n,data:delta}],chunk,avc)
    assert.deepEqual((await stream.next()).value,{type:'key',data:idr,timestamp:1})
    await assert.rejects(stream.next(),/reference/)
    await assert.rejects(frames([chunk,{...tail,timestampUs:2n}],chunk,avc).next(),/Invalid/)
})

it('starts each AVC presentation with an IDR and protects its reference chain',async t=>{
    const commands = []
    const {call} = await connect(t,{avc:true,picture:async command=>{
        commands.push(command)
        return command === 'K' ? idr : delta
    }})
    const info = await call('GetInfo')
    assert.equal(info.profile,avc)
    assert.equal(info.maxFps,30)
    const request = {profile:avc,fps:30}
    await assert.rejects(call('Present',{...request,fps:31}))
    const a = await call('Present',request)
    const packets = frames(a.video,a.geometry,avc)
    assert.equal((await packets.next()).value.type,'key')
    await assert.rejects(call('Present',request))
    assert.equal((await packets.next()).value.type,'delta')
    await call('EndPresentation',{session:a.session})
    const b = await call('Present',request)
    assert.equal((await frames(b.video,b.geometry,avc).next()).value.type,'key')
    await call('EndPresentation',{session:b.session})
    const fallback = await call('Present',options)
    assert.equal((await frames(fallback.video,fallback.geometry).next()).value.type,'image/jpeg')
    assert.equal(commands.filter(c=>c === 'K').length,2)
    assert.equal(commands.at(-1),'J')
})

it('renegotiates at picture boundaries without disturbing an active drag',async t=>{
    const commands = [], events = []
    const {call} = await connect(t,{adaptive:true,avc:true,send:e=>events.push(e),
        picture:async (command,width)=>{
            commands.push([command,width])
            return {data:command === 'K' ? idr : delta,encodeUs:1234}
        }})
    const info = await call('GetInfo')
    assert.deepEqual(info.modes.map(m=>m.width),[660,880,1100])
    const {session,video} = await call('Present',{profile:avc,fps:30})
    const input = await call('ConnectInput',{session})
    const configure = (width,independent=false)=>call('Configure',{session,width,independent})
    const probe = ()=>call('Probe',{session})
    const first = await probe()
    await assert.rejects(configure(777))
    await assert.rejects(call('Probe',{session:new Uint8Array(16)}))
    await input.write(press)
    await waitFor(()=>events.length === 1)
    const old = (await video.next()).value
    assert.equal(old.mode.width,1100)
    assert.equal(old.encodeUs,1234)
    for (const [width,independent] of [[880,false],[660,false],[1100,true]]) {
        const mode = await configure(width,independent)
        assert.equal(mode.fps,width === 880 ? 24 : 15)
        assert.equal(mode.independent,independent)
        let chunk
        for (let i=0;i<4;i++) {
            chunk = (await video.next()).value
            if (chunk.mode.width === width) break
        }
        assert.deepEqual(chunk.mode,mode)
        assert.equal(chunk.revision,1n)
        assert.equal(pictureType(chunk.data),'key')
    }
    assert.equal(pictureType((await video.next()).value.data),'key')
    assert.deepEqual(commands.at(-1),['K',1100])
    assert.ok(await probe() > first)
    await input.write({...press,sequence:2n,event:{tag:2,value:{...press.event.value,down:false}}})
    await waitFor(()=>events.length === 2)
    assert.deepEqual(events.map(e=>e.down),[true,false])
    await call('EndPresentation',{session})
    await assert.rejects(probe())
    await assert.rejects(configure(660))
})

it('limits JPEG modes to the requested rate and keeps them independent',async t=>{
    const {call} = await connect(t,{adaptive:true,avc:true,picture:async()=>new Uint8Array(4)})
    const {session} = await call('Present',{...options,fps:10})
    await assert.rejects(call('Configure',{session,width:880,independent:false}))
    const mode = await call('Configure',{session,width:880,independent:true})
    assert.deepEqual(mode,{width:880,height:560,fps:10,bitrate:0,independent:true})
})

it('uses sustained pressure, slower recovery, and a viewport ceiling',()=>{
    const choose = adaptation([660,880,1100].map(width=>({width})))
    const healthy = {rtt:10,p95:20,decode:4,fps:1}
    const slow = {...healthy,p95:120}
    assert.equal(choose(1100,1500,slow).width,1100)
    assert.equal(choose(1100,1500,slow).width,880)
    for (let i=0;i<4;i++) assert.equal(choose(880,1500,healthy).width,880)
    assert.equal(choose(880,1500,healthy).width,1100)
    assert.equal(choose(1100,640,healthy).width,660)
    assert.equal(choose(660,1500,{}).width,660)
})

it('uses minimum-RTT clock alignment and excludes idle periods from latency samples',()=>{
    const meter = telemetry(1000)
    meter.probe(1000,1004,2000n)
    meter.probe(1100,1200,100000n)
    meter.draw({timestampUs:300000n,bytes:125000,received:1310,encodeUs:3000},1314)
    assert.deepEqual(meter.report(2000),{fps:1,mbps:1,rtt:100,encode:3,decode:4,p95:17})
    assert.deepEqual(meter.report(3000),{fps:0,mbps:0,rtt:100,encode:undefined,decode:undefined,p95:undefined})
})

function keyMessage(sequence,code,down,text='') {
    return {sequence:BigInt(sequence),revision:1n,event:{tag:5,value:{code,down,text}}}
}

it('routes focused physical shortcuts with modifiers and filters repeat and reserved chords',()=>{
    const delivered = []
    const state = pointerState(1n,e=>delivered.push(e))
    let sequence = 0n
    const keys = keyboard((tag,value)=>state.accept({sequence:++sequence,revision:1n,event:{tag,value}}))
    const key = (code,key,down,flags={})=>keys.key({code,key,preventDefault(){},...flags},down)
    key('ShiftRight','Shift',true,{shiftKey:true})
    key('KeyA','A',true,{shiftKey:true})
    key('KeyA','A',true,{shiftKey:true,repeat:true})
    key('KeyA','A',false,{shiftKey:true})
    key('ShiftRight','Shift',false)
    key('Tab','Tab',true)
    key('Tab','Tab',false)
    key('Escape','Escape',true)
    key('Escape','Escape',false)
    key('Tab','Tab',true,{shiftKey:true})
    key('KeyL','l',true,{metaKey:true})
    key('KeyM','m',true,{isComposing:true})
    assert.deepEqual(delivered.map(e=>e.kind),['RIGHT_SHIFT','A','A','RIGHT_SHIFT','TAB','TAB','ESC','ESC'])
    assert.deepEqual(delivered.slice(0,4).map(e=>[e.down,e.shift,e.text]),
        [[true,true,''],[true,true,'A'],[false,true,''],[false,false,'']])
    assert.equal(blenderKey('Numpad7'),'NUMPAD_7')
    assert.equal(blenderKey('Digit7'),'SEVEN')
    assert.equal(blenderKey('NumpadDecimal'),'NUMPAD_PERIOD')
})

it('preserves modifier flags through drag release and resets on blur',()=>{
    for (const [modifier,flag] of [['Shift','shift'],['Control','ctrl'],['Alt','alt'],['Meta','oskey']]) {
        const events = []
        const state = pointerState(1n,e=>events.push(e))
        let sequence = 0n
        const send = (tag,value)=>state.accept({sequence:++sequence,revision:1n,event:{tag,value}})
        const keys = keyboard(send)
        keys.sync({},modifier)
        send(2,press.event.value)
        send(1,{x:0.6,y:0.7})
        send(4,{focused:false})
        keys.clear()
        state.release()
        assert.deepEqual(events.map(e=>e[flag]),[true,true,true,true,false])
        assert.deepEqual(events.map(e=>e.tag),[5,2,1,2,5])
        assert.equal(events[3].x,0.6)
        assert.equal(events[3].down,false)
        keys.sync({shiftKey:true})
        assert.equal(events.at(-1).shift,true)
    }
})

it('rejects unknown keys, invalid text, repeated presses and unmatched releases',()=>{
    for (const message of [keyMessage(1,'TIMER',true),keyMessage(1,'__proto__',true),
        keyMessage(1,'KeyA',false),keyMessage(1,'KeyA',true,'abc'),keyMessage(1,'KeyA',true,'\n')])
        assert.throws(()=>pointerState(1n,()=>{}).accept(message),/Invalid key/)
    const state = pointerState(1n,()=>{})
    state.accept(keyMessage(1,'KeyG',true,'g'))
    assert.throws(()=>state.accept(keyMessage(2,'KeyG',true,'g')),/Invalid key/)
})

it('releases held keys in reverse order when the authenticated link drops',async t=>{
    const events = []
    const {call,socket} = await connect(t,{latest:()=>new Uint8Array(4),send:e=>events.push(e)})
    const {session} = await call('Present',options)
    const input = await call('ConnectInput',{session})
    await input.write(keyMessage(1,'ControlLeft',true))
    await input.write(keyMessage(2,'KeyZ',true))
    await waitFor(()=>events.length === 2)
    socket.terminate()
    await waitFor(()=>events.length === 4)
    assert.deepEqual(events.map(e=>[e.kind,e.down,e.ctrl]),[
        ['LEFT_CTRL',true,true],['Z',true,true],['Z',false,true],['LEFT_CTRL',false,false]])
})
