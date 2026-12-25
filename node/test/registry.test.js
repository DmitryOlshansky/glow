import {it} from 'node:test'
import assert from 'node:assert/strict'
import {registry} from '../src/registry.js'
import {synchronize} from '../src/sync.js'
import {readdress} from '../src/store.js'

const a = {id:'a'.repeat(64),prefix:'fd00:a::/64'}
const b = {id:'b'.repeat(64),prefix:'fd00:b::/64'}
const data = {name:'journal',type:'Log[String]',typeId:'e0'+'00'.repeat(16)}
function memory() {
    const partitions = new Map()
    return {load:() => structuredClone([...partitions.values()]),
        save:part => partitions.set(part.id,structuredClone(part))}
}
function open(peer,store,retention = 256) {
    const db = registry({...peer,store,retention,changed() {}})
    return {registry:db,identity:peer,version:db.version,get revision(){ return db.version(peer.id) }}
}

it('keeps snapshots invisible until clean finish and resumes a committed delta after restart',async () => {
    const store = memory()
    let replica = open(b,store)
    const source = open(a,memory())
    const owner = source.registry
    const row = owner.mutate('create',1,data)
    replica.registry.claim(a)
    const sent = []
    const receiver = () => synchronize(replica,a,(_,m) => sent.push(m))
    const interrupted = receiver()
    await interrupted.compare(owner.vector())
    await interrupted.receive(['begin',1,1,'snapshot'])
    await interrupted.receive(['snapshot',1,0,[row]])
    await interrupted.receive(['end',1,1,1])
    interrupted.close()
    replica = open(b,store)
    assert.equal(replica.version(a.id),0)
    assert.deepEqual(replica.registry.rows(a.id),[])
    const resumed = receiver()
    await resumed.compare(owner.vector())
    await interrupted.receive(['finish',1])
    assert.equal(replica.version(a.id),0)
    await resumed.receive(['begin',1,1,'snapshot'])
    await resumed.receive(['snapshot',1,0,[row]])
    owner.mutate('update',1,{name:'changed'})
    owner.mutate('delete',1)
    await resumed.compare(owner.vector())
    await resumed.receive(['end',1,1,1])
    await resumed.receive(['finish',1])
    assert.deepEqual(sent.at(-1),['open',2,1,false])
    assert.deepEqual(replica.registry.rows(a.id),[row])
    await resumed.receive(['begin',2,3,'delta'])
    await resumed.receive(['delta',2,2,[owner.events()[1]]])
    resumed.close()
    replica = open(b,store)
    assert.equal(replica.version(a.id),2)
    assert.equal(replica.registry.rows(a.id)[0].name,'changed')
    const final = receiver()
    await final.compare(owner.vector())
    assert.deepEqual(sent.at(-1),['open',1,2,false])
    await final.receive(['begin',1,3,'delta'])
    await final.receive(['delta',1,3,[owner.events()[2]]])
    await final.receive(['end',1,3,1])
    await final.receive(['finish',1])
    assert.deepEqual(replica.registry.rows(a.id),[])
})

it('validates contiguous batches atomically and detects conflicting replay',() => {
    const db = open(b,memory()).registry
    db.claim(a)
    const owner = open(a,memory()).registry
    owner.mutate('create',1,data)
    owner.mutate('update',1,{name:'renamed'})
    const [first,second] = owner.events()
    assert.throws(() => db.apply(a,0,[first,{...second,revision:3}]),/gap/)
    assert.equal(db.version(a.id),0)
    db.apply(a,0,[first])
    db.apply(a,0,[first,second])
    assert.equal(db.version(a.id),2)
    assert.throws(() => db.apply(a,0,[{...first,row:null}]),/replay/)
    assert.throws(() => db.install(a,3,[first.row,first.row]),/order/)
    assert.equal(db.version(a.id),2)
})

it('rejects mixed modes, incomplete snapshots, invalid counts and stale cuts',async () => {
    for (const message of [['delta',1,1,[{}]],['finish',1],['end',1,1,2],['end',1,2,0],['snapshot',1,2,[{}]]]) {
        const node = open(b,memory())
        node.registry.claim(a)
        const s = synchronize(node,a,()=>{})
        await s.compare({[a.id]:1})
        await s.receive(['begin',1,1,'snapshot'])
        await assert.rejects(s.receive(message))
        assert.equal(node.version(a.id),0)
    }
})

it('preserves reservations, allocation and revision through explicit readdressing',() => {
    const store = memory()
    const db = open(a,store).registry
    db.claim(b)
    db.mutate('create',1,data)
    db.mutate('create',2,data)
    db.mutate('delete',2)
    assert.throws(() => db.mutate('create',2,data),/allocated/)
    assert.throws(() => readdress(store,a.id,b.prefix),/conflict/)
    const moved = readdress(store,a.id,'fd00:c::/64')
    const next = open(moved,store).registry
    assert.equal(next.next,3)
    assert.equal(next.generation,2)
    assert.equal(next.version(a.id),4)
    assert.equal(next.cut(3).mode,'snapshot')
    assert.equal(next.rows(a.id)[0].address,'fd00:c::1')
    assert.throws(() => next.claim({...b,id:'d'.repeat(64)}),/conflict/)
})

it('never publishes a failed durable mutation and pins a finite cut across compaction',() => {
    const store = memory()
    const db = open(a,store,1).registry
    db.mutate('create',1,data)
    const before = db.cut(0)
    db.mutate('delete',1)
    assert.equal(before.items.length,1)
    assert.equal(db.cut(0).items.length,0)
    assert.throws(() => db.cut(3),/Mismatch/)
    store.save = () => { throw Error('disk full') }
    assert.throws(() => db.mutate('create',2,data),/disk full/)
    assert.equal(db.next,2)
    assert.equal(db.version(a.id),2)
})
