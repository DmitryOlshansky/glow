import test from 'node:test'
import assert from 'node:assert/strict'
import {Store} from '../src/store.ts'
import {wire} from '../src/network.ts'
import {compile} from '../src/codec.ts'
test('canonical integers, stable method IDs and bounded decoding',()=>{
  for(const [n,bytes] of [[-2,[3]],[-1,[1]],[0,[0]],[1,[2]],[64,[128,1]],[-65,[129,1]]] as const) {
    assert.deepEqual([...wire.encode('int',n)],bytes); assert.equal(wire.decode('int',Uint8Array.from(bytes)),n)
  }
  for(const n of [-(1n<<63n),(1n<<63n)-1n]) assert.equal(wire.decode('int',wire.encode('int',n)),n)
  for(const bad of [[128],[128,0],[0,0],Array(11).fill(255)]) assert.throws(()=>wire.decode('uint',Uint8Array.from(bad)))
  assert.throws(()=>wire.decode('Bytes',Uint8Array.of(2,1)))
  assert.equal(compile('proto P { msg b() @9 msg a() @1 }').method('P','a').id,1)
  assert.throws(()=>compile('proto P { msg b() @9 msg a() @9 }'))
})
test('gap rollback, replay, stale and partial snapshots, allocator rollback and readdress',()=>{
  const a=new Store(':memory:','fd00::/64'), b=new Store(':memory:','fd01::/64'), owner=a.state().owner
  assert.throws(()=>a.mutate('create',0,{tags:0}))
  assert.equal(a.mutate('create',0,{}).id,1)
  a.mutate('update',1,{type:'new'}); a.mutate('delete',1,{})
  const [one,two,three]=a.events(0,3)
  assert.throws(()=>b.apply(owner,[one,three]))
  assert.deepEqual(b.records(),[]); assert.equal(b.vector()[owner],undefined)
  b.apply(owner,[one,two,three]); b.apply(owner,[one,two]); b.install(owner,2,[])
  assert.deepEqual(b.records(),a.records())
  assert.throws(()=>b.install(owner,5,[one.resource[0],one.resource[0]]))
  assert.equal(b.vector()[owner],3); assert.equal(b.records()[0].deleted,true)
  a.mutate('create',0,{}); a.mutate('readdress',0,{prefix:'2001:db8:0:1::/64'})
  b.apply(owner,a.events(3,5)); assert.deepEqual(b.records(),a.records())
  assert.equal(b.records()[1].address,'2001:db8:0:1::2')
})

test('checkpoint chunks stay at R across writes, with subsequent delta catch-up',async()=>{
  const {SyncEngine}=await import('../src/sync.ts')
  const a=new Store(':memory:','fd00::/64'), b=new Store(':memory:','fd01::/64')
  const owner=a.state().owner
  for(let i=0;i<50;i++) a.mutate('create',0,{type:'x'.repeat(2000)})
  // Use the real owner's request handlers without TLS to schedule a write at a precise chunk boundary.
  const authority=new SyncEngine(a,wire,owner,async()=>{throw Error('Unexpected RPC')})
  const replica=new SyncEngine(b,wire,b.state().owner,async()=>{throw Error('Unexpected RPC')})
  let chunks=0
  replica.call=async (_owner:string,method:string,args:object)=>{
    const reply=await authority.serve(method,args)
    if(method==='snapshot' && ++chunks===1) a.mutate('create',0,{type:'during transfer'})
    return reply
  }
  await replica.sync(owner)
  assert.ok(chunks>1); assert.equal(b.vector()[owner],50)
  await replica.sync(owner); assert.deepEqual(b.records(),a.records())
})

test('a killed process cannot leave an allocation, event batch, or snapshot half committed',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {spawnSync}=await import('node:child_process')
  const dir=mkdtempSync(join(tmpdir(),'glow-rollback-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'state.db'), net='fd00::/64'
  const original=new Store(file,net)
  original.mutate('create',0,{type:'keep'}); original.db.close()
  const module=new URL('../src/store.ts',import.meta.url).href
  for (const action of ['create','apply','install']) {
    const child=spawnSync(process.execPath,['--input-type=module','-e',`
      import {Store} from ${JSON.stringify(module)}
      const db=new Store(${JSON.stringify(file)},'fd00::/64')
      const row={...db.records()[0],owner:'remote'}
      const save=db.save.bind(db)
      db.save=(r)=>{save(r);process.kill(process.pid,'SIGKILL')}
      if('${action}'==='create') db.mutate('create',0,{})
      if('${action}'==='apply') db.apply('remote',[{kind:'put',revision:1,resource:[row]}])
      if('${action}'==='install') db.install('remote',1,[row])
    `])
    assert.equal(child.signal,'SIGKILL',String(child.stderr))
    const restarted=new Store(file,net)
    assert.equal(restarted.state().next,2); assert.equal(restarted.state().rev,1)
    assert.equal(restarted.vector().remote,undefined)
    assert.equal(restarted.records().length,1); assert.equal(restarted.events(0,5).length,1)
    restarted.db.close()
  }
})

test('a signed hello is bound to its TLS session and allowed identity',async()=>{
  const {verifyHello}=await import('../src/network.ts')
  const {sign,randomBytes}=await import('node:crypto')
  const {owner,secret}=new Store(':memory:','fd00::/64').state()
  const signed=(type:string,value:any)=>{
    const body=wire.encode(type,value)
    return {body,signature:sign(null,Buffer.concat([Buffer.from('Glow/1/'+type+'\0'),body]),secret)}
  }
  const payload={owner,generation:1,prefix:'fd00::/64'}
  const envelope=signed('Claim',payload)
  const claim={claim:payload,signature:envelope.signature}
  const encoded=Uint8Array.from([...envelope.body,...claim.signature])
  assert.deepEqual(wire.encode('SignedClaim',claim),encoded)
  assert.deepEqual(wire.decode('SignedClaim',encoded).claim,payload)
  const binding=randomBytes(32), proof=signed('Proof',{version:5,binding,claim}).signature
  const hello={version:5,claim,proof}
  assert.equal(verifyHello(hello,binding,'peer',[owner]).owner,owner)
  assert.throws(()=>verifyHello(hello,randomBytes(32),'peer',[owner]),/invalid_signature/)
  assert.throws(()=>verifyHello(hello,binding,'peer',[]),/unauthorized/)
  proof[0]^=1; assert.throws(()=>verifyHello(hello,binding,'peer',[owner]),/invalid_signature/)
})

test('seeded mutation and replay schedule converges without resurrection',()=>{
  const a=new Store(':memory:','fd00::/64',1000), b=new Store(':memory:','fd01::/64'), owner=a.state().owner
  let seed=79
  const next=(limit:number)=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed%limit}
  for(let i=0;i<100;i++){
    const active=a.records().filter(r=>!r.deleted)
    if(!active.length || next(3)===0) a.mutate('create',0,{type:'item'})
    else a.mutate(next(4)===0?'delete':'update',active[next(active.length)].id,{tags:['v'+i]})
    const after=b.vector()[owner]??0
    if(next(4)===0) b.apply(owner,a.events(after,1+next(8)))
    if(after>0) b.apply(owner,a.events(next(after),1))
  }
  b.apply(owner,a.events(b.vector()[owner]??0,1000))
  assert.deepEqual(b.records(),a.records()); assert.deepEqual(b.vector(),a.vector())
})

test('claim relay preserves the owner signature and ignores delayed generations',async()=>{
  const {Network}=await import('../src/network.ts')
  const authority=new Store(':memory:','fd00::/64'), replica=new Store(':memory:','fd01::/64')
  const makeClaims=(store:Store)=> {
    const node=Object.assign(Object.create(Network.prototype),{store,...store.state(),claims:new Map(),conflicts:0})
    node.refreshClaim()
    return node
  }
  const a=makeClaims(authority), b=makeClaims(replica)
  const original=a.claimWire(a.claims.get(a.owner))
  b.observe(original,true)
  authority.mutate('readdress',0,{prefix:'fd02::/64'}); a.refreshClaim()
  const newer=a.claimWire(a.claims.get(a.owner))
  b.observe(newer); b.observe(original)
  assert.equal(replica.claims()[0].prefix,'fd02::/64')
  assert.throws(()=>b.observe(original,true),/stale_claim/)
  const forged={...newer,claim:{owner:a.owner,prefix:'fd03::/64',generation:3}}
  assert.throws(()=>b.observe(forged),/invalid_signature/)
  assert.equal(replica.claims()[0].generation,2)
})

test('routed RPC uses exactly 24 bytes per call ID',()=>{
  const id=Uint8Array.from({length:24},(_,i)=>i)
  assert.deepEqual(wire.encode('CallId',id),id)
  for (const length of [23,25]) assert.throws(()=>wire.encode('CallId',new Uint8Array(length)))
  const error=wire.method('Peer','error').args
  assert.deepEqual(error.encode({id,reason:''}),Uint8Array.of(...id,0))
})

test('peer responses carry ordinary bytes and registry calls require a valid owner signature',async()=>{
  const {Network}=await import('../src/network.ts')
  const {owner,secret}=new Store(':memory:','fd00::/64').state()
  const node=Object.assign(Object.create(Network.prototype),{owner,secret})
  const id=new Uint8Array(24), result=Uint8Array.of(7,8)
  const link={}, pending=new Map()
  node.pending=pending
  const received=new Promise(resolve=>pending.set(Buffer.from(id).toString('hex'),{link,resolve}))
  const codec=wire.method('Peer','response').args
  node.handle(link,'response',codec.decode(codec.encode({id,result})))
  assert.deepEqual(await received,result)

  const page={snapshot:false,events:[],reached:0,more:false}
  node.syncEngine={serve:async()=>page}
  let saved:Uint8Array
  node.call=async(destination,id,method,args)=>saved=await node.serveRegistry({destination,id,method,args})
  assert.deepEqual(await node.callRegistry(owner,'changes',{after:0}),page)
  node.call=async()=>saved
  await assert.rejects(node.callRegistry(owner,'changes',{after:0}),/invalid_signature/)
  node.call=async()=>wire.encode('Page',page)
  await assert.rejects(node.callRegistry(owner,'changes',{after:0}))
})
