export const kinds = ['struct', 'enum', 'variant', 'resource']
const names = 'Unit bool i8 u8 i16 u16 i32 u32 i64 u64 i128 u128 f32 f64 String Bytes List Optional Set Reader Writer Array Map Result VarInt VarUInt'.split(' ')
names.push(...Array(6), 'Resource', 'TypeId', 'Any', 'IPv6Address', 'UUID')
export const builtins = new Map()
for (const [tag, name] of names.entries()) {
    if (!name) continue
    const params = {
        List: ['Message'], Optional: ['Message'], Set: ['Key'], Reader: ['Message'],
        Writer: ['Message'], Array: ['Message', 'u64'], Map: ['Key', 'Message'],
        Result: ['Message', 'Message']
    }[name] ?? []
    builtins.set(name, {name, tag, params: params.map(constraint => ({constraint}))})
}

export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
export function unhex(s) {
    if (!/^(?:[\da-f]{2})*$/i.test(s)) throw Error('Invalid hex')
    return Uint8Array.from(s.match(/../g) ?? [], b => parseInt(b, 16))
}

export function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let i = 0
    for (const part of parts) {
        out.set(part, i)
        i += part.length
    }
    return out
}

export function varUInt(n) {
    if (typeof n !== 'bigint' || n < 0n || n >= 1n << 64n) throw RangeError('Expected u64')
    const bytes = []
    do {
        bytes.push(Number(n & 127n) | (n >= 128n ? 128 : 0))
        n >>= 7n
    } while (n)
    return Uint8Array.from(bytes)
}

export class Cursor {
    constructor(bytes) {
        if (!(bytes instanceof Uint8Array)) throw TypeError('Expected Uint8Array')
        this.bytes = bytes
        this.pos = 0
    }
    get remaining() { return this.bytes.length - this.pos }
    take(n) {
        if (!Number.isSafeInteger(n) || n < 0 || n > this.remaining) throw Error('Truncated input')
        return this.bytes.subarray(this.pos, this.pos += n)
    }
    byte() { return this.take(1)[0] }
    uint() {
        let n = 0n
        for (let shift = 0n; ; shift += 7n) {
            const b = this.byte()
            if (shift === 63n && b > 1) throw Error('VarUInt overflow')
            if (shift && !b) throw Error('Non-minimal VarUInt')
            n |= BigInt(b & 127) << shift
            if (b < 128) return n
        }
    }
    frame() { return new Cursor(this.take(Number(this.uint()))) }
    end() { if (this.remaining) throw Error('Trailing bytes') }
}

export function encodeTypeId(type) {
    const out = []
    function visit(t, depth) {
        if (depth > 32 || out.length >= 4096) throw RangeError('TypeId limit')
        const {args, kind, id, name} = t
        if (id) {
            if (!kinds.includes(kind) || args.length > 255 || !/^[\da-f]{32}$/i.test(id))
                throw Error('Invalid nominal type')
            out.push(128 | kinds.indexOf(kind) << 5 | Math.min(args.length, 31), ...unhex(id))
            if (args.length >= 31) out.push(...varUInt(BigInt(args.length)))
        } else {
            const builtin = builtins.get(name)
            if (!builtin || args.length !== builtin.params.length) throw Error('Invalid concrete type')
            out.push(builtin.tag)
        }
        for (const [i, arg] of args.entries()) {
            if (!id && name === 'Array' && i === 1) out.push(...varUInt(arg))
            else if (id && typeof arg === 'bigint') out.push(0x70, ...varUInt(arg))
            else visit(arg, depth + 1)
        }
    }
    visit(type, 1)
    if (out.length > 4096) throw RangeError('TypeId limit')
    return Uint8Array.from(out)
}

export function readTypeId(input) {
    const c = new Cursor(input.bytes.subarray(input.pos, input.pos + 4096))
    function read(depth) {
        if (depth > 32) throw RangeError('TypeId depth')
        const tag = c.byte()
        if (tag < 128) {
            const name = names[tag]
            if (!name) throw Error('Reserved TypeId tag')
            const args = builtins.get(name).params.map(p =>
                p.constraint === 'u64' ? c.uint() : read(depth + 1))
            return {name, args}
        }
        const kind = kinds[(tag >> 5) & 3]
        const id = hex(c.take(16))
        let count = tag & 31
        if (count === 31) {
            count = Number(c.uint())
            if (count < 31 || count > 255) throw Error('Invalid extended arity')
        }
        const args = []
        for (let i = 0; i < count; i++) {
            if (c.bytes[c.pos] === 0x70) {
                c.byte()
                args.push(c.uint())
            } else args.push(read(depth + 1))
        }
        return {kind, id, args}
    }
    const type = read(1)
    input.pos += c.pos
    return type
}

export function decodeTypeId(bytes) {
    const c = new Cursor(bytes)
    const type = readTypeId(c)
    c.end()
    return type
}

export function integer(type, value) {
    if (Number.isSafeInteger(value)) value = BigInt(value)
    const bits = BigInt(type.startsWith('Var') ? 64 : type.slice(1))
    const signed = type.startsWith('i') || type === 'VarInt'
    const limit = 1n << (signed ? bits - 1n : bits)
    if (typeof value !== 'bigint' || value >= limit || value < (signed ? -limit : 0n))
        throw RangeError('Outside ' + type + ' range')
    return value
}

