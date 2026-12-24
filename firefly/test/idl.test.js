import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {compile, freeze, compatibility, dispatchTable, hex, unhex, encodeTypeId, decodeTypeId, encode, decode,
    encodeArguments, decodeArguments} from '../src/idl/index.js'
import {concat, Cursor, readTypeId} from '../src/idl/wire.js'

const storage = readFileSync(new URL('../storage.firefly', import.meta.url), 'utf8')
const schema = compile(storage + `
@id(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)
struct Matrix[T,R:u64,C:u64] { @1 data: Array[Array[T,C],R] }`)
const draft = body => compile(freeze('module example ' + body))

describe('Firefly draft 0.1', () => {
    it('freezes once, preserves comments and skips reserved numbers', () => {
        const source = freeze(`module test // comment
            struct X { a: String reserved @5 @2 b: bool }
            enum E { A B }
            open variant V { A B { a: X } }
            resource Service { Do(x: X) -> E }`)
        assert.equal(freeze(source), source)
        assert.match(source, /\/\/ comment/)
        assert.match(source, /@6 a: String/)
        assert.match(source, /A = 0 B = 1/)
        assert.match(source, /Do\(@1 x: X\)/)
        assert.throws(() => compile('module test struct Missing {}'))
    })

    it('resolves imported aliases, recursive types and generic inheritance', async () => {
        const s = compile(freeze(`module client import glow.storage
            alias Alias = glow.storage.Log[String]
            struct Tree { children: List[Tree] }
            resource Left : Alias {}
            resource Right : Log[String] {}
            resource Diamond : Left, Right {}
            resource Dual : Log[String], Log[u64] {}
            resource Batch[T: Storable] : Log[List[T]] {}`, [storage]), [storage])
        assert.deepEqual(s.typeId('Alias'), s.typeId('Log[String]'))
        assert.equal(s.methods('Diamond').length, 3)
        assert.equal(s.methods('Dual').length, 6)
        await assert.rejects(s.call('Dual','First'), /ambiguous/)
        assert.notDeepEqual((await s.call('Log[String]', 'First')).selector,
            (await s.call('Log[u64]', 'First')).selector)
        const call = await s.call('Batch[String]', 'Append')
        assert.deepEqual(call.selector, (await s.call('Log[List[String]]', 'Append')).selector)
        assert.equal(call.fields[0].type.args[0].name, 'String')
        assert.deepEqual(decode(s, 'Tree', encode(s, 'Tree', {children: []})), {children: []})
    })

    it('rejects invalid schemas and specializations', async () => {
        for (const body of [
            'struct A { @1 a: bool @1 b: String }', 'struct A { x: A }',
            'alias A = B alias B = A', 'resource A : B {} resource B : A {}',
            'struct A { x: Set[f32] }', 'struct A { x: u8 = 256 }',
            'struct A[T] { x: Map[T,String] }', 'struct A { x: Array[String,String] }',
            'struct A { x: List[u64,u64] }', 'resource R[T] { F[T]() }',
            'struct A { x: Reader[Bytes] } struct Box[T: Storable] {} alias Bad = Box[List[A]]',
            'struct A { x: String = 3 }', 'open struct A {}',
            '@id(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) enum A {} @id(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) struct B {}'
        ]) assert.throws(() => draft(body), undefined, body)
        await assert.rejects(schema.call('LogFactory','Create',['Optional[Reader[u8]]']), /Storable/)
        assert.throws(() => schema.type('Matrix[String,3,-1]'))
        assert.throws(() => schema.type('Log[Resource]'))
    })

    it('matches TypeId vectors including the binary amendment', () => {
        const vectors = {
            u64:'09', 'List[u64]':'1009', 'Optional[Bytes]':'110f',
            'Map[String,List[Optional[f64]]]':'160e10110d', 'Array[u8,16]':'150310',
            'Array[Array[f32,4],4]':'15150c0404', 'Array[u8,128]':'15038001',
            'Log[String]':'e100112233445566778899aabbccddeeff0e',
            'Log[u64]':'e100112233445566778899aabbccddeeff09',
            LogFactory:'e0102132435465768798a9bacbdcedfe0f',
            'Matrix[f32,4,4]':'83aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0c70047004',
            VarInt:'18', 'List[VarUInt]':'1019'
        }
        for (const [name, bytes] of Object.entries(vectors)) {
            assert.equal(hex(schema.typeId(name)), bytes)
            assert.equal(hex(encodeTypeId(schema.fromId(decodeTypeId(unhex(bytes))))), bytes)
        }
        for (const bytes of ['1a','10','1609','15038000','7004','090e','e0ff',
            'e100112233445566778899aabbccddeeff','10'.repeat(32)+'00',
            '9f'+'00'.repeat(16)+'01'+'00','1503'+'ff'.repeat(9)+'02'])
            assert.throws(() => decodeTypeId(unhex(bytes)))
        const c = new Cursor(unhex('090e'))
        assert.equal(readTypeId(c).name, 'u64')
        assert.equal(readTypeId(c).name, 'String')
        const extended = '9f'+'00'.repeat(16)+'1f'+'00'.repeat(31)
        assert.equal(hex(encodeTypeId(decodeTypeId(unhex(extended)))), extended)
    })

    it('matches compact and extended call prefixes and bounded arguments', async () => {
        for (const [resource, method, args, expected] of [
            ['Log[String]','Append',[],'023128734f0a6cd3'],
            ['Log[u64]','Append',[],'8c0ee915d34e8e3e'],
            ['LogFactory','Create',['String'],'d08897586a6960420e'],
            ['LogFactory','Create',['u64'],'d08897586a69604209'],
            ['LogFactory','Create',['List[u64]'],'d08897586a6960421009']
        ]) assert.equal(hex((await schema.call(resource,method,args)).compact), expected)
        const call = await schema.call('LogFactory','Create',['u64'])
        assert.equal(hex(call.extended),'ffeeddccbbaa99887766554433221100e0102132435465768798a9bacbdcedfe0f09')
        const args = encodeArguments(schema, call, {name:'events'})
        assert.equal(hex(concat(call.compact,args)), 'd08897586a69604209066576656e7473')
        assert.deepEqual(decodeArguments(schema, call, args), {name:'events'})
    })
})

describe('Firefly binary values', () => {
    const s = draft(`struct Point { x: f32 y: f32 }
        struct Text { value: String }
        open variant Event { Click { x: u8 } Stop }
        open enum State { Ready = 1 }`)
    it('matches canonical scalar and composite encodings', () => {
        for (const [type,value,bytes] of [
            ['i16',-2,'feff'],['u32',300,'2c010000'],['VarUInt',300n,'ac02'],
            ['VarInt',-65n,'8101'],['VarInt',-(1n<<63n),'ff'.repeat(9)+'01'],
            ['i128',-1n,'ff'.repeat(16)],['String','π','02cf80'],['String','\ufeff','03efbbbf'],
            ['f32',-0,'00000080'],['Optional[Unit]',{some:undefined},'01'],
            ['Result[VarUInt,String]',{tag:0,value:300n},'0002ac02'],
            ['Map[u16,bool]',new Map([[1,false],[256,true]]),'02000101010000'],
            ['List[Point]',[{x:1,y:2},{x:3,y:4}],'02080000803f000000400000404000008040'],
            ['List[Point]',[],'0000'],['Array[Point,0]',[],'00'],
            ['List[Text]',[{value:'a'},{value:'bc'}],'020002016103026263'],
            ['Event',{tag:1,value:{x:42}},'01012a'],['Event',{tag:9,unknown:unhex('ff')},'0901ff'],
            ['State',99,'63']
        ]) {
            assert.equal(hex(encode(s,type,value)),bytes,type)
            assert.deepEqual(decode(s,type,unhex(bytes)),value,type)
        }
    })
    it('keeps nested record boundaries and transmitted strides across revisions', () => {
        const old = freeze('module m struct Pixel { intensity: u8 } struct Sample { pixel: Pixel flag: bool }')
        const a = compile(old), b = compile(old.replace('intensity: u8','intensity: u8 @2 alpha: u8 = 255'))
        const v1 = {pixel:{intensity:42},flag:true}
        const v2 = {pixel:{intensity:42,alpha:128},flag:true}
        assert.equal(hex(encode(a,'Sample',v1)),'03012a01')
        assert.equal(hex(encode(b,'Sample',v2)),'04022a8001')
        assert.deepEqual(decode(a,'Sample',unhex('04022a8001')),v1)
        assert.equal(decode(b,'Sample',unhex('03012a01')).pixel.alpha,255)
        assert.throws(() => decode(b,'Sample',unhex('03022a80')))
        for (const type of ['List[Pixel]', 'Array[Pixel,2]']) {
            assert.deepEqual(decode(a,type,encode(b,type,[v2.pixel,v2.pixel])),[v1.pixel,v1.pixel])
            assert.equal(decode(b,type,encode(a,type,[v1.pixel,v1.pixel]))[1].alpha,255)
        }
    })
    it('rejects malformed, truncated and excessive inputs', () => {
        for (const [type, bytes] of [
            ['VarUInt','8000'],['VarInt','80'],['VarUInt','ff'.repeat(9)+'02'],['u32','01'],
            ['String','02c080'],['Optional[u8]','01'],['List[Point]','0008'],
            ['List[Point]','0208'+'00'.repeat(8)],['List[Point]','01060000803f0000'],
            ['Set[u8]','020505'],['Set[u8]','020504'],['Result[Unit,u8]','0001ff'],
            ['TypeId','1a'],['bool','02'],['Array[Unit,999999999]',''],['Reader[u8]','00']
        ]) assert.throws(() => decode(s,type,unhex(bytes)),undefined,type)
        assert.throws(() => encode(s,'u8',256))
        assert.throws(() => encode(s,'String','\ud800'))
    })
    it('requires explicit trust for Any and preserves float bits on request', () => {
        const options = {trustAny: t => t.name === 'u16'}
        const bytes = encode(s,'Any',{type:'u16',value:300},options)
        assert.equal(hex(bytes),'05022c01')
        assert.throws(() => decode(s,'Any',bytes))
        assert.equal(decode(s,'Any',bytes,options).value,300)
        const bits = unhex('0100807f')
        assert.deepEqual(encode(s,'f32',decode(s,'f32',bits,{floatBits:true})),bits)
    })
})

describe('Provider dispatch', () => {
    it('resolves both forms against installed interfaces and validates method actuals', async () => {
        const resolve = await dispatchTable(schema, ['LogFactory', 'Log[String]'])
        const call = await schema.call('LogFactory','Create',['u64'])
        for (const mode of ['compact','extended']) {
            const request = concat(call[mode], encodeArguments(schema, call, {name:'events'}))
            const received = resolve(request, mode)
            assert.deepEqual(received.call.result, schema.type('Log[u64]'))
            assert.deepEqual(decodeArguments(schema,received.call,received.arguments), {name:'events'})
        }
        assert.throws(() => resolve(concat(call.selector,[0x13,0x03])), /Storable/)
        assert.throws(() => resolve(call.selector), /Truncated/)
        assert.throws(() => resolve(new Uint8Array(8)), /Unknown/)
    })
    it('rejects compact collisions and permits exact extended dispatch', async () => {
        const resolve = await dispatchTable(schema, ['Log[String]', 'Log[u64]'], () => new Uint8Array(8))
        assert.throws(() => resolve(new Uint8Array(8)), /Ambiguous/)
        const call = await schema.call('Log[String]', 'First')
        assert.deepEqual(resolve(call.extended,'extended').call.declaring, schema.type('Log[String]'))
    })
    it('binds method constants before decoding values', async () => {
        const s = draft('resource R { Send[N:u64](data:Array[u8,N]) }')
        const resolve = await dispatchTable(s,['R'])
        const call = await s.call('R','Send',[128n])
        assert.equal(hex(call.compact.slice(8)), '708001')
        assert.equal(resolve(call.compact).call.fields[0].type.args[1],128n)
    })
})

describe('Publication checks', () => {
    const source = freeze(`module example
        struct Info[T] { @2 x:T @3 y:u8 = 5 reserved @7 }
        open variant Change { Add { x:String } }
        resource R { Put[T](value: Info[T]) -> Reader[T] }`)
    const check = (before,after) => compatibility(compile(source),compile(source.replace(before,after)))
    it('permits renames, trailing defaults, and open alternatives', () => {
        assert.deepEqual(check('x:T','other:T'),[])
        assert.deepEqual(check('reserved @7','reserved @7 @8 z:Optional[String]'),[])
        assert.deepEqual(check('x:String }','x:String } @2 Remove'),[])
        assert.deepEqual(check('Info[T])','Info[T], @2 flag:bool = false)'),[])
    })
    it('reports changed slots, endpoint roles, gaps and missing operations', () => {
        assert.match(check('y:u8','y:u16')[0], /changed type/)
        assert.match(check('= 5','= 6')[0], /default/)
        assert.match(check('Reader','Writer')[0], /result/)
        assert.match(check('reserved @7','@4 extra:bool = false reserved @7')[0], /gap/)
        assert.match(check('x:String','x:Bytes')[0], /changed type/)
        assert.match(check(source.match(/@id\(0x\w+\) Put.*?Reader\[T\]/)[0], '')[0], /removed/)
    })
})

describe('Nested layouts', () => {
    it('distinguishes nested wrappers from expanding required recursion', () => {
        const s = draft('struct Box[T] { v:T } struct Data { x:Box[Box[u8]] }')
        const value = {x:{v:{v:42}}}
        assert.deepEqual(decode(s,'Data',encode(s,'Data',value)),value)
        assert.throws(() => draft('struct Loop[T] { x: Loop[List[T]] }'), /finite/)
        assert.throws(() => draft('resource R[T,T] {}'), /Duplicate/)
    })
    it('materializes zero-size array fields at the record boundary', () => {
        const s = draft('struct Z { a:Array[Unit,2] b:Array[u8,0] c:Optional[u8] }')
        assert.deepEqual(decode(s,'Z',unhex('00')), {a:[undefined,undefined],b:[],c:null})
    })
})
