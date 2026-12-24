import {concat, Cursor, varUInt} from '../idl/wire.js'

export const MAX_ID = (1n << 61n) - 1n
export const Kind = Object.freeze({CALL: 0, RETURN: 1, ERROR: 2, CANCEL: 3, CALL_EXTENDED: 4})
export const Code = Object.freeze({
    UnknownMethod: 1n, AmbiguousSelector: 2n, InvalidArguments: 3n,
    UnsupportedType: 4n, AccessDenied: 5n, Cancelled: 6n,
    ResponseTooLarge: 7n, OutcomeUnknown: 8n, InternalError: 9n
})

export class RpcError extends Error {
    constructor(code, message) {
        const name = Object.keys(Code).find(k => Code[k] === code)
        super(message ?? name ?? 'Unrecognized RPC failure')
        this.name = 'RpcError'
        this.code = code
        this.outcomeUnknown = !name || code >= Code.ResponseTooLarge
    }
}

export function header(kind, id) {
    if (!Number.isInteger(kind) || kind < 0 || kind > 4) throw RangeError('Invalid kind')
    if (typeof id !== 'bigint' || id < 0n || id > MAX_ID ||
        (!id && kind !== Kind.CALL && kind !== Kind.CALL_EXTENDED)) throw RangeError('Invalid ID')
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setBigUint64(0, BigInt(kind) << 61n | id, true)
    return bytes
}

export function errorPacket(id, code) {
    if (code === 0n) throw RangeError('Invalid RPC error')
    return concat(header(Kind.ERROR, id), varUInt(code))
}

// Return undefined for packets that must be silently discarded. Call bodies
// are checked after provider admission so a bad request can get an RPC error.
export function parsePacket(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 8) return
    const word = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true)
    const id = word & MAX_ID, kind = Number(word >> 61n)
    if (kind > 4 || (!id && kind !== Kind.CALL && kind !== Kind.CALL_EXTENDED)) return
    const body = bytes.subarray(8)
    if (kind === Kind.CANCEL && body.length) return
    if (kind === Kind.ERROR) {
        const c = new Cursor(body)
        try {
            const code = c.uint()
            if (code && !c.remaining) return {kind, id, code}
        } catch { /* Invalid VarUInt */ }
        return
    }
    return {kind, id, body}
}

export function endpoint(value) {
    const {address, port} = value
    if (typeof address !== 'string' || !address.length ||
        !Number.isInteger(port) || port < 1 || port > 65535) throw TypeError('Invalid endpoint')
    return Object.freeze({address, port})
}

export function same(a, b) {
    return a?.address === b.address && a?.port === b.port
}

export function incoming(datagram, local, maxBytes) {
    const {verified, truncated, from, to, bytes, principal} = datagram
    if (verified !== true || truncated || !same(to, local) || bytes?.length > maxBytes ||
        (principal !== undefined && typeof principal !== 'string')) return
    try { endpoint(from) } catch { return }
    return parsePacket(bytes)
}

export function validateLimits(maxBytes, capacity) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 16 || maxBytes > 16 * 1024 * 1024 ||
        !Number.isSafeInteger(capacity) || capacity < 1) throw RangeError('Invalid RPC limits')
}

export function transferable(schema, call) {
    return schema.satisfies(call.result, 'NoEndpoints') &&
        call.fields.every(f => schema.satisfies(f.type, 'NoEndpoints'))
}

export function notificationAllowed(call, notifications) {
    return call.result.name === 'Unit' && notifications.has(call.method.id)
}
