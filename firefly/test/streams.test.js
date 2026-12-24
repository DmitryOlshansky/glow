import {it} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {compile, freeze, encode, decode} from '../src/idl/index.js'
import {createSession, bindLibp2p, protocol} from '../src/streams/index.js'
import {createCaller, createProvider, Code} from '../src/rpc/index.js'

const source = freeze(`module test
    struct Row { number:u64 text:String }
    struct Pipe { input:Reader[Bytes] }
    resource Service {
        Download() -> Reader[Row]
        Upload(pipe:Pipe) -> u32
        Sink() -> Writer[Bytes]
    }`)
const schema = compile(source)
const client = {address:'::1', port:1234}
const server = {address:'::2', port:5050}

function pair(options = {}) {
    const a = createSession({schema,peer:'server',send:frame => b.receive(frame),...options})
    const b = createSession({schema:compile(source),peer:'client',send:frame => a.receive(frame),...options})
    return [a,b]
}

function publish(a, name) {
    const {local,transfer} = a.offer(name)
    const batch = a.outgoing()
    const bytes = encode(schema,name,transfer,batch)
    batch.commit()
    assert.throws(() => encode(schema,name,transfer,a.outgoing()),/reused/)
    return {local,bytes}
}
async function attach(b, name, bytes) {
    const batch = b.incoming()
    const remote = decode(schema,name,bytes,batch)
    await batch.commit()
    return remote
}

it('delivers bounded records in order and blocks a writer until the reader grants credit', async () => {
    const [a,b] = pair({limit:64})
    const {local:writer,bytes} = publish(a,'Reader[Row]')
    const row = {number:1n,text:'π'}
    let sent = false
    const first = writer.write(row).then(() => { sent = true })
    const reader = await attach(b,'Reader[Row]',bytes)
    await delay(5)
    assert.equal(sent,false)
    await assert.rejects(writer.write(row),/Concurrent/)
    assert.deepEqual(await reader.next(),{done:false,value:row})
    await first
    const next = reader.next()
    await writer.write({number:2n,text:'second'})
    assert.equal((await next).value.number,2n)
    await writer.close()
    assert.deepEqual(await reader.next(),{done:true})
    await assert.rejects(writer.write(row),/completed/)
    assert.equal(a.size+b.size,0)
})

it('allows empty streams, zero-byte Unit items and a maximum-sized item', async () => {
    for (const [name,items] of [['Writer[Unit]',[]],['Writer[Unit]',[undefined,undefined]],
        ['Writer[Bytes]',[Uint8Array.of(1,2,3),new Uint8Array()]]]) {
        const [a,b] = pair({limit:4})
        const {local:reader,bytes} = publish(a,name)
        const writer = await attach(b,name,bytes)
        if (name === 'Writer[Bytes]') await assert.rejects(writer.write(new Uint8Array(4)),/large/)
        const consume = Array.fromAsync(reader)
        for (const item of items) await writer.write(item)
        await writer.close()
        assert.deepEqual(await consume,items)
    }
})

it('enforces policy, capacity, type, role, single attachment and audience', async () => {
    assert.throws(() => pair({policy:'lossy'}),/policy/)
    const [a,b] = pair({capacity:1})
    const {local,bytes} = publish(a,'Reader[u8]')
    assert.throws(() => a.offer('Reader[u8]'),/capacity/)
    await assert.rejects(attach(b,'Writer[u8]',bytes),/Incompatible/)
    await assert.rejects(attach(b,'Reader[u16]',bytes),/Incompatible/)
    const [,other] = pair({capacity:1})
    await assert.rejects(attach(other,'Reader[u8]',bytes),/reset/)
    const reader = await attach(b,'Reader[u8]',bytes)
    await assert.rejects(attach(b,'Reader[u8]',bytes))
    reader.cancel()
    assert.equal(local.state,'aborted')
    await assert.rejects(attach(b,'Reader[u8]',bytes),/reset/)
    assert.equal(a.size+b.size,0)
})

it('expires unpublished handles and idle attachments and fails on channel loss', async () => {
    const [a,b] = pair({ttl:15,idle:15})
    const expired = publish(a,'Reader[Bytes]')
    await delay(35)
    await assert.rejects(expired.local.ready,/expired/)
    await assert.rejects(attach(b,'Reader[Bytes]',expired.bytes),/reset/)
    const idle = publish(a,'Reader[Bytes]')
    const reader = await attach(b,'Reader[Bytes]',idle.bytes)
    await delay(35)
    await assert.rejects(reader.next(),/expired|reset/)
    const stream = publish(a,'Reader[Unit]')
    const remote = await attach(b,'Reader[Unit]',stream.bytes)
    const waiting = remote.next()
    b.disconnect()
    a.disconnect()
    await assert.rejects(waiting,/transport lost/)
    assert.equal(a.size+b.size,0)
})

it('propagates cancelling a blocked writer and resetting a waiting reader', async () => {
    const [a,b] = pair()
    for (const cancel of [true,false]) {
        const {local,bytes} = publish(a,'Reader[u8]')
        const remote = await attach(b,'Reader[u8]',bytes)
        if (cancel) {
            const blocked = local.write(42)
            remote.cancel()
            await assert.rejects(blocked,/cancelled/)
        } else {
            const pending = remote.next()
            local.reset()
            await assert.rejects(pending,/reset/)
        }
        assert.equal(a.size+b.size,0)
    }
})

async function rpc(invoke, {authorize = () => true, dropFirst = false} = {}) {
    const [a,b] = pair()
    const caller = createCaller({schema,local:client,streams:a,
        send:d => provider.receive({...d,verified:true,principal:'client'})})
    const provider = await createProvider({schema:compile(source),local:server,streams:b,
        resources:['Service'], authorize,disclose:() => true,invoke:(call,args) => invoke(b,args,call),
        send:d => {
            if (dropFirst) { dropFirst = false; return }
            return caller.receive({...d,verified:true,principal:'server'})
        }})
    return {a,b,caller}
}

it('replays a lost RPC reply without creating a second subscription', async () => {
    let calls = 0, writer
    const {caller,a,b} = await rpc(session => {
        calls++
        const offer = session.offer('Reader[Row]')
        writer = offer.local
        return offer.transfer
    },{dropFirst:true})
    const op = await schema.call('Service','Download')
    await assert.rejects(caller.invoke(server,op,{}, {peer:'wrong'}),{code:Code.UnsupportedType})
    const reader = await caller.invoke(server,op,{}, {peer:'server',retry:true,timeout:2000})
    const received = Array.fromAsync(reader)
    await writer.write({number:2n,text:'data'})
    await writer.close()
    assert.deepEqual(await received,[{number:2n,text:'data'}])
    assert.equal(calls,1)
    assert.equal(a.size+b.size,0)
})

it('transfers nested RPC arguments only after authorization', async () => {
    for (const approved of [true,false]) {
        let called = false
        const {a,b,caller} = await rpc(async (_,args) => {
            called = true
            let count = 0
            for await (const bytes of args.pipe.input) count += bytes.length
            return count
        },{authorize:(_,args) => {
            assert.equal(args.pipe.input.state,'created')
            return approved
        }})
        const op = await schema.call('Service','Upload')
        const {local,transfer} = a.offer('Reader[Bytes]')
        const result = caller.invoke(server,op,{pipe:{input:transfer}},{peer:'server'})
        if (approved) {
            await local.write(Uint8Array.of(1,2))
            await local.close()
            assert.equal(await result,2)
        } else {
            await assert.rejects(result,{code:Code.AccessDenied})
            assert.equal(local.state,'created')
            local.reset()
        }
        assert.equal(called,approved)
        assert.equal(a.size+b.size,0)
    }
})

it('transfers a producing endpoint in a result', async () => {
    let reader
    const {caller} = await rpc(session => {
        const offer = session.offer('Writer[Bytes]')
        reader = offer.local
        return offer.transfer
    })
    const writer = await caller.invoke(server,await schema.call('Service','Sink'),{},{peer:'server'})
    const receive = Array.fromAsync(reader)
    await writer.write(Uint8Array.of(9))
    await writer.close()
    assert.deepEqual(await receive,[Uint8Array.of(9)])
})

it('unblocks an in-flight write when a transport stalls and then disconnects', async () => {
    const a = createSession({schema,peer:'server',send:frame => {
        if (frame[0] === 4) return new Promise(() => {})
        b.receive(frame)
    }})
    const b = createSession({schema,peer:'client',send:frame => a.receive(frame)})
    const {local,bytes} = publish(a,'Reader[u8]')
    const remote = await attach(b,'Reader[u8]',bytes)
    const pending = remote.next()
    const writing = local.write(7)
    await delay(1)
    a.disconnect()
    b.disconnect()
    await assert.rejects(writing,/transport lost/)
    await assert.rejects(pending,/transport lost/)
})

it('handles fragmented libp2p frames, waits for drain and closes on malformed framing', async () => {
    let count = 0
    const queues = [new TransformStream(),new TransformStream()]
    const sinks = queues.map(q => q.writable.getWriter())
    function channel(i) {
        return {
            protocol,
            [Symbol.asyncIterator]: () => queues[i].readable[Symbol.asyncIterator](),
            send(bytes) {
                this.drain = Promise.all([sinks[1-i].write(bytes.slice(0,1)),sinks[1-i].write(bytes.slice(1))])
                return false
            },
            onDrain() { count++; return this.drain },
            abort(error) { this.error = error }
        }
    }
    const left = channel(0), right = channel(1)
    const a = bindLibp2p(left,{schema,peer:'server'})
    const b = bindLibp2p(right,{schema,peer:'client'})
    const {local,bytes} = publish(a.session,'Reader[Bytes]')
    const reader = await attach(b.session,'Reader[Bytes]',bytes)
    const data = new Uint8Array(512).fill(42)
    const read = Array.fromAsync(reader)
    await local.write(data)
    await local.close()
    assert.deepEqual(await read,[data])
    assert.ok(count >= 5)
    await sinks[0].write(Uint8Array.of(0x91,0))
    await a.done
    assert.match(left.error.message,/length/)
    await sinks[1].close()
    await b.done
    assert.equal(b.session.closed,true)
})

it('multiplexes independently and preserves boundaries when one reader is stalled', async () => {
    const [a,b] = pair()
    const first = publish(a,'Reader[u8]'), second = publish(a,'Reader[u8]')
    const paused = await attach(b,'Reader[u8]',first.bytes)
    const active = await attach(b,'Reader[u8]',second.bytes)
    const blocked = first.local.write(1)
    const values = Array.fromAsync(active)
    for (const n of [2,3,4]) await second.local.write(n)
    await second.local.close()
    assert.deepEqual(await values,[2,3,4])
    assert.equal(a.size,1)
    assert.equal((await paused.next()).value,1)
    await blocked
    await first.local.close()
    assert.equal(a.size+b.size,0)
})

it('rejects unsolicited or malformed data and releases both endpoints', async () => {
    for (const unsolicited of [true,false]) {
        let id
        const a = createSession({schema,peer:'server',send:frame => {
            id = frame.slice(1,17)
            b.receive(frame)
        }})
        const b = createSession({schema,peer:'client',send:frame => a.receive(frame)})
        const {local,bytes} = publish(a,'Reader[bool]')
        const reader = await attach(b,'Reader[bool]',bytes)
        const pending = unsolicited ? null : reader.next()
        await Promise.resolve()
        b.receive(Uint8Array.of(4,...id,2))
        await assert.rejects(pending ?? reader.next(),unsolicited ? /protocol/ : /Invalid stream item/)
        assert.equal(local.state,'aborted')
        assert.equal(a.size+b.size,0)
    }
})

it('stages multiple endpoint fields without consuming tokens on failed encoding', async () => {
    const [a,b] = pair()
    const {local,transfer} = a.offer('Reader[u8]')
    assert.throws(() => encode(schema,'List[Reader[u8]]',[transfer,transfer],a.outgoing()),/reused/)
    const batch = a.outgoing()
    const bytes = encode(schema,'Reader[u8]',transfer,batch)
    batch.commit()
    const reader = await attach(b,'Reader[u8]',bytes)
    await local.close()
    assert.equal((await reader.next()).done,true)
})
