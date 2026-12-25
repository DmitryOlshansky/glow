import {synchronize,validateVector} from './sync.js'
import {hex, unhex} from '../../firefly/src/idl/index.js'
import {address, ceiling} from './core.js'

export const protocol = 'glow.link.v1'
const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8',{fatal:true})
const json = value => utf8.encode(JSON.stringify(value))
const keyId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

export async function identity(keys) {
    keys ??= await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
    const raw = await crypto.subtle.exportKey('raw',keys.publicKey)
    return {id:hex(new Uint8Array(raw)),keys}
}

// The bootstrap supplies a single-use binding shared with this specific upgrade.
// Both signatures include the binding, both fresh challenges and ordered roles.
export function attach(node, socket, {initiator, expected, binding, discover, receiveSchemas = true, status = () => {},
    interval = 10000, now = () => performance.now()}) {
    if (!keyId(binding) || !keyId(expected.id) || expected.id === node.identity.id)
        throw Error('Invalid link credentials')
    const hello = [node.identity.id,node.prefix,hex(crypto.getRandomValues(new Uint8Array(32))),ceiling,node.registry.generation]
    const role = initiator ? 0 : 1
    const ready = Promise.withResolvers(), ended = Promise.withResolvers()
    ready.promise.catch(() => {})
    let state = 'connecting', remote, key, detach, timer, last = now(), busy = false
    let sources, received = -1, sent = 0, summary, sync, unsubscribe, notification, queued = 0, work = Promise.resolve()
    const handshake = setTimeout(() => close('Admission timed out'),8000)
    socket.binaryType = 'arraybuffer'

    function transition(next) {
        state = next
        status(next)
    }
    function close(reason = 'Link closed') {
        if (state === 'closed') return
        clearTimeout(handshake)
        clearInterval(timer)
        clearTimeout(notification)
        unsubscribe?.()
        sync?.close()
        transition('closed')
        detach?.()
        ready.reject(Error(reason))
        ended.resolve(reason)
        if (socket.readyState < 2) socket.close(4000,'Link closed')
    }
    function send(bytes, control = false) {
        if (socket.readyState !== 1 || state === 'closed') throw Error('Closed')
        if (bytes.length > ceiling) throw Error('TooLarge')
        if (socket.bufferedAmount + bytes.length > (control ? 10 : 8) * ceiling) throw Error('WouldBlock')
        socket.send(bytes)
    }
    function control(kind, payload) {
        const body = json(payload)
        if (body.length > (kind === 3 || kind === 5 ? 60000 : 8192)) throw Error('Oversized control')
        const bytes = new Uint8Array(body.length+1)
        bytes[0] = kind
        bytes.set(body,1)
        send(bytes,true)
    }
    function material(side, kind, value) {
        return json([protocol,binding,...(initiator ? [hello,remote] : [remote,hello]),side,kind,value])
    }
    async function sign(kind, value) {
        const signature = await crypto.subtle.sign('Ed25519',node.identity.keys.privateKey,material(role,kind,value))
        control(kind,[value,hex(new Uint8Array(signature))])
    }
    async function verify(kind, payload) {
        if (!Array.isArray(payload) || payload.length !== 2 || !/^[a-f0-9]{128}$/.test(payload[1]) ||
            !await crypto.subtle.verify('Ed25519',key,unhex(payload[1]),material(1-role,kind,payload[0])))
            throw Error('Invalid link signature')
        return payload[0]
    }
    function heartbeat() { return [sent++,node.registry.vector()] }
    function observe(value) {
        if (!Array.isArray(value) || value.length !== 2 || !Number.isSafeInteger(value[0]) ||
            value[0] <= received) throw Error('Invalid heartbeat')
        validateVector(value[1],expected.id)
        received = value[0]
        summary = value[1]
        if ((summary[node.identity.id] ?? 0) > node.revision) throw Error('HistoryMismatch')
        last = now()
    }
    function announce() {
        if (notification) return
        notification = setTimeout(() => { notification = undefined; tick() },25)
    }
    async function tick() {
        if (sync.expired()) return close('Registry timeout')
        const age = now()-last
        if (age >= 6*interval) return close('Heartbeat expired')
        if (age >= 3*interval && state === 'active') transition('suspect')
        if (busy) return
        busy = true
        try { await sign(2,heartbeat()) } catch { close('Heartbeat failed') }
        finally { busy = false }
    }
    function open() {
        if (socket.protocol !== protocol || state !== 'connecting') return close('Protocol mismatch')
        transition('admitting')
        control(1,hello)
    }
    async function process(bytes) {
        if (state === 'closed') return
        const kind = bytes[0], admitted = state === 'active' || state === 'suspect'
        if (admitted && kind >> 4 === 6) {
            if (bytes.length < 40 || bytes.length !== 40 + bytes[4]*256 + bytes[5]) throw Error('Invalid packet')
            // An RPC may wait for stream frames on this link. Keep reading.
            Promise.resolve(node.deliver(expected.id,expected.prefix,bytes)).catch(() => close('Delivery failed'))
            return
        }
        if ((!admitted && kind !== 1 && !(kind === 5 && receiveSchemas && received !== -1 && !sources)) || (admitted && kind !== 2 && kind !== 3 && !(kind === 4 && discover)) ||
            bytes.length > (kind === 3 || kind === 5 ? 60001 : 8193)) throw Error('Unexpected record')
        const payload = JSON.parse(text.decode(bytes.subarray(1)))
        if (!remote) {
            if (!Array.isArray(payload) || payload.length !== 5 || payload[0] !== expected.id ||
                payload[1] !== expected.prefix || !keyId(payload[2]) || payload[3] !== ceiling || !Number.isSafeInteger(payload[4]) || payload[4] < 1)
                throw Error('Peer mismatch')
            address(expected.prefix,0)
            expected = {...expected,generation:payload[4]}
            remote = payload
            key = await crypto.subtle.importKey('raw',unhex(expected.id),'Ed25519',false,['verify'])
            await sign(1,['proof',heartbeat(),receiveSchemas ? 'schemas-v1' : null])
            return
        }
        const value = await verify(kind,payload)
        if (state === 'closed') return
        if (!admitted) {
            if (received === -1) {
                if (value[0] !== 'proof') throw Error('Missing admission proof')
                observe(value[1])
                node.registry.checkClaim(expected)
                if (value[2] === 'schemas-v1' && node.publicModules.length)
                    await sign(5,node.publicModules)
                await sign(1,'accept')
                return
            }
            if (kind === 5) {
                if (!Array.isArray(value)) throw Error('Invalid schema bundle')
                sources = value
                return
            }
            if (value !== 'accept') throw Error('Missing acceptance')
            clearTimeout(handshake)
            detach = node.install(expected,packet => {
                if (state !== 'active') throw Error('Link unavailable')
                send(packet)
            },sources)
            sync = synchronize(node,expected,sign)
            unsubscribe = node.registry.subscribe(announce)
            transition('active')
            timer = setInterval(tick,interval)
            ready.resolve()
            await sync.compare(summary)
        } else if (kind === 2) {
            observe(value)
            if (state === 'suspect') transition('active')
            await sync.compare(summary)
        } else {
            if (kind === 4) discover(value)
            else await sync.receive(value)
        }
    }
    socket.addEventListener('message',event => {
        if (!(event.data instanceof ArrayBuffer) || !event.data.byteLength ||
            event.data.byteLength > ceiling || ++queued > 64) return close('Invalid or excessive records')
        work = work.then(() => process(new Uint8Array(event.data)))
            .catch(error => close(error.message)).finally(() => queued--)
    })
    socket.addEventListener('close',() => close())
    socket.addEventListener('error',() => close('Socket error'))
    if (socket.readyState === 1) open()
    else socket.addEventListener('open',open,{once:true})
    async function introduce({id,prefix,origin}) {
        if (state !== 'active') return
        try { await sign(4,[id,prefix,origin]) }
        catch { close('Introduction failed') }
    }
    return {introduce,ready:ready.promise, ended:ended.promise, close, get state() { return state }}
}
