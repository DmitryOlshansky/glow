import {it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, mkdtempSync, rmSync} from 'node:fs'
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
    client.reconcile(peer,2,[resource])
    assert.throws(() => client.reconcile(peer,1,[]),/revision/)
    assert.throws(() => client.reconcile(peer,2,[]),/Contradictory/)
    assert.throws(() => client.reconcile(peer,3,[resource,resource]),/Invalid resource/)
    assert.equal(client.version(peer.id),2)
    detach()
    assert.equal(client.resources().length,1)
    assert.throws(() => client.install({...peer,id:'other'},()=>{}),/conflict/)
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
