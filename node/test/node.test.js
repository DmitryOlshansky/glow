import {connect} from '../src/peers.js'
import {browserLink,discovery} from '../src/browser.js'
import {it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {request} from 'node:https'
import {setTimeout as delay} from 'node:timers/promises'
import WebSocket from 'ws'
import {compile,hex} from '../../firefly/src/idl/index.js'
import {encodeDatagram} from '../../firefly/src/rpc/index.js'
import {createNode,address,namespace} from '../src/core.js'
import {attach,identity,protocol} from '../src/link.js'
import {start} from '../src/server.js'

const schema = compile(readFileSync(new URL('../../firefly/storage.firefly',import.meta.url),'utf8'))
const prefix = 'fd00:2::/64'
const allow = () => true
async function browser() {
    return createNode({schema,prefix,identity:await identity()})
}
async function waitFor(test) {
    for (let i=0;i<150;i++) {
        if (test()) return
        await delay(10)
    }
    assert.fail('Condition timed out')
}
async function grant(app,client) {
    const res = await fetch(app.origin+'/admit',{method:'POST',
        headers:{origin:app.origin,'glow-node':client.identity.id}})
    assert.equal(res.status,200)
    return res.json()
}
function dial(app,client,ticket,options={}) {
    const socket = new WebSocket(app.origin.replace('http','ws')+'/glow/'+ticket.ticket,
        protocol,{origin:app.origin,...options})
    const link = attach(client,socket,{initiator:true,...ticket})
    return {link,socket}
}

it('routes local RPC and validates resource ownership, snapshots and prefixes',async () => {
    const client = await browser()
    const resource = await client.publish({host:3,name:'Local',type:'Log[String]',
        authorize:allow,disclose:allow,invoke:() => 5n})
    assert.equal(await client.call(resource,'First'),5n)
    assert.equal(resource.address,'fd00:2::3')
    assert.throws(() => address('fd00:2::1/64',1))
    assert.equal(namespace('fd00:2::ffff'),'fd00:2::/64')
    await assert.rejects(client.call({...resource,address:'fd00:4::1'},'First'),/No direct route/)
    const peer = {prefix:'fd00:3::/64',id:(await identity()).id}
    const detach = client.install(peer,() => {})
    client.reconcile(peer,2,[{...resource,address:'fd00:3::3'}])
    assert.throws(() => client.reconcile(peer,1,[]),/revision/)
    assert.throws(() => client.reconcile(peer,2,[]),/Contradictory/)
    assert.throws(() => client.reconcile(peer,3,[1,2].map(() => ({...resource,address:'fd00:3::3'}))),/Invalid resource/)
    assert.equal(client.version(peer.id),2)
    detach()
    assert.equal(client.resources().length,1)
    assert.throws(() => client.install({...peer,id:'e'.repeat(64)},()=>{}),/conflict/)
})

it('only delivers complete datagrams belonging to an admitted source and local destination',async () => {
    const client = await browser()
    const peer = {prefix:'fd00:3::/64',id:(await identity()).id}
    const replies = []
    const detach = client.install(peer,bytes => replies.push(bytes))
    const record = await client.publish({host:1,name:'Test',type:'Log[String]',
        authorize:allow,disclose:allow,invoke:() => 0n})
    const bytes = Uint8Array.from([1,0,0,0,0,0,0,0,...(await schema.call(record.type,'First')).compact])
    const packet = (from,to) => encodeDatagram({from:{address:from,port:40000},to:{address:to,port:5050},bytes})
    const good = packet('fd00:3::',record.address)
    good[0] = 0x6f
    for (const data of [packet('fd00:4::',record.address),packet('fd00:3::','fd00:5::1'),good.slice(0,-1)])
        await client.deliver(peer.id,peer.prefix,data)
    await client.deliver('stranger',peer.prefix,good)
    assert.equal(replies.length,0)
    await client.deliver(peer.id,peer.prefix,good)
    assert.equal(replies.length,1)
    detach()
})

it('discovers and invokes providers in both directions and reconnects with a fresh session',{timeout:6000},async t => {
    const app = await start()
    t.after(app.close)
    const client = await browser()
    await client.publish({host:7,type:'Log[String]',name:'Browser journal',
        authorize:(_,__,ctx) => ctx.principal === app.node.identity.id,disclose:allow,invoke:() => 17n})
    const open = async () => {
        const {link} = dial(app,client,await grant(app,client))
        await link.ready
        await waitFor(() => client.resources().length === 2 && app.node.resources().length === 2)
        return link
    }
    const link = await open()
    const remote = client.resources().find(r => r.owner === app.node.identity.id)
    assert.equal(remote.typeId,hex(schema.typeId('Log[String]')))
    assert.equal(await app.node.call(app.node.resources()[1],'First'),17n)
    await client.call(remote,'Append',{value:'browser → node'})
    const reader = await client.call(remote,'Follow',{offset:0n})
    assert.deepEqual(await Array.fromAsync(reader),['Node started','browser → node'])
    const pending = await client.call(remote,'Follow',{offset:0n})
    link.close()
    await assert.rejects(pending.next(),/transport lost/)
    await waitFor(() => app.node.resources().length === 1)
    assert.equal(client.resources().length,1)
    const fresh = await open()
    assert.deepEqual(await Array.fromAsync(await client.call(remote,'Follow',{offset:1n})),['browser → node'])
    fresh.close()
})

it('enforces same-origin grants, signed channel binding, single-use tickets and record classes',{timeout:5000},async t => {
    const app = await start()
    t.after(app.close)
    const client = await browser()
    const res = await fetch(app.origin+'/admit',{method:'POST',headers:{origin:'https://example.invalid','glow-node':client.identity.id}})
    assert.equal(res.status,403)
    assert.equal((await fetch(app.origin+'/.glow-node-key.json')).status,404)
    assert.equal((await fetch(app.origin+'/firefly/src/streams/libp2p.js')).status,200)
    const ticket = await grant(app,client)
    const bad = dial(app,client,{...ticket,binding:'a'.repeat(64)})
    await assert.rejects(bad.link.ready)
    assert.equal(client.resources().length,0)
    await assert.rejects(dial(app,client,ticket).link.ready)
    const {link,socket} = dial(app,client,await grant(app,client))
    await link.ready
    socket.send(Uint8Array.of(4,1))
    await link.ended
    assert.equal(client.resources().length,0)
})

it('uses a verified TLS certificate and pinned browser key over WSS',{timeout:8000},async t => {
    const dir = mkdtempSync(join(tmpdir(),'glow-test-'))
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'],
        {cwd:dir,stdio:'ignore'})
    const cert = readFileSync(join(dir,'cert'))
    const client = await browser()
    const app = await start({allowed:client.identity.id,tls:{cert,key:readFileSync(join(dir,'key'))}})
    t.after(app.close)
    function post(id) {
        return new Promise((resolve,reject) => {
            request(app.origin+'/admit',{method:'POST',ca:cert,headers:{origin:app.origin,'Glow-Node':id}},res => {
                let body = ''
                res.on('data',b => body += b)
                res.on('end',() => resolve({status:res.statusCode,body}))
            }).on('error',reject).end()
        })
    }
    assert.equal((await post((await identity()).id)).status,403)
    const {link} = dial(app,client,JSON.parse((await post(client.identity.id)).body),{ca:cert})
    await link.ready
    await waitFor(() => client.resources().length === 1)
    assert.equal(await client.call(client.resources()[0],'First'),0n)
    link.close()
})

it('reconciles new publications, marks stale paths suspect and expires silent peers',{timeout:5000},async t => {
    const a = await browser()
    const b = createNode({schema,identity:await identity(),prefix:'fd00:1::/64'})
    class Channel extends EventTarget {
        protocol = protocol
        readyState = 1
        send(bytes) {
            if (this.silent) return
            setTimeout(() => this.other.dispatchEvent(new MessageEvent('message',{data:bytes.slice().buffer})),1)
        }
        close() { this.readyState = 3 }
    }
    const left = new Channel(), right = new Channel()
    left.other = right
    right.other = left
    let time = 0
    const config = {interval:30,binding:'b'.repeat(64),now:() => time}
    const link = attach(a,left,{...config,initiator:true,expected:{id:b.identity.id,prefix:b.prefix}})
    const peer = attach(b,right,{...config,initiator:false,expected:{id:a.identity.id,prefix:a.prefix}})
    t.after(() => { link.close(); peer.close() })
    await Promise.all([link.ready,peer.ready])
    await waitFor(() => a.version(b.identity.id) === 0)
    await b.publish({host:2,name:'New log',type:'Log[String]',authorize:allow,disclose:allow,invoke:()=>0n})
    await waitFor(() => a.resources().length === 1)
    right.silent = true
    await delay(20)
    time = 100
    await waitFor(() => link.state === 'suspect')
    right.silent = false
    await waitFor(() => link.state === 'active')
    right.silent = true
    await delay(20)
    time = 300
    assert.equal(await link.ended,'Heartbeat expired')
    assert.equal(a.resources().length,0)
    assert.equal(a.version(b.identity.id),1)
})

it('limits browser admission to configured origins and binds each upgrade to its issuer',async t => {
    const origin = 'https://shell.example'
    const app = await start({browserOrigins:[origin]})
    t.after(app.close)
    const client = await browser()
    const admit = (method,extra) => fetch(app.origin+'/admit',{method,
        headers:{origin,'glow-node':client.identity.id,...extra}})
    const preflight = await admit('OPTIONS')
    assert.equal(preflight.status,204)
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin)
    assert.match(preflight.headers.get('access-control-allow-headers'),/Glow-Prefix/)
    assert.equal((await admit('OPTIONS',{origin:'https://other.example'})).status,403)
    assert.equal((await admit('POST',{'glow-peer':'1'})).status,403)
    assert.equal((await admit('POST',{'glow-prefix':'fd00:7::/64'})).status,409)
    const reply = await admit('POST',{'glow-prefix':client.prefix})
    assert.equal(reply.headers.get('access-control-allow-origin'),origin)
    const ticket = await reply.json()
    await assert.rejects(dial(app,client,ticket).link.ready)
    const {link} = dial(app,client,ticket,{origin})
    await link.ready
    link.close()
})

it('discovers and invokes same-named journals independently across browser connections',{timeout:8000},async t => {
    const client = await browser()
    const origin = 'https://shell.example'
    const apps = []
    const links = []
    t.after(async () => {
        for (const link of links) link.enable(false)
        await Promise.all(apps.map(app => app.close()))
    })
    for (const net of [10,20,30]) apps.push(await start({prefix:'fd00:'+net+'::/64',browserOrigins:[origin]}))
    const targets = apps.map(app => ({origin:app.origin,id:app.node.identity.id,prefix:app.node.prefix}))
    const shell = await start({browserPeers:targets.map(p => ({...p,ca:'private config'}))})
    t.after(shell.close)
    const manifest = await (await fetch(shell.origin+'/browser-peers',{headers:{'Glow-Node':client.identity.id}})).json()
    assert.deepEqual(manifest.peers.slice(1),targets)
    assert.equal(manifest.prefix,client.prefix)
    const sockets = new Map()
    const transport = {
        request:(url,opts) => fetch(url,{...opts,headers:{...opts.headers,origin}}),
        open(url,protocol) {
            const socket = new WebSocket(url,protocol,{origin})
            sockets.set(new URL(url).host,socket)
            return socket
        }
    }
    for (const peer of targets) {
        const link = browserLink(client,peer,()=>{},transport)
        links.push(link)
        link.enable(true)
    }
    await waitFor(() => client.resources().length === 3)
    const journals = targets.map(p => client.resources().find(r => r.owner === p.id))
    await Promise.all(journals.map(async r => {
        await client.call(r,'Append',{value:r.address})
        const reader = await client.call(r,'Follow',{offset:1n})
        assert.deepEqual(await Array.fromAsync(reader),[r.address])
    }))
    links[1].enable(false)
    assert.equal(client.resources().length,2)
    await assert.rejects(client.call(journals[1],'First'),/No direct route/)
    assert.equal(await client.call(journals[2],'First'),0n)
    apps[1].node.update(1,'Changed while offline')
    links[1].enable(true)
    await waitFor(() => client.resources().some(r => r.name === 'Changed while offline'))
    sockets.get(new URL(targets[0].origin).host).terminate()
    await waitFor(() => links[0].state === 'retrying')
    await waitFor(() => client.resources().length === 3)
    apps[2].node.remove(1)
    await waitFor(() => client.resources().length === 2)
    links[2].enable(false)
    const wrong = browserLink(client,{...targets[2],id:targets[0].id},()=>{},transport)
    links.push(wrong)
    wrong.enable(true)
    await waitFor(() => wrong.state === 'retrying')
    assert.match(wrong.error,/Unexpected peer grant/)
})

it('introduces authenticated neighbors on admission and late join, preserving manual disconnects',{timeout:8000},async t => {
    const client = await browser()
    const endpoints = [], links = [], machines = []
    t.after(async () => {
        for (const link of links) link.enable(false)
        for (const link of machines) link.close()
        await Promise.all(endpoints.map(app => app.close()))
    })
    const origin = 'https://shell.example'
    for (const n of [10,20,30]) endpoints.push(await start({prefix:'fd00:'+n+'::/64',browserOrigins:[origin]}))
    const peers = endpoints.map(({node,origin},i) => ({
        id:node.identity.id,prefix:node.prefix,browserOrigin:i === 2 ? undefined : origin
    }))
    const primary = await start({peers})
    endpoints.push(primary)
    const manifest = await (await fetch(primary.origin+'/browser-peers',{
        headers:{'Glow-Node':client.identity.id}
    })).json()
    assert.equal(manifest.peers.length,1)
    assert.deepEqual(manifest.discoveryOrigins,endpoints.slice(0,2).map(p => p.origin))
    const [seed] = manifest.peers
    machines.push(await connect(endpoints[0].node,seed),await connect(endpoints[2].node,seed))
    function dialPeer(peer,discover) {
        const source = peer === seed ? primary.origin : origin
        const link = browserLink(client,peer,()=>{},{
            discover,
            request:(url,opts) => fetch(url,{...opts,headers:{...opts.headers,origin:source}}),
            open:(url,protocol) => new WebSocket(url,protocol,{origin:source})
        })
        links.push(link)
        link.enable(true)
    }
    const discover = discovery(client,manifest.peers,manifest.discoveryOrigins,dialPeer)
    dialPeer(seed,discover)
    await waitFor(() => client.resources().length === 2)
    assert.equal(links[1].peer.id,peers[0].id)
    machines.push(await connect(endpoints[1].node,seed))
    await waitFor(() => client.resources().length === 3)
    const journal = client.resources().find(r => r.owner === peers[1].id)
    assert.equal(await client.call(journal,'First'),0n)
    links[1].enable(false)
    links[0].enable(false)
    assert.equal(client.resources().length,1)
    assert.equal(await client.call(journal,'First'),0n)
    links[0].enable(true)
    await waitFor(() => client.resources().length === 2)
    assert.equal(links.length,3)
    assert.equal(links[1].enabled,false)
    assert.throws(() => discover([peers[2].id,peers[2].prefix,endpoints[2].origin]),/Untrusted/)
    discover([peers[2].id,peers[2].prefix,peers[0].browserOrigin])
    assert.equal(links.length,3)
})

it('restores a numeric resource and streams exact u64 values over the browser link',async t => {
    const dir = mkdtempSync(join(tmpdir(),'glow-explorer-'))
    const keyFile = join(dir,'key')
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    const initial = await start({keyFile,numericLog:true})
    const measurement = initial.node.directory().find(r => r.type === 'Log[u64]')
    await initial.close()
    const app = await start({keyFile,numericLog:true})
    t.after(app.close)
    const client = await browser()
    const {link} = dial(app,client,await grant(app,client))
    await link.ready
    await waitFor(() => client.resources().length === 2)
    const target = client.resources().find(r => r.address === measurement.address)
    assert.equal(target.type,'Log[u64]')
    const max = 2n**64n-1n
    await client.call(target,'Append',{value:max})
    assert.deepEqual(await Array.fromAsync(await client.call(target,'Follow',{offset:0n})),[0n,max])
    link.close()
})

it('learns KeyValue on a browser link and restores typed values and keys across restart',async t => {
    const dir = mkdtempSync(join(tmpdir(),'glow-kv-'))
    const keyFile = join(dir,'key')
    const client = await browser()
    const type = 'KeyValue[Bytes,Optional[u64]]'
    let app = await start({keyFile,collections:[{name:'Samples',type},{name:'Other',type}]})
    t.after(async () => { await app.close(); rmSync(dir,{recursive:true,force:true}) })
    async function open() {
        const {link} = dial(app,client,await grant(app,client))
        await link.ready
        await waitFor(() => client.resources().length === 3)
        return link
    }
    const link = await open()
    const [,samples,other] = client.resources()
    assert.throws(() => schema.type(type),/Unknown/)
    assert.equal(client.schemaFor(samples).methods(type).length,5)
    assert.equal(client.schemaFor(samples).type(type).decl.module,'glow.keyvalue')
    await assert.rejects(client.call({...samples,typeId:'00'},'Count'),/Unrecognized/)
    const key = Uint8Array.of(255,1)
    assert.equal(await client.call(samples,'Get',{key}),null)
    await client.call(samples,'Put',{key,value:null})
    assert.deepEqual(await client.call(samples,'Get',{key}),{some:null})
    const value = {some:2n**64n-1n}
    await client.call(samples,'Put',{key:key.slice(),value})
    assert.equal(await client.call(other,'Count'),0n)
    assert.equal(await client.call(samples,'Count'),1n)
    assert.deepEqual(await Array.fromAsync(await client.call(samples,'Keys')),[key])
    link.close()
    assert.equal(client.schemaFor(samples),schema)
    await app.close()
    app = await start({keyFile})
    const fresh = await open()
    assert.deepEqual(await client.call(samples,'Get',{key}),{some:value})
    assert.equal(await client.call(samples,'Delete',{key}),true)
    assert.equal(await client.call(samples,'Delete',{key}),false)
    fresh.close()
})

it('exchanges schema modules with a machine peer and keeps other routes isolated',async t => {
    const a = await start({browser:false,prefix:'fd00:10::/64'})
    t.after(a.close)
    const b = await start({browser:false,prefix:'fd00:20::/64',
        peers:[{id:a.node.identity.id,prefix:a.node.prefix,invoke:true}],
        collections:[{name:'Index',type:'KeyValue[String,u64]'}]})
    t.after(b.close)
    const link = await connect(a.node,{origin:b.origin,id:b.node.identity.id,prefix:b.node.prefix})
    t.after(() => link.close())
    await waitFor(() => a.node.resources().length === 3)
    const index = a.node.resources().find(r => r.name === 'Index')
    await a.node.call(index,'Put',{key:'a',value:8n})
    assert.deepEqual(await a.node.call(index,'Get',{key:'a'}),{some:8n})
    assert.throws(() => a.node.schemaFor(a.node.directory()[0]).type(index.type),/Unknown/)
    assert.equal(a.node.publicModules.length,1)
})

it('learns a custom value schema with dependencies and streams set members',async t => {
    const dir = mkdtempSync(join(tmpdir(),'glow-records-'))
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    const schemaFiles = [join(dir,'reading.firefly'),join(dir,'units.firefly')]
    writeFileSync(schemaFiles[0],`module demo.reading import demo.units
        @id(0x891c34f454024792900bd5c1a8ad89e3)
        struct Reading { @1 amount: Amount @2 note: String }`)
    writeFileSync(schemaFiles[1],'module demo.units alias Amount = u64')
    const app = await start({schemaFiles,collections:[
        {name:'Samples',type:'KeyValue[String,Reading]'},{name:'Tags',type:'KeySet[String]'}]})
    t.after(app.close)
    const client = await browser()
    const {link} = dial(app,client,await grant(app,client))
    await link.ready
    await waitFor(() => client.resources().length === 3)
    const [,samples,tags] = client.resources()
    const value = {amount:100n,note:'litres'}
    await client.call(samples,'Put',{key:'a',value})
    assert.deepEqual(await client.call(samples,'Get',{key:'a'}),{some:value})
    assert.equal(await client.call(tags,'Add',{key:'a'}),true)
    assert.equal(await client.call(tags,'Add',{key:'a'}),false)
    assert.equal(await client.call(tags,'Contains',{key:'a'}),true)
    assert.deepEqual(await Array.fromAsync(await client.call(tags,'Keys')),['a'])
    assert.equal(await client.call(tags,'Delete',{key:'a'}),true)
    assert.equal(await client.call(tags,'Count'),0n)
    link.close()
})
