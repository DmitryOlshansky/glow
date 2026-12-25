import {it} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {request} from 'node:https'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import WebSocket from 'ws'
import {compile} from '../../firefly/src/idl/index.js'
import {createNode} from '../src/core.js'
import {browserLink,discovery} from '../src/browser.js'
import {identity} from '../src/link.js'
import {connect} from '../src/peers.js'
import {serverIdentity,start} from '../src/server.js'
import {networkOptions} from '../macos/network.mjs'
import {frames} from '../shell/screen.js'

const schema = compile(readFileSync(new URL('../../firefly/storage.firefly',import.meta.url),'utf8'))
const prefix = 'fd00:30::/64'
const jpeg = {profile:'glow.jpeg.v1',fps:15}

async function until(test) {
    for (let i=0;i<300;i++) {
        if (test()) return
        await delay(10)
    }
    assert.fail('Timed out waiting for Screen link')
}

async function freePort() {
    const listener = createServer().listen(0,'127.0.0.1')
    await once(listener,'listening')
    const port = listener.address().port
    await new Promise(resolve=>listener.close(resolve))
    return port
}

function tlsFixture() {
    const dir = mkdtempSync(join(tmpdir(),'glow-network-screen-'))
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'],
        {cwd:dir,stdio:'ignore'})
    return {dir,cert:readFileSync(join(dir,'cert')),key:readFileSync(join(dir,'key'))}
}

// Supply the test CA and the page's actual Origin to the shared browser client.
function transport(ca,origin) {
    return {
        request:(url,{method,headers,signal})=>new Promise((resolve,reject)=>{
            request(url,{method,headers:{...headers,origin},signal,ca},res=>{
                let body = ''
                res.on('data',data=>body+=data)
                res.on('end',()=>resolve(new Response(body || null,{status:res.statusCode,headers:res.headers})))
            }).on('error',reject).end()
        }),
        open:(url,protocol)=>new WebSocket(url,protocol,{origin,ca})
    }
}

it('keeps network mode explicit and refuses insecure peers, origins and launch settings',async ()=>{
    const screen = {source:{latest:()=>null},network:true,access:'view'}
    const settings = {screen,keyFile:'unused',allowed:'a'.repeat(64),tls:{}}
    await assert.rejects(start({screen}),/requires TLS/)
    await assert.rejects(start({...settings,allowed:undefined}),/browser NodeId/)
    await assert.rejects(start({...settings,screen:{...screen,token:'a'.repeat(64)}}),/requires TLS/)
    await assert.rejects(start({...settings,browserOrigins:['http://127.0.0.1']}),/requires TLS/)
    await assert.rejects(start({...settings,peers:[{origin:'http://127.0.0.1'}]}),/requires TLS/)
    await assert.rejects(start({...settings,peers:[{screenAccess:'admin'}]}),/requires TLS/)
    await assert.rejects(start({...settings,peers:[{id:settings.allowed}]}),/requires TLS/)
    await assert.rejects(networkOptions({BROWSER_ID:'a'.repeat(64)}),/Set HOST/)
})

it('discovers Blender via a TLS node, then streams and controls directly using a pinned browser',{timeout:15000},async t=>{
    const {dir,cert,key} = tlsFixture()
    const client = createNode({schema,prefix:'fd00:2::/64',identity:await identity()})
    const machine = createNode({schema,prefix:'fd00:40::/64',identity:await identity()})
    const keyFile = join(dir,'screen')
    const id = (await serverIdentity(keyFile)).id
    const port = await freePort()
    const origin = 'https://127.0.0.1:'+port
    const allowed = client.identity.id
    const primary = await start({allowed,tls:{cert,key},peers:[{id,prefix,browserOrigin:origin,invoke:true}]})
    const primaryId = primary.node.identity.id
    let app, viewer
    const links = []
    t.after(async ()=>{
        for (const link of links) link.enable(false)
        viewer?.close()
        await app?.close()
        await primary.close()
    })
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const env = {GLOW_SCREEN_HOME:dir,HOST:'127.0.0.1',GLOW_ORIGIN:origin,GLOW_KEY:keyFile,BROWSER_ID:allowed,
        TLS_CERT:join(dir,'cert'),TLS_KEY:join(dir,'key')}
    const enrollment = await networkOptions({...env,BROWSER_ID:undefined},{enroll:true})
    assert.equal(enrollment.browser,false)
    await assert.rejects(networkOptions({...env,BROWSER_ID:undefined}),/BROWSER_ID/)
    const events = [], data = new Uint8Array(120000).fill(35)
    const source = {avc:true,adaptive:true,picture:async()=>data,send:e=>events.push(e)}
    const options = {...await networkOptions(env),screen:{network:true,source,access:'control'},
        browserOrigins:[primary.origin], peers:[
            {id:primaryId,prefix:primary.node.prefix,origin:primary.origin,ca:cert,invoke:true},
            {id:machine.identity.id,prefix:machine.prefix,screenAccess:'view'}]}
    const browser = transport(cert,primary.origin)
    const headers = {'Glow-Node':allowed}
    const manifest = await (await browser.request(primary.origin+'/browser-peers',{method:'GET',headers})).json()
    function dial(peer,discover) {
        const link = browserLink(client,peer,()=>{},{...browser,discover})
        links.push(link)
        link.enable(true)
    }
    dial(manifest.peers[0],discovery(client,manifest.peers,manifest.discoveryOrigins,dial))
    await until(()=>client.resources().length === 1)
    app = await start(options)
    const remote = node=>node.resources().find(r=>r.owner === id && r.type === 'Screen')
    await until(()=>remote(client) && remote(primary.node))
    assert.equal(links[1].peer.origin,origin)
    assert.equal(app.node.identity.id,id)
    // Generic invoke is insufficient even when the primary initiated discovery.
    await assert.rejects(primary.node.call(remote(primary.node),'GetInfo'),/AccessDenied/)
    const post = {method:'POST',headers}
    assert.equal((await browser.request(origin+'/admit',{method:'OPTIONS',headers})).status,204)
    assert.equal((await transport(cert,'https://unknown.example').request(origin+'/admit',post)).status,403)
    assert.equal((await browser.request(origin+'/admit',{...post,headers:{'Glow-Node':machine.identity.id}})).status,403)
    assert.equal((await browser.request(origin+'/admit',{...post,headers:{'Glow-Node':'a'.repeat(64)}})).status,403)

    viewer = await connect(machine,{id,prefix,origin,ca:cert})
    await until(()=>remote(machine))
    const watch = await machine.call(remote(machine),'Watch')
    assert.equal((await watch.next()).value.keyboard,false)
    watch.cancel()
    const view = await machine.call(remote(machine),'Present',jpeg)
    const blob = (await frames(view.video,view.geometry).next()).value
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),data)
    await assert.rejects(machine.call(remote(machine),'ConnectInput',{session:view.session}),/AccessDenied/)
    const resource = remote(client)
    const call = (name,args)=>client.call(resource,name,args)
    assert.equal((await call('GetInfo')).keyboard,true)
    await assert.rejects(call('ConnectInput',{session:view.session}),/AccessDenied/)
    const {session,video} = await call('Present',{profile:'glow.avc.annexb.v1',fps:30})
    assert.equal((await video.next()).value.data.length,56000)
    assert.equal((await machine.call(remote(machine),'GetInfo')).profile,jpeg.profile)
    await assert.rejects(machine.call(remote(machine),'EndPresentation',{session}),/AccessDenied/)
    const writer = await call('ConnectInput',{session})
    links[0].enable(false)
    await writer.write({sequence:1n,revision:1n,event:{tag:5,value:{code:'KeyG',down:true,text:'g'}}})
    await until(()=>events.length === 1)
    assert.equal(events[0].kind,'G')
    links[1].enable(false)
    await until(()=>events.length === 2)
    assert.equal(events[1].down,false)
    await app.close()
    app = undefined
    await until(()=>!remote(primary.node))
    await viewer.ended
    app = await start({...options,peers:[options.peers[0],{...options.peers[1],screenAccess:'control'}]})
    await until(()=>remote(primary.node)?.host > resource.host)
    assert.equal(app.node.identity.id,id)
    assert.equal(app.node.directory().length,1)
    viewer = await connect(machine,{id,prefix,origin,ca:cert})
    await until(()=>remote(machine)?.host > resource.host)
    const fresh = remote(machine)
    assert.equal((await machine.call(fresh,'GetInfo')).pointer,true)
    await assert.rejects(machine.call(fresh,'ConnectInput',{session:view.session}),/AccessDenied/)
    const current = await machine.call(fresh,'Present',jpeg)
    const control = await machine.call(fresh,'ConnectInput',{session:current.session})
    await control.write({sequence:1n,revision:1n,event:{tag:1,value:{x:0.25,y:0.5}}})
    await until(()=>events.length === 3)
    assert.equal(events[2].x,0.25)
    await machine.call(fresh,'EndPresentation',{session:current.session})
})
