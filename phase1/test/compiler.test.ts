import test from 'node:test'
import assert from 'node:assert/strict'
import {compile} from '../src/codec.ts'
import {tokenize, SchemaError} from '../src/lexer.ts'

test('lexer preserves one-based token positions through comments, CRLF and EOF', () => {
  assert.deepEqual(tokenize('// heading\r\n  type X = uint // end\n').map(t => [t.kind,t.text,t.line,t.column]), [
    ['identifier','type',2,3], ['identifier','X',2,8], ['symbol','=',2,10],
    ['identifier','uint',2,12], ['eof','',3,1]
  ])
})

test('syntax and linking errors point to the offending token', () => {
  const cases: [string, number, number, RegExp][] = [
    ['type R = struct {\n  id uint\n}', 2, 6, /Expected ":"/],
    ['type 1 = byte', 1, 6, /Expected identifier/],
    ['type X = Array[byte, 2', 1, 23, /end of file/],
    ['type X = byte\n!', 2, 1, /Unexpected character/],
    ['proto P {\n  def f(): Missing @1\n}', 2, 12, /Unknown type Missing/],
    ['type A = B\ntype B = A', 1, 10, /Cyclic alias/],
    ['proto P { msg a() @1\nmsg b() @1 }', 2, 10, /Duplicate method ID/]
  ]
  for (const [source,line,column,message] of cases) {
    assert.throws(() => compile(source), error => error instanceof SchemaError &&
      error.line === line && error.column === column && message.test(error.message), source)
  }
})

test('RPC serdes link forward references, aliases and nested records with positional wire bytes', () => {
  const repo = compile(`
    proto P { def put(node: Alias): Node @7 }
    type Alias = Node
    type Node = struct { value: int children: Array[Alias] }
  `)
  const method = repo.method('P', 7)
  assert.equal(method, repo.method('P', 'put'))
  assert.equal(method.result, repo.type('Alias'))
  assert.equal(method.result, repo.type('Node'))
  const node = {value:-2, children:[{value:64, children:[]}]}
  const bytes = Uint8Array.of(3,1,128,1,0)
  assert.deepEqual(method.args.encode({node}), bytes)
  assert.deepEqual(method.args.decode(bytes), {node})
  assert.deepEqual(method.result!.decode(bytes), node)
})

test('byte fields share the wire cursor with bulk fields and varints', () => {
  const repo = compile('type Mixed = struct { first: byte data: Bytes count: uint last: byte }')
  const value = {first:0, data:Uint8Array.of(42), count:128, last:255}
  const encoded = Uint8Array.of(0, 1, 42, 128, 1, 255)
  assert.deepEqual(repo.encode('Mixed', value), encoded)
  assert.deepEqual(repo.decode('Mixed', encoded), value)
  assert.throws(() => repo.decode('Mixed', encoded.subarray(0, -1)), /Truncated field/)
  for (const invalid of [-1, 256, 1.5]) assert.throws(() => repo.encode('byte', invalid), /Invalid byte/)
})

test('writer preserves scalar and bulk writes across buffer growth', () => {
  const codec = compile('type Batch = struct { ids: Array[uint] payload: Bytes end: byte }').type('Batch')
  const ids = Array.from({length: 300}, (_, i) => i % 128)
  const payload = new Uint8Array(4096).fill(0xa5)
  const encoded = codec.encode({ids, payload, end: 255})
  assert.deepEqual(encoded, Uint8Array.of(0xac, 0x02, ...ids, 0x80, 0x20, ...payload, 255))
})
