import {dispatchTable, decodeArguments, encode, UnknownTypeError} from '../idl/index.js'
import {AmbiguousSelectorError, UnknownMethodError} from '../idl/dispatch.js'
import {concat} from '../idl/wire.js'
import {Kind, Code, RpcError, endpoint, header, errorPacket, incoming,
    transferable, notificationAllowed, validateLimits} from './packet.js'

function dispatchFailure(error) {
    if (error instanceof UnknownMethodError) return Code.UnknownMethod
    if (error instanceof AmbiguousSelectorError) return Code.AmbiguousSelector
    if (error instanceof UnknownTypeError) return Code.UnsupportedType
    return Code.InvalidArguments
}

export async function createProvider({schema, local, resources, send, invoke, authorize, disclose,
    supports = () => true, notifications = new Set(), codec = {}, streams, streamsFor, maxBytes = 65507,
    capacity = 256, retention = 60000, now = () => performance.now()}) {
    const to = endpoint(local)
    validateLimits(maxBytes, capacity)
    if (!Number.isSafeInteger(retention) || retention < 60000) throw RangeError('Invalid retention')
    if (![send, invoke, authorize, disclose].every(f => typeof f === 'function'))
        throw TypeError('Expected send, invoke, authorize and disclose hooks')
    const resolve = await dispatchTable(schema, resources)
    const entries = new Map()
    let active = 0

    async function execute(packet, context) {
        const {id, kind, body} = packet
        const failure = code => id ? errorPacket(id, code) : undefined
        let request
        try {
            request = resolve(body, kind === Kind.CALL ? 'compact' : 'extended')
        } catch (error) { return failure(dispatchFailure(error)) }
        const {call} = request
        if (!id && !notificationAllowed(call, notifications)) return
        const live = !transferable(schema, call)
        const session = live && (streamsFor ? streamsFor(context) : streams)
        if (live && (!id || !session || session.closed || session.peer !== context.principal))
            return failure(Code.UnsupportedType)
        if (!await supports(call, context)) return failure(Code.UnsupportedType)
        const incoming = live && session.incoming()
        let args
        try {
            args = decodeArguments(schema, call, request.arguments,
                {...codec, decodeEndpoint:incoming?.decodeEndpoint})
        } catch { return failure(Code.InvalidArguments) }
        if (!await authorize(call, args, context)) return failure(Code.AccessDenied)
        if (context.signal.aborted) return failure(Code.Cancelled)
        if (incoming) {
            context.signal.addEventListener('abort', incoming.abort, {once:true})
            try {
                await incoming.commit()
            } catch {
                return failure(context.signal.aborted ? Code.Cancelled : Code.InvalidArguments)
            } finally {
                context.signal.removeEventListener('abort', incoming.abort)
            }
            if (context.signal.aborted) return failure(Code.Cancelled)
        }

        let result
        try {
            result = await invoke(call, args, live ? {...context, streams: session} : context)
        } catch (error) {
            if (incoming) incoming.abort()
            // Once execution starts, only the operation can establish that
            // cancellation prevented the effect.
            if (error instanceof RpcError && error.code === Code.Cancelled) return failure(Code.Cancelled)
            return failure(Code.OutcomeUnknown)
        }
        if (!id) return
        const outgoing = live && session.outgoing()
        const data = encode(schema, call.result, result,
            {...codec, bounded: true, encodeEndpoint:outgoing?.encodeEndpoint})
        if (data.length + 8 > maxBytes) return failure(Code.ResponseTooLarge)
        if (outgoing) outgoing.commit()
        return concat(header(Kind.RETURN, id), data)
    }

    async function reply(entry) {
        const {context, terminal} = entry
        if (await disclose(context)) {
            await send({from: to, to: context.from, bytes: terminal.slice()})
        }
    }

    async function receive(datagram) {
        const packet = incoming(datagram, to, maxBytes)
        if (!packet || ![Kind.CALL, Kind.CALL_EXTENDED, Kind.CANCEL].includes(packet.kind)) return
        const {id, kind} = packet
        const from = endpoint(datagram.from)
        const {principal} = datagram
        // One provider owns exactly one destination address and port.
        const key = JSON.stringify([from.address, from.port, principal, String(id)])
        const time = now()
        for (const [k, entry] of entries)
            if (entry.expires < time) entries.delete(k)
        const previous = entries.get(key)
        if (kind === Kind.CANCEL) {
            if (previous && !previous.terminal) previous.controller.abort()
            return
        }
        if (active >= capacity) return
        if (previous) {
            if (!previous.terminal || previous.bytes.length !== datagram.bytes.length ||
                !previous.bytes.every((b,i) => b === datagram.bytes[i])) return
            active++
            try { await reply(previous) } finally { active-- }
            return
        }
        if (id && entries.size >= capacity) return

        const controller = new AbortController()
        const context = Object.freeze({from, to, principal, id, signal: controller.signal})
        const entry = {controller, context, expires: Infinity}
        if (id) {
            entry.bytes = new Uint8Array(datagram.bytes)
            entries.set(key, entry)
        }
        // Reserve before any asynchronous hook. Keep decoded byte views
        // separate from the immutable evidence used for duplicate comparison.
        active++
        try {
            try {
                entry.terminal = await execute({...packet, body: new Uint8Array(packet.body)}, context)
            } catch {
                if (id) entry.terminal = errorPacket(id, Code.InternalError)
            }
            if (id) {
                entry.expires = now() + retention
                await reply(entry)
            }
        } finally { active-- }
    }
    return {receive}
}
