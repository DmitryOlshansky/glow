import {integer, Cursor, concat, varUInt, readTypeId, encodeTypeId} from './wire.js'

const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
const fixed = /^[iu](8|16|32|64|128)$/
const length = n => varUInt(BigInt(n))
const frame = bytes => concat(length(bytes.length), bytes)

function requireValue(ok, message) {
    if (!ok) throw TypeError(message)
}
function compare(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++)
        if (a[i] !== b[i]) return a[i] - b[i]
    return a.length - b.length
}
function join(parts) {
    const size = parts.reduce((total, p) => total + p.length, 0)
    if (size > 16 * 1024 * 1024) throw RangeError('Value byte limit')
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const p of parts) {
        bytes.set(p, offset)
        offset += p.length
    }
    return bytes
}
function budget() {
    let remaining = 1_000_000
    return (depth, count = 1) => {
        remaining -= count
        if (depth > 64 || remaining < 0) throw RangeError('Value work limit')
    }
}
function emptyEncoding(type) {
    if (type.name === 'Unit') return true
    if (type.name !== 'Array' || type.args[0].kind === 'struct') return false
    return type.args[1] === 0n || emptyEncoding(type.args[0])
}
function missing(field) {
    if (field.default !== undefined) return field.default
    if (field.type.name === 'Optional') return null
    if (field.type.name === 'Unit') return undefined
    throw Error('Missing required field ' + field.name)
}
function tagNumber(n) {
    requireValue(Number.isInteger(n) && n >= 0 && n <= 0xffffffff, 'Invalid tag')
    return n
}
function armType(schema, t, tag) {
    tagNumber(tag)
    if (t.name === 'Result') {
        requireValue(tag <= 1, 'Invalid Result')
        return t.args[tag]
    }
    requireValue(tag > 0, 'Invalid variant')
    const arm = schema.layout(t).find(m => m.id === tag)
    if (!arm && !t.decl.open) throw Error('Unknown variant')
    return arm?.type
}
function enumValue(t, n) {
    tagNumber(n)
    if (!t.decl.open && !t.decl.members.some(m => !m.reserved && m.id === n)) throw Error('Unknown enum')
    return n
}
function dynamic(schema, raw, options) {
    const t = schema.fromId(raw)
    if (!schema.satisfies(t, 'Value') || !options.trustAny?.(t)) throw Error('Untrusted Any type')
    return t
}
function octets(value, size) {
    requireValue(value instanceof Uint8Array && value.length === size, 'Invalid byte sequence')
    return value
}
function descriptor(schema, type) {
    return typeof type === 'string' ? schema.type(type) : type
}

export function encode(schema, type, value, options = {}) {
    const charge = budget()
    function write(t, v, bounded, depth) {
        charge(depth)
        const {name, args, kind} = t
        const child = (type, value, bound = false) => write(type, value, bound, depth + 1)
        if (kind === 'struct') {
            requireValue(v !== null && typeof v === 'object', 'Expected record')
            const body = join(schema.layout(t).map(f =>
                child(f.type, Object.hasOwn(v, f.name) ? v[f.name] : missing(f))))
            return bounded ? body : frame(body)
        }
        if (kind === 'enum') return length(enumValue(t, v))
        if (kind === 'variant' || name === 'Result') {
            const arm = armType(schema, t, v.tag)
            const body = arm ? child(arm, v.value, true) : octets(v.unknown, v.unknown.length)
            return concat(length(v.tag), frame(body))
        }
        if (kind === 'resource' || name === 'Resource') return octets(options.addressOf?.(v, t), 16)
        if (fixed.test(name)) {
            let n = integer(name, v)
            const bytes = new Uint8Array(Number(name.slice(1)) / 8)
            for (let i = 0; i < bytes.length; i++, n >>= 8n) bytes[i] = Number(n & 255n)
            return bytes
        }
        switch (name) {
            case 'Unit':
                requireValue(v === undefined, 'Expected Unit')
                return new Uint8Array()
            case 'bool':
                requireValue(typeof v === 'boolean', 'Expected bool')
                return Uint8Array.of(Number(v))
            case 'VarUInt': return varUInt(integer(name, v))
            case 'VarInt': {
                const n = integer(name, v)
                return varUInt(n < 0n ? -2n * n - 1n : 2n * n)
            }
            case 'f32': case 'f64': {
                const size = name === 'f32' ? 4 : 8
                if (v?.bits) return octets(v.bits, size)
                requireValue(typeof v === 'number', 'Expected float')
                const bytes = new Uint8Array(size)
                const view = new DataView(bytes.buffer)
                if (size === 4) view.setFloat32(0, v, true)
                else view.setFloat64(0, v, true)
                return bytes
            }
            case 'String':
                requireValue(typeof v === 'string' && v.isWellFormed(), 'Invalid Unicode')
                return frame(utf8.encode(v))
            case 'Bytes': return frame(octets(v, v.length))
            case 'UUID': case 'IPv6Address': return octets(v, 16)
            case 'TypeId': return encodeTypeId(typeof v === 'string' ? schema.type(v) : v)
            case 'Any': {
                const actual = dynamic(schema, descriptor(schema, v.type), options)
                return concat(encodeTypeId(actual), frame(child(actual, v.value, true)))
            }
            case 'Optional':
                if (v === null) return Uint8Array.of(0)
                requireValue(Object.hasOwn(v, 'some'), 'Expected Some')
                return concat([1], child(args[0], v.some))
            case 'List': case 'Array': {
                requireValue(Array.isArray(v), 'Expected array')
                if (name === 'Array') requireValue(BigInt(v.length) === args[1], 'Wrong array length')
                charge(depth, v.length)
                const struct = args[0].kind === 'struct'
                const parts = Array.from(v, item => child(args[0], item, struct))
                const header = name === 'List' ? [length(v.length)] : []
                if (struct) {
                    const stride = parts[0]?.length || 0
                    if (stride && parts.every(p => p.length === stride)) header.push(length(stride))
                    else return join(header.concat([length(0)], parts.map(frame)))
                }
                return join(header.concat(parts))
            }
            case 'Map': case 'Set': {
                const map = name === 'Map'
                requireValue(map ? v instanceof Map : v instanceof Set, 'Expected ' + name)
                charge(depth, v.size)
                const entries = Array.from(v.entries(), ([k, x]) => [child(args[0], k), x])
                entries.sort(([a], [b]) => compare(a, b))
                const parts = [length(entries.length)]
                let previous
                for (const [k, x] of entries) {
                    if (previous && !compare(previous, k)) throw Error('Duplicate key')
                    parts.push(k)
                    if (map) parts.push(child(args[1], x))
                    previous = k
                }
                return join(parts)
            }
            case 'Reader': case 'Writer':
                if (!options.encodeEndpoint) throw Error('Missing stream binding')
                return frame(options.encodeEndpoint(t, v))
            default: throw Error('Unsupported binding for ' + name)
        }
    }
    const bytes = write(descriptor(schema, type), value, options.bounded, 1)
    if (bytes.length > 16 * 1024 * 1024) throw RangeError('Value byte limit')
    return bytes
}

export function decode(schema, type, bytes, options = {}) {
    if (bytes.length > 16 * 1024 * 1024) throw RangeError('Value byte limit')
    const charge = budget()
    function read(t, input, bounded, depth) {
        charge(depth)
        const {name, args, kind} = t
        const child = (type, c = input, bound = false) => read(type, c, bound, depth + 1)
        function payload(type, c) {
            const value = child(type, c, true)
            c.end()
            return value
        }
        if (kind === 'struct') {
            const c = bounded ? input : input.frame()
            const entries = []
            for (const f of schema.layout(t)) {
                const value = !c.remaining && !emptyEncoding(f.type) ? missing(f) : child(f.type, c)
                entries.push([f.name, value])
            }
            c.take(c.remaining)
            return Object.fromEntries(entries)
        }
        if (kind === 'enum') return enumValue(t, Number(input.uint()))
        if (kind === 'variant' || name === 'Result') {
            const tag = Number(input.uint())
            const arm = armType(schema, t, tag)
            const c = input.frame()
            return arm ? {tag, value: payload(arm, c)} : {tag, unknown: c.bytes}
        }
        if (kind === 'resource' || name === 'Resource') {
            if (!options.resolveAddress) throw Error('Missing routing context')
            return options.resolveAddress(input.take(16), t)
        }
        if (fixed.test(name)) {
            const bits = Number(name.slice(1))
            const raw = input.take(bits / 8)
            let n = 0n
            for (let i = raw.length - 1; i >= 0; i--) n = n << 8n | BigInt(raw[i])
            if (name.startsWith('i')) n = BigInt.asIntN(bits, n)
            return bits > 32 ? n : Number(n)
        }
        switch (name) {
            case 'Unit': return undefined
            case 'bool': {
                const b = input.byte()
                requireValue(b <= 1, 'Invalid bool')
                return !!b
            }
            case 'VarUInt': return input.uint()
            case 'VarInt': {
                const n = input.uint()
                return n & 1n ? -1n - (n >> 1n) : n >> 1n
            }
            case 'f32': case 'f64': {
                const bits = input.take(name === 'f32' ? 4 : 8)
                if (options.floatBits) return {bits}
                const view = new DataView(bits.buffer, bits.byteOffset, bits.length)
                return bits.length === 4 ? view.getFloat32(0, true) : view.getFloat64(0, true)
            }
            case 'String': return text.decode(input.frame().bytes)
            case 'Bytes': return input.frame().bytes
            case 'UUID': case 'IPv6Address': return input.take(16)
            case 'TypeId': return readTypeId(input)
            case 'Any': {
                const type = dynamic(schema, readTypeId(input), options)
                return {type, value: payload(type, input.frame())}
            }
            case 'Optional': {
                const tag = input.byte()
                requireValue(tag <= 1, 'Invalid Optional')
                return tag ? {some: child(args[0])} : null
            }
            case 'List': case 'Array': {
                const count = Number(name === 'Array' ? args[1] : input.uint())
                charge(depth, count)
                const stride = args[0].kind === 'struct' ? Number(input.uint()) : 0
                if (stride && (!count || count > Math.floor(input.remaining / stride))) throw Error('Invalid stride')
                const values = []
                for (let i = 0; i < count; i++)
                    values.push(stride ? payload(args[0], new Cursor(input.take(stride))) : child(args[0]))
                return values
            }
            case 'Map': case 'Set': {
                const count = Number(input.uint())
                charge(depth, count)
                const result = name === 'Map' ? new Map() : new Set()
                let previous
                for (let i = 0; i < count; i++) {
                    const start = input.pos
                    const k = child(args[0])
                    const raw = input.bytes.subarray(start, input.pos)
                    if (previous && compare(previous, raw) >= 0) throw Error('Unsorted or duplicate key')
                    previous = raw
                    if (name === 'Map') result.set(k, child(args[1]))
                    else result.add(k)
                }
                return result
            }
            case 'Reader': case 'Writer':
                if (!options.decodeEndpoint) throw Error('Missing stream binding')
                return options.decodeEndpoint(t, input.frame().bytes)
            default: throw Error('Unsupported binding for ' + name)
        }
    }
    const input = new Cursor(bytes)
    const value = read(descriptor(schema, type), input, options.bounded, 1)
    input.end()
    return value
}

export function encodeArguments(schema, call, args, options) {
    return encode(schema, {kind: 'struct', fields: call.fields}, args, {...options, bounded: true})
}
export function decodeArguments(schema, call, bytes, options) {
    return decode(schema, {kind: 'struct', fields: call.fields}, bytes, {...options, bounded: true})
}
