// Wire operations shared by all compiled schemas. Composite serdes hold their children directly.
const MAX_BYTES = 32 * 1024 * 1024
const MAX_COUNT = 100_000
const utf8 = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

class Writer {
  private buffer = new Uint8Array(64)
  private size = 0

  private reserve(count: number) {
    const required = this.size + count
    if (required <= this.buffer.length) return
    if (required > MAX_BYTES) throw Error('Value too large')
    const capacity = Math.min(MAX_BYTES, Math.max(required, this.buffer.length * 2))
    const next = new Uint8Array(capacity)
    next.set(this.buffer.subarray(0, this.size))
    this.buffer = next
  }

  byte(value: number) {
    this.reserve(1)
    this.buffer[this.size++] = value
  }

  bytes(value: Uint8Array) {
    this.reserve(value.length)
    this.buffer.set(value, this.size)
    this.size += value.length
  }

  uint(value: bigint) {
    if (value < 0n || value > 0xffffffffffffffffn) throw RangeError('Integer out of range')
    do {
      this.byte(Number(value & 127n) | (value > 127n ? 128 : 0))
      value >>= 7n
    } while (value)
  }

  finish() {
    return this.buffer.subarray(0, this.size)
  }
}

class Reader {
  input: Uint8Array
  offset = 0
  constructor(input: Uint8Array) {
    if (input.length > MAX_BYTES) throw Error('Value too large')
    this.input = input
  }

  byte() {
    if (this.offset >= this.input.length) throw Error('Truncated field')
    return this.input[this.offset++]
  }

  bytes(count: number) {
    if (count > this.input.length - this.offset) throw Error('Truncated field')
    const start = this.offset
    this.offset += count
    return this.input.subarray(start, this.offset)
  }

  uint() {
    let value = 0n
    for (let index = 0; index < 10 && this.offset < this.input.length; index++) {
      const byte = this.input[this.offset++]
      value |= BigInt(byte & 127) << BigInt(7 * index)
      if (byte < 128) {
        if ((index && !byte) || (index === 9 && byte > 1)) break
        return value
      }
    }
    throw Error('Invalid varint')
  }
}

export class Serde {
  write: (writer: Writer, value: any) => void
  read: (reader: Reader) => any
  constructor(write: Serde['write'], read: Serde['read']) {
    this.write = write
    this.read = read
  }
  encode(value: any) {
    const writer = new Writer()
    this.write(writer, value)
    return writer.finish()
  }
  decode(input: Uint8Array) {
    const reader = new Reader(input)
    const result = this.read(reader)
    if (reader.offset !== input.length) throw Error('Trailing bytes')
    return result
  }
}

function integer(signed: boolean) {
  return new Serde((writer, value) => {
    if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) throw Error('Expected integer')
    const n = BigInt(value)
    writer.uint(signed ? (n >= 0n ? 2n * n : -2n * n - 1n) : n)
  }, reader => {
    const bits = reader.uint()
    const n = signed ? (bits & 1n ? -(bits + 1n) / 2n : bits / 2n) : bits
    return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n
  })
}

export function bytes(length?: number) {
  return new Serde((writer, value) => {
    if (!(value instanceof Uint8Array)) throw Error('Expected bytes')
    if (length === undefined) writer.uint(BigInt(value.length))
    else if (value.length !== length) throw Error('Incorrect byte array length')
    writer.bytes(value)
  }, reader => reader.bytes(length ?? Number(reader.uint())))
}

const blob = bytes()
export const primitives = new Map<string, Serde>([
  ['int', integer(true)],
  ['uint', integer(false)],
  ['byte', new Serde((writer, value) => {
    if (!Number.isInteger(value) || value < 0 || value > 255) throw Error('Invalid byte')
    writer.byte(value)
  }, reader => reader.byte())],
  ['bool', new Serde((writer, value) => {
    if (typeof value !== 'boolean') throw Error('Expected boolean')
    writer.uint(value ? 1n : 0n)
  }, reader => {
    const n = reader.uint()
    if (n > 1n) throw Error('Invalid boolean')
    return Boolean(n)
  })],
  ['Bytes', blob],
  ['String', new Serde((writer, value) => {
    if (typeof value !== 'string' || !value.isWellFormed()) throw Error('Invalid string')
    blob.write(writer, utf8.encode(value))
  }, reader => decoder.decode(blob.read(reader)))]
])

export function sequence(element: Serde) {
  return new Serde((writer, values) => {
    if (!Array.isArray(values) || values.length > MAX_COUNT) throw Error('Invalid array')
    writer.uint(BigInt(values.length))
    for (const value of values) element.write(writer, value)
  }, reader => {
    const count = Number(reader.uint())
    if (count > MAX_COUNT) throw Error('Invalid count')
    const values = []
    for (let i = 0; i < count; i++) values.push(element.read(reader))
    return values
  })
}

export function record(fields: [string, Serde][]) {
  return new Serde((writer, value) => {
    for (const [name, child] of fields) child.write(writer, value[name])
  }, reader => Object.fromEntries(fields.map(([name, child]) => [name, child.read(reader)])))
}
