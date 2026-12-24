import {concat} from '../idl/wire.js'
import {decode, encodeArguments} from '../idl/index.js'
import {Kind, Code, RpcError, MAX_ID, endpoint, same, header, incoming,
    transferable, notificationAllowed, validateLimits} from './packet.js'

export function invocationIds(start = crypto.getRandomValues(new BigUint64Array(1))[0] & MAX_ID) {
    if (typeof start !== 'bigint' || start < 0n || start > MAX_ID) throw RangeError('Invalid start ID')
    const first = start || 1n
    let next = first
    return () => {
        if (!next) throw RangeError('Invocation IDs exhausted')
        const id = next
        next = id === MAX_ID ? 1n : id + 1n
        if (next === first) next = 0n
        return id
    }
}

const allocate = invocationIds()
const unknown = reason => new RpcError(Code.OutcomeUnknown, reason + ', outcome unknown')

export function createCaller({schema, local, send, maxBytes = 65507, capacity = 256,
    notifications = new Set(), codec = {}, streams, nextId = allocate, now = () => performance.now()}) {
    const from = endpoint(local)
    validateLimits(maxBytes, capacity)
    const pending = new Map()

    function request(id, call, args, mode, peer) {
        const live = !transferable(schema, call)
        if (live && (!id || !streams || streams.closed || streams.peer !== peer))
            throw new RpcError(Code.UnsupportedType)
        const batch = live && streams.outgoing()
        if (mode !== 'compact' && mode !== 'extended') throw Error('Invalid dispatch mode')
        const kind = mode === 'compact' ? Kind.CALL : Kind.CALL_EXTENDED
        const packet = concat(header(kind, id), call[mode], encodeArguments(schema, call, args, {...codec, encodeEndpoint:batch?.encodeEndpoint}))
        if (packet.length > maxBytes) throw RangeError('Request too large')
        if (batch) batch.commit()
        return packet
    }

    async function notify(destination, call, args = {}, {mode = 'extended'} = {}) {
        if (!notificationAllowed(call, notifications)) throw Error('Notification not permitted')
        await send({from, to: endpoint(destination), bytes: request(0n, call, args, mode)})
    }

    async function invoke(destination, call, args = {}, {
        mode = 'extended', timeout = 30000, retry = false, signal, peer
    } = {}) {
        signal?.throwIfAborted()
        if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
            throw RangeError('Invalid timeout')
        if (pending.size >= capacity) throw Error('Too many pending calls')
        const to = endpoint(destination)
        const id = nextId()
        if (!id || pending.has(id)) throw Error('Invalid or occupied invocation ID')
        const bytes = request(id, call, args, mode, peer)
        const start = now()
        const deadline = start + timeout

        return new Promise((resolve, reject) => {
            let timer, retryTimer, backoff = 250
            function finish(error, value) {
                const entry = pending.get(id)
                if (!entry || entry.finish !== finish) return
                pending.delete(id)
                if (error) entry.batch?.abort()
                clearTimeout(timer)
                clearTimeout(retryTimer)
                signal?.removeEventListener('abort', abort)
                if (error) reject(error)
                else resolve(value)
            }
            function abort() {
                finish(unknown('Abandoned'))
                try {
                    Promise.resolve(send({from, to, bytes: header(Kind.CANCEL, id)})).catch(() => {})
                } catch { /* Best effort only */ }
            }
            function attempt() {
                if (!pending.has(id) || pending.get(id).batch || now() >= deadline || now() - start > 30000) return
                // Each transmission owns its bytes. The retry evidence stays private.
                const failure = () => { if (!retry) finish(unknown('Send failed')) }
                try {
                    Promise.resolve(send({from, to, bytes: bytes.slice()})).catch(failure)
                } catch { failure() }
                if (!retry || !pending.has(id)) return
                const delay = Math.ceil(backoff * (0.5 + Math.random() / 2))
                backoff = Math.min(4000, backoff * 2)
                if (now() + delay < deadline && now() + delay <= start + 30000)
                    retryTimer = setTimeout(attempt, delay)
            }
            pending.set(id, {to, peer, result: call.result, finish, deadline})
            timer = setTimeout(() => finish(unknown('Timed out')), timeout)
            signal?.addEventListener('abort', abort, {once: true})
            attempt()
        })
    }

    function receive(datagram) {
        const packet = incoming(datagram, from, maxBytes)
        if (!packet || (packet.kind !== Kind.RETURN && packet.kind !== Kind.ERROR)) return
        const entry = pending.get(packet.id)
        if (!entry || entry.batch || !same(datagram.from, entry.to) || entry.peer !== datagram.principal) return
        if (now() >= entry.deadline) return entry.finish(unknown('Timed out'))
        if (packet.kind === Kind.ERROR) return entry.finish(new RpcError(packet.code))
        const batch = schema.satisfies(entry.result, 'NoEndpoints') ? null : streams.incoming()
        let value
        try {
            value = decode(schema, entry.result, packet.body,
                {...codec, bounded: true, decodeEndpoint:batch?.decodeEndpoint})
        } catch { return }
        if (!batch) return entry.finish(null, value)
        entry.batch = batch
        return batch.commit().then(() => entry.finish(null, value),
            () => entry.finish(unknown('Result stream attachment failed')))
    }
    return {invoke, notify, receive, get pending() { return pending.size }}
}
