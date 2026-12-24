import {concat, hex, encodeTypeId, varUInt, Cursor} from '../idl/wire.js'
import {endpoint, Frame, StreamError} from './endpoint.js'

const reliableOrdered = 1
const maxDescriptor = 16 + 1 + 10 + 4096

// A session belongs to one admitted, confidential, reliable ordered channel.
// The channel selects the provider and audience. IDs never migrate to a new one.
export function createSession({schema, peer, send, codec = {}, limit = 65536,
    capacity = 64, ttl = 30000, idle = 120000, policy = 'reliable-ordered'}) {
    if (policy !== 'reliable-ordered') throw new StreamError('Unsupported delivery policy')
    if (typeof peer !== 'string' || !peer || typeof send !== 'function')
        throw new TypeError('Expected admitted peer and ordered sender')
    for (const [value, max] of [[limit, 16777216], [capacity, 65535], [ttl, 2147483647], [idle, 2147483647]])
        if (!Number.isSafeInteger(value) || value < 1 || value > max) throw RangeError('Invalid stream limits')

    const streams = new Map(), tokens = new WeakMap()
    let closed = false, sending = 0

    function disconnect() {
        closed = true
        for (const stream of streams.values()) stream.abort('Stream transport lost')
    }
    function transmit(id, kind, body = []) {
        if (closed) return
        if (++sending > capacity * 4 + 8) return disconnect()
        try {
            return Promise.resolve(send(concat([kind], id, body)))
                .catch(disconnect).finally(() => sending--)
        } catch { disconnect() }
    }
    function check(count) {
        if (closed) throw new StreamError('Session closed')
        if (streams.size + count > capacity) throw new StreamError('Stream capacity exceeded')
    }
    function metadata(type) {
        if (!['Reader','Writer'].includes(type.name) || !schema.satisfies(type.args[0], 'NoEndpoints'))
            throw new StreamError('Expected endpoint with transfer-free items')
        return concat([reliableOrdered], varUInt(BigInt(limit)), encodeTypeId(type))
    }
    function build(type, id, inbound) {
        const key = hex(id)
        const meta = metadata(type)
        const stream = endpoint({
            schema, item:type.args[0], codec, limit, ttl, idle,
            reader: (type.name === 'Reader') === inbound,
            transmit: (kind, body) => transmit(id, kind, body),
            release: () => { if (streams.get(key) === stream) streams.delete(key) }
        })
        return Object.assign(stream, {id, key, inbound, meta})
    }

    function offer(name) {
        check(1)
        const type = schema.type(name)
        const stream = build(type, crypto.getRandomValues(new Uint8Array(16)), false)
        if (streams.has(stream.key)) throw new StreamError('Duplicate stream ID')
        streams.set(stream.key, stream)
        stream.register(false)
        const transfer = Object.freeze({})
        tokens.set(transfer, stream)
        return {local:stream.handle, transfer}
    }

    // Stage a whole RPC record before consuming any single-use transfer token.
    function outgoing() {
        const pending = new Map()
        function encodeEndpoint(type, transfer) {
            const stream = tokens.get(transfer)
            if (!stream || pending.has(transfer) || hex(metadata(type)) !== hex(stream.meta))
                throw new StreamError('Invalid or reused stream transfer')
            pending.set(transfer, stream)
            return concat(stream.id, stream.meta)
        }
        function commit() {
            for (const [token, stream] of pending)
                if (tokens.get(token) !== stream || stream.handle.state !== 'created')
                    throw new StreamError('Transfer unavailable')
            for (const [token, stream] of pending) {
                tokens.delete(token)
                stream.published = true
            }
        }
        return {encodeEndpoint, commit}
    }

    function incoming() {
        const pending = new Map()
        function decodeEndpoint(type, descriptor) {
            check(pending.size + 1)
            const c = new Cursor(descriptor)
            const id = new Uint8Array(c.take(16))
            const stream = build(type, id, true)
            if (descriptor.length > maxDescriptor || hex(c.take(c.remaining)) !== hex(stream.meta))
                throw new StreamError('Incompatible stream descriptor')
            if (pending.has(stream.key) || streams.has(stream.key)) throw new StreamError('Duplicate attachment')
            pending.set(stream.key, stream)
            return stream.handle
        }
        function abort() {
            for (const stream of pending.values()) stream.abort('Attachment failed', Frame.RESET)
        }
        async function commit() {
            const batch = [...pending.values()]
            check(batch.length)
            if (batch.some(s => streams.has(s.key) || s.handle.state !== 'created'))
                throw new StreamError('Attachment unavailable')
            for (const stream of batch) {
                streams.set(stream.key, stream)
                stream.register(true)
            }
            try {
                for (const stream of batch) transmit(stream.id, Frame.OPEN, stream.meta)
                await Promise.all(batch.map(s => s.handle.ready))
            } catch (error) {
                abort()
                throw error
            }
        }
        return {decodeEndpoint, commit, abort}
    }

    function receive(bytes) {
        if (closed) return
        if (!(bytes instanceof Uint8Array) || bytes.length < 17 || bytes.length > maxFrame)
            return disconnect()
        const kind = bytes[0], id = bytes.subarray(1,17), body = bytes.subarray(17)
        const stream = streams.get(hex(id))
        if (kind === Frame.OPEN) {
            if (!stream || stream.inbound || !stream.published || body.length > maxDescriptor ||
                hex(body) !== hex(stream.meta)) {
                transmit(id, Frame.RESET)
                return
            }
            if (stream.handle.state === 'created') {
                stream.activate()
                transmit(id, Frame.ACCEPT)
            }
            return
        }
        if (!stream) return
        if (kind !== Frame.DATA && body.length) return stream.abort('Invalid control frame', Frame.RESET)
        stream.receive(kind, body)
    }

    const maxFrame = 17 + Math.max(limit, maxDescriptor)
    return Object.freeze({peer, offer, outgoing, incoming, receive, disconnect, maxFrame,
        get size() { return streams.size }, get closed() { return closed }})
}
