import {SchemaError, tokenize, type Token} from './lexer.ts'
import {bytes, primitives, record, sequence, type Serde} from './serde.ts'

type TypeRef = {name: Token, element?: TypeRef, length?: number}
type Field = {name: Token, type: TypeRef}
type Declaration = {fields: Field[]} | {alias: TypeRef}
type MethodSpec = {name: Token, id: number, fields: Field[], result?: TypeRef}
type Method = {name: string, id: number, args: Serde, result?: Serde}

function parse(source: string) {
  const tokens = tokenize(source)
  let index = 0
  const peek = () => tokens[index]
  function expected(what: string): never {
    const token = peek()
    throw new SchemaError(`Expected ${what}, found ${token.kind === 'eof' ? 'end of file' : JSON.stringify(token.text)}`, token)
  }
  function consume(text: string) {
    if (peek().text !== text) expected(JSON.stringify(text))
    index++
  }
  function take(kind: 'identifier' | 'integer') {
    if (peek().kind !== kind) expected(kind)
    return tokens[index++]
  }
  function typeRef(): TypeRef {
    const name = take('identifier')
    if (name.text !== 'Array') return {name}
    consume('[')
    const element = typeRef()
    let length: number | undefined
    if (peek().text === ',') {
      consume(',')
      const count = take('integer')
      length = Number(count.text)
      if (element.name.text !== 'byte') throw new SchemaError('Fixed arrays require byte elements', element.name)
      if (length > 32 * 1024 * 1024) throw new SchemaError('Fixed byte array is too large', count)
    }
    consume(']')
    return {name, element, length}
  }
  function fields(end: string): Field[] {
    const result: Field[] = []
    const names = new Set<string>()
    while (peek().text !== end) {
      if (peek().kind === 'eof') expected(JSON.stringify(end))
      if (end === ')' && result.length) consume(',')
      const name = take('identifier')
      if (names.has(name.text)) throw new SchemaError('Duplicate field ' + name.text, name)
      names.add(name.text)
      consume(':')
      result.push({name, type:typeRef()})
    }
    consume(end)
    return result
  }
  const declarations = new Map<string, Declaration>()
  const protocols = new Map<string, MethodSpec[]>()
  while (peek().kind !== 'eof') {
    const kind = peek().text
    if (kind !== 'type' && kind !== 'proto') expected('"type" or "proto"')
    consume(kind)
    const name = take('identifier')
    if (declarations.has(name.text) || protocols.has(name.text) || primitives.has(name.text) || name.text === 'Array') {
      throw new SchemaError('Duplicate or reserved declaration ' + name.text, name)
    }
    if (kind === 'type') {
      consume('=')
      if (peek().text === 'struct') {
        consume('struct')
        consume('{')
        declarations.set(name.text, {fields:fields('}')})
      } else declarations.set(name.text, {alias:typeRef()})
      continue
    }
    consume('{')
    const methods: MethodSpec[] = []
    while (peek().text !== '}') {
      const kind = peek().text
      if (kind !== 'def' && kind !== 'msg') expected('"def", "msg" or "}"')
      consume(kind)
      const name = take('identifier')
      if (methods.some(m => m.name.text === name.text)) throw new SchemaError('Duplicate method ' + name.text, name)
      consume('(')
      const args = fields(')')
      let result: TypeRef | undefined
      if (kind === 'def') {
        consume(':')
        result = typeRef()
      }
      consume('@')
      const number = take('integer')
      const id = Number(number.text)
      if (!Number.isSafeInteger(id) || id < 1) throw new SchemaError('Invalid method ID', number)
      if (methods.some(m => m.id === id)) throw new SchemaError('Duplicate method ID ' + id, number)
      methods.push({name, id, fields:args, result})
    }
    consume('}')
    protocols.set(name.text, methods)
  }
  return {declarations, protocols}
}

export function compile(source: string) {
  const {declarations, protocols} = parse(source)
  const types = new Map(primitives)
  const members = new Map<string, [string, Serde][]>()
  // Allocate records first so forward and recursive record references share the same serde.
  for (const [name, decl] of declarations) {
    if ('fields' in decl) {
      const fields: [string, Serde][] = []
      members.set(name, fields)
      types.set(name, record(fields))
    }
  }
  const resolving = new Set<string>()
  function resolve(ref: TypeRef): Serde {
    if (ref.element) {
      if (ref.length !== undefined) return bytes(ref.length)
      if (ref.element.name.text === 'byte') return primitives.get('Bytes')!
      return sequence(resolve(ref.element))
    }
    const name = ref.name.text
    const existing = types.get(name)
    if (existing) return existing
    const decl = declarations.get(name)
    if (!decl || !('alias' in decl)) throw new SchemaError('Unknown type ' + name, ref.name)
    if (resolving.has(name)) throw new SchemaError('Cyclic alias ' + name, ref.name)
    resolving.add(name)
    const serde = resolve(decl.alias)
    resolving.delete(name)
    types.set(name, serde)
    return serde
  }
  function link(field: Field): [string, Serde] {
    return [field.name.text, resolve(field.type)]
  }
  for (const [name, decl] of declarations) {
    if ('fields' in decl) {
      const fields = members.get(name)!
      for (const field of decl.fields) fields.push(link(field))
    } else if (!types.has(name)) types.set(name, resolve(decl.alias))
  }

  const methods = new Map<string, Map<string | number, Method>>()
  for (const [name, specs] of protocols) {
    const index = new Map<string | number, Method>()
    for (const spec of specs) {
      const method = {name:spec.name.text, id:spec.id, args:record(spec.fields.map(link)), result:spec.result && resolve(spec.result)}
      index.set(method.name, method)
      index.set(method.id, method)
    }
    methods.set(name, index)
  }
  function type(name: string) {
    const serde = types.get(name)
    if (!serde) throw Error('Unknown type ' + name)
    return serde
  }
  function method(protocol: string, key: string | number) {
    const method = methods.get(protocol)?.get(key)
    if (!method) throw Error(`Unknown method ${protocol}.${key}`)
    return method
  }
  return {
    type, method,
    encode: (name: string, value: any) => type(name).encode(value),
    decode: (name: string, data: Uint8Array) => type(name).decode(data)
  }
}
