import {it} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {freeze,hex} from '../../firefly/src/idl/index.js'
import {explorerSchema,inspect,argumentsFor,format,example,writerItems} from '../src/explorer.js'
import {createNode} from '../src/core.js'
import {identity} from '../src/link.js'

const storage = readFileSync(new URL('../../firefly/storage.firefly',import.meta.url),'utf8')
const extension = freeze(`module demo import glow.storage
    struct Reading { time: u64 data: Bytes enabled: bool }
    resource Sensor {
        Send(batch: List[Reading], labels: Map[String,u64], comment: Optional[String]) -> u64
    }
    resource Both : Log[String], Log[u64] {}`,[storage])
const schema = explorerSchema(storage,[extension])
const resource = type => ({type,typeId:hex(schema.typeId(type))})

it('inspects generic and specialized methods only when the type ID matches',async () => {
    const methods = inspect(schema,resource('Log[u64]'))
    assert.equal(methods[2].label,'Follow(offset: u64) → Reader[u64]')
    assert.match(inspect(schema,resource('LogFactory'))[0].label,/Create\[T: Storable\]/)
    await assert.rejects(schema.call('LogFactory','Create',['Reader[String]']),/Storable/)
    assert.throws(() => inspect(schema,{...resource('Log[u64]'),type:'Log[String]'}),/Type ID/)
    assert.throws(() => inspect(schema,{type:'Unknown'}),/Unknown type/)
})

it('preserves exact numbers and rejects invalid JSON arguments before dispatch',async () => {
    const op = await schema.call('Log[u64]','Append')
    const limit = '{"value":"18446744073709551615"}'
    assert.equal(argumentsFor(schema,op,limit).value,2n**64n-1n)
    assert.throws(() => argumentsFor(schema,op,'{"value":18446744073709551615}'),/quoted/)
    assert.throws(() => argumentsFor(schema,op,'{"value":-1}'),/range/)
    assert.throws(() => argumentsFor(schema,op,'{"typo":1}'),/Unknown field/)
    assert.throws(() => argumentsFor(schema,op,'{}'),/Missing required/)
    assert.deepEqual(writerItems(schema,schema.type('u64'),'["42",0]'),[42n,0])
    assert.throws(() => writerItems(schema,schema.type('u8'),'[256]'),/range/)
})

it('loads custom schemas and converts nested records, maps, optionals and bytes',async () => {
    const op = await schema.call('Sensor','Send')
    const template = example(schema,{kind:'struct',fields:op.fields})
    assert.deepEqual(template,{batch:[],labels:[],comment:null})
    const data = {batch:[{time:'99',data:'ab01',enabled:true}],labels:[['a','10']],comment:{some:'ok'}}
    const args = argumentsFor(schema,op,JSON.stringify(data))
    assert.deepEqual(args.batch[0].data,Uint8Array.of(171,1))
    assert.equal(args.labels.get('a'),10n)
    assert.deepEqual(JSON.parse(format(args)),data)
    assert.equal(format(undefined),'Unit')
})

it('dispatches ambiguous inherited methods through the selected declaring type',async () => {
    const node = createNode({schema,prefix:'fd00:1::/64',identity:await identity()})
    const target = await node.publish({name:'Both',type:'Both',authorize:()=>true,disclose:()=>true,
        invoke:op => op.declaring.args[0].name === 'String' ? 1n : 2n})
    const entries = inspect(schema,target).filter(e => e.method.name === 'First')
    await assert.rejects(node.call(target,'First'),/ambiguous/)
    for (const [i,{declaringId}] of entries.entries())
        assert.equal(await node.call(target,'First',{},{declaringId}),BigInt(i+1))
    assert.equal(entries.length,2)
})

it('isolates conflicting and malformed schema bundles while preserving local types',async () => {
    const node = createNode({schema,prefix:'fd00:1::/64',identity:await identity()})
    const peer = {prefix:'fd00:7::/64',id:(await identity()).id}
    for (const sources of [['bad'],[storage+' '],['x'.repeat(50000)],Array(17).fill(storage)]) {
        const detach = node.install(peer,()=>{},sources)
        assert.ok(node.schemaStatus(peer.prefix).error)
        assert.equal(node.schemaFor({owner:peer.id,address:'fd00:7::1'}),schema)
        detach()
    }
})

it('bounds expansion work for compact received schema definitions',async () => {
    const node = createNode({schema,prefix:'fd00:1::/64',identity:await identity()})
    const peer = {prefix:'fd00:7::/64',id:(await identity()).id}
    const aliases = Array.from({length:18},(_,i) => 'alias A'+(i+1)+' = Result[A'+i+',A'+i+']')
    const detach = node.install(peer,()=>{},['module costly alias A0 = String '+aliases.join(' ')])
    assert.match(node.schemaStatus(peer.prefix).error,/work limit/)
    detach()
})
