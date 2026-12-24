import {it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {compile, freeze, hex, unhex, encodeArguments} from '../src/idl/index.js'
import {concat} from '../src/idl/wire.js'
import {createCaller, createProvider, header, errorPacket, parsePacket, Kind, Code,
    MAX_ID, invocationIds, RpcError} from '../src/rpc/index.js'

const source = readFileSync(new URL('../storage.firefly', import.meta.url), 'utf8')
const schema = compile(source)
const client = {address: '2001:db8::2', port: 42001}
const server = {address: '2001:db8::1', port: 5050}
const addr = unhex('20010db8000000000000000000000001')
const codec = {addressOf: v => v, resolveAddress: bytes => bytes}
const append = await schema.call('Log[u64]', 'Append')
const create = await schema.call('LogFactory', 'Create', ['u64'])
const first = await schema.call('Log[u64]', 'First')
const notifications = new Set([append.method.id])
const inbound = bytes => ({from: client, to: server, verified: true, bytes})
const response = bytes => ({from: server, to: client, verified: true, bytes})
const request = (id, value = 300n) => inbound(concat(header(Kind.CALL, id),
    append.compact, encodeArguments(schema, append, {value})))
const allow = () => true
const caller = options => createCaller({schema, local: client, codec, notifications,
    nextId: invocationIds(42n), ...options})
const provider = options => createProvider({schema: compile(source), local: server,
    resources: ['LogFactory','Log[u64]'], codec, notifications, authorize: allow, disclose: allow,
    invoke: () => undefined, send: () => {}, ...options})

it('preserves all ID bits, skips zero and discards malformed control packets', () => {
    const next = invocationIds(MAX_ID)
    assert.equal(next(), MAX_ID)
    assert.equal(next(), 1n)
    assert.equal(parsePacket(unhex('ffffffffffffff3f')).id, MAX_ID)
    assert.equal(hex(header(Kind.CANCEL,42n)), '2a00000000000060')
    assert.equal(hex(errorPacket(43n,Code.AmbiguousSelector)), '2b0000000000004002')
    assert.throws(() => header(Kind.RETURN,0n))
    assert.throws(() => header(Kind.CALL,MAX_ID + 1n))
    for (const data of ['00','0000000000000020','010000000000006000','01000000000000408100',
        '010000000000004000','01000000000000400100','01000000000000a0'])
        assert.equal(parsePacket(unhex(data)), undefined)
})

it('matches every request and return example across two independent schemas', async () => {
    const packets = []
    const c = caller({send: d => {
        packets.push(hex(d.bytes))
        return p.receive({...d, verified:true})
    }})
    const p = await provider({
        invoke(call, args) {
            if (call.method.name === 'Append') assert.equal(args.value, 300n)
            else {
                assert.equal(args.name,'events')
                assert.equal(call.result.args[0].name,'u64')
                return addr
            }
        },
        send(d) {
            packets.push(hex(d.bytes))
            c.receive({...d, verified:true})
        }
    })
    assert.equal(await c.invoke(server,append,{value:300n},{mode:'compact'}), undefined)
    for (const mode of ['compact','extended'])
        assert.deepEqual(await c.invoke(server,create,{name:'events'},{mode}), addr)
    assert.deepEqual(packets, [
        '2a000000000000008c0ee915d34e8e3e2c01000000000000','2a00000000000020',
        '2b00000000000000d08897586a69604209066576656e7473','2b00000000000020'+hex(addr),
        '2c00000000000080ffeeddccbbaa99887766554433221100e0102132435465768798a9bacbdcedfe0f09066576656e7473',
        '2c00000000000020'+hex(addr)
    ])
    assert.equal(c.pending,0)
})

it('accepts only a well-formed reply from the expected endpoints and context', async () => {
    const c = caller({send: () => {}})
    const result = c.invoke(server,first,{}, {peer:'provider'})
    const ok = {...response(concat(header(Kind.RETURN,42n),unhex('0100000000000000'))), principal:'provider'}
    for (const patch of [{verified:false},{truncated:true},{principal:'other'},{from:client},{to:server},
        {from:{...server,port:5051}},{bytes:header(Kind.RETURN,42n)}, {bytes:errorPacket(43n,1n)}])
        c.receive({...ok,...patch})
    assert.equal(c.pending,1)
    c.receive(ok)
    c.receive({...ok,bytes:errorPacket(42n,1n)})
    assert.equal(await result,1n)
    const failure = c.invoke(server,first)
    c.receive(response(errorPacket(43n,999n)))
    await assert.rejects(failure,{code:999n,outcomeUnknown:true})
})

it('reserves before execution, rejects conflicts, rechecks disclosure and retains through 60s', async () => {
    let count = 0, time = 0, visible = true
    const sent = [], gate = Promise.withResolvers()
    const p = await provider({capacity:1, now:() => time, disclose:() => visible,
        invoke:async () => { count++; await gate.promise },
        send:d => { sent.push(hex(d.bytes)); d.bytes.fill(0) }})
    const running = p.receive(request(1n))
    await p.receive(request(1n))
    await p.receive(request(2n))
    gate.resolve()
    await running
    await p.receive(request(1n,301n))
    await p.receive(inbound(concat(header(Kind.CALL_EXTENDED,1n),append.extended,unhex('2c01000000000000'))))
    visible = false
    await p.receive(request(1n))
    assert.equal(sent.length,1)
    visible = true
    time = 60000
    await p.receive(request(1n))
    assert.equal(count,1)
    assert.deepEqual(sent,['0100000000000020','0100000000000020'])
    time++
    await p.receive(request(1n))
    assert.equal(count,2)
})

it('retries the identical packet after a lost reply and executes once', async () => {
    const packets = []
    let executions = 0, replies = 0
    const c = caller({send: d => {
        packets.push(hex(d.bytes))
        return p.receive({...d,verified:true})
    }})
    const p = await provider({invoke:() => { executions++ },send:d => {
        if (++replies > 1) c.receive({...d,verified:true})
    }})
    await c.invoke(server,append,{value:300n},{retry:true,timeout:2000})
    assert.equal(executions,1)
    assert.deepEqual(packets,[packets[0],packets[0]])
})

it('rejects invalid calls before application logic and caches errors', async () => {
    const codes = []
    let executions = 0
    const p = await provider({authorize:() => false,invoke:() => executions++,
        send:d => codes.push(parsePacket(d.bytes).code)})
    await p.receive({...request(1n),truncated:true})
    await p.receive({...request(1n),verified:false})
    await p.receive(request(1n))
    await p.receive(request(1n))
    await p.receive(inbound(concat(header(Kind.CALL,2n),new Uint8Array(8))))
    await p.receive(inbound(concat(header(Kind.CALL,3n),append.compact,[1])))
    const follow = await schema.call('Log[u64]','Follow')
    await p.receive(inbound(concat(header(Kind.CALL,4n),follow.compact,new Uint8Array(8))))
    await p.receive(inbound(concat(header(Kind.CALL,5n),create.selector,[0x80],new Uint8Array(16))))
    assert.equal(executions,0)
    assert.deepEqual(codes,[5n,5n,1n,3n,4n,4n])
})

it('requires explicit Unit notification permission on both sides and sends no replies', async () => {
    let count = 0, replies = 0
    const p = await provider({invoke:() => { count++ },send:() => replies++})
    const c = caller({send:d => {
        assert.equal(hex(d.bytes.slice(0,8)),'0000000000000080')
        return p.receive({...d,verified:true})
    }})
    await c.notify(server,append,{value:1n})
    await p.receive(request(0n))
    await p.receive(inbound(concat(header(Kind.CALL,0n),first.compact)))
    await p.receive(inbound(header(Kind.CALL,0n)))
    await assert.rejects(c.notify(server,first))
    await assert.rejects(caller({notifications:new Set()}).notify(server,append,{value:1n}))
    assert.equal(c.pending,0)
    assert.equal(count,2)
    assert.equal(replies,0)
})

it('matches cancellation to the original caller context and reports local uncertainty', async () => {
    const started = Promise.withResolvers(), completed = Promise.withResolvers()
    const abort = new AbortController()
    const p = await provider({
        async invoke(call,args,{signal}) {
            started.resolve(signal)
            await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
            throw new RpcError(Code.Cancelled)
        },
        send:d => completed.resolve(parsePacket(d.bytes))
    })
    const c = caller({send:d => p.receive({...d,verified:true,principal:'a'})})
    const waiting = c.invoke(server,append,{value:10n},{signal:abort.signal})
    const signal = await started.promise
    await p.receive({...inbound(header(Kind.CANCEL,42n)),principal:'b'})
    assert.equal(signal.aborted,false)
    abort.abort()
    await assert.rejects(waiting,{code:Code.OutcomeUnknown})
    assert.equal(c.pending,0)
    assert.equal((await completed.promise).code,Code.Cancelled)
})

it('enforces packet limits and abandons unanswered calls', async () => {
    const c = caller({send:() => {},maxBytes:16})
    await assert.rejects(c.invoke(server,append,{value:2n}),/too large/)
    await assert.rejects(c.invoke(server,first,{}, {mode:'compact',timeout:10}),{outcomeUnknown:true})
    assert.equal(c.pending,0)
    const s = compile(freeze('module sample resource R { Read() -> Bytes }'))
    const op = await s.call('R','Read')
    const p = await provider({schema:s,resources:['R'],maxBytes:16,invoke:() => new Uint8Array(8),
        send:d => { reply = parsePacket(d.bytes) }})
    let reply
    await p.receive(inbound(concat(header(Kind.CALL,1n),op.compact)))
    assert.equal(reply.code,Code.ResponseTooLarge)
})

it('matches the Glow IPv6 record and rejects corrupt, truncated or padded datagrams', async () => {
    const {encodeDatagram, decodeDatagram, addressBytes, addressText} = await import('../src/rpc/index.js')
    const datagram = {from:{address:'2001:db8::1',port:40000},to:{address:'2001:db8::2',port:5050},
        bytes: request(42n).bytes}
    const packet = encodeDatagram(datagram)
    assert.equal(hex(packet),'600000000020114020010db8000000000000000000000001'+
        '20010db80000000000000000000000029c4013ba0020c78b2a000000000000008c0ee915d34e8e3e2c01000000000000')
    assert.deepEqual(decodeDatagram(packet),datagram)
    assert.equal(decodeDatagram(packet.slice(0,-1)),undefined)
    assert.equal(decodeDatagram(concat(packet,[0])),undefined)
    for (const i of [0,4,6,8,24,40,44,46,71]) {
        const bad = packet.slice()
        bad[i] ^= 0x10
        assert.equal(decodeDatagram(bad),undefined)
    }
    const odd = {...datagram,bytes:errorPacket(42n,1n)}
    assert.deepEqual(decodeDatagram(encodeDatagram(odd)),odd)
    for (const address of ['::','::1','abcd::','1:2:3:4:5:6:7:8'])
        assert.equal(addressText(addressBytes(address)),address)
    assert.throws(() => addressBytes('1::2::3'))
})

it('keeps Result.Err in a successful bounded return and rejects unsupported specializations', async () => {
    const s = compile(freeze('module sample resource R { Check[T](value:T) -> Result[Unit,String] }'))
    const c = caller({schema:s,send:d => p.receive({...d,verified:true})})
    let executions = 0
    const p = await provider({schema:s,resources:['R'],supports:call => call.actuals[0].name === 'String',
        invoke:() => { executions++; return {tag:1,value:'invalid'} },
        send:d => c.receive({...d,verified:true})})
    assert.deepEqual(await c.invoke(server,await s.call('R','Check',['String']),{value:'a'}),
        {tag:1,value:'invalid'})
    await assert.rejects(c.invoke(server,await s.call('R','Check',['u8']),{value:1}),
        {code:Code.UnsupportedType})
    assert.equal(executions,1)
})

it('rejects nested live handles before a provider runs even for omitted Optional fields', async () => {
    const s = compile(freeze('module sample struct Box[T] { data:Optional[T] } resource R { Push(v:Box[Writer[u8]]) }'))
    const op = await s.call('R','Push')
    let reply, count = 0
    const p = await provider({schema:s,resources:['R'],invoke:() => { count++ },
        send:d => { reply = parsePacket(d.bytes) }})
    await p.receive(inbound(concat(header(Kind.CALL,1n),op.compact,[0])))
    assert.equal(reply.code,Code.UnsupportedType)
    assert.equal(count,0)
})

it('separates duplicate entries by caller identity and source port', async () => {
    let count = 0
    const p = await provider({invoke:() => { count++ }})
    for (const principal of ['a','b','a']) await p.receive({...request(1n),principal})
    await p.receive({...request(1n),principal:'a',from:{...client,port:42002}})
    assert.equal(count,3)
})
