import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
const main=fileURLToPath(new URL('../src/main.ts',import.meta.url))
async function until(fn:()=>Promise<any>) {
  const deadline=Date.now()+7000
  while(Date.now()<deadline) { if(await fn()) return; await delay(40) }
  assert.fail('Convergence deadline exceeded')
}
test('three-process TLS chain converges across partitions, compaction, conflict and restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'glow-')), key=join(dir,'tls.key'), cert=join(dir,'tls.pem')
  const children=new Set<any>(), logs:string[]=[]
  t.after(async()=>{
    await Promise.all([...children].map(async p=>{if(p.exitCode===null && !p.signalCode){const end=once(p,'exit'); p.kill('SIGKILL'); await end}}))
    rmSync(dir,{recursive:true,force:true})
  })
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'})
  const configs=['a','b','c','d'].map((name,i)=>{
    const db=join(dir,name+'.db'), prefix='fd00:'+ (i===3?1:i+1)+'::/64'
    const owner=execFileSync(process.execPath,[main,'init',db,prefix],{encoding:'utf8'}).trim()
    return {db,prefix,owner,key,cert,ca:cert,port:0,httpPort:0,retention:4,interval:70,allow:[] as string[]}
  })
  for(const c of configs) c.allow=configs.filter(o=>o!==c).map(o=>o.owner)
  async function start(i:number) {
    const c=configs[i], path=join(dir,i+'.json'); writeFileSync(path,JSON.stringify(c))
    const p=spawn(process.execPath,[main,path],{stdio:['ignore','pipe','pipe']}); children.add(p)
    const reader=createInterface({input:p.stdout})
    p.stderr.on('data',b=>logs.push(String(b)))
    const ready:any=await new Promise((resolve,reject)=>{
      p.once('exit',()=>reject(Error('Node exited: '+logs.slice(-6).join(' '))))
      reader.on('line',line=>{logs.push(line); const e=JSON.parse(line); if(e.event==='ready') resolve(e)})
    })
    async function api(path:string,method='GET',body?:any) {
      const r=await fetch('http://127.0.0.1:'+ready.httpPort+'/v1/'+path,{method,body:body===undefined?undefined:JSON.stringify(body)})
      const json=await r.json(); assert.ok(r.ok,JSON.stringify(json)); return json
    }
    return {api,port:ready.peerPort,connect:(port:number)=>api('peers/connect','POST',{endpoint:'tls://127.0.0.1:'+port}),
      stop:async()=>{const end=once(p,'exit'); p.kill('SIGKILL'); await end; children.delete(p)}}
  }
  const owner=configs[0].owner
  let a=await start(0), b=await start(1), c=await start(2)
  const create=(i:number)=>a.api('resources','POST',{type:'item'+i})
  await Promise.all(Array.from({length:12},(_,i)=>create(i)))
  await Promise.all([a.connect(b.port), b.connect(a.port), c.connect(b.port)])
  const caught=async(rev:number)=>until(async()=>(await c.api('sync')).vector[owner]===rev)
  await caught(12)
  await until(async()=>(await b.api('sync')).vector[owner]===12)
  assert.deepEqual(await c.api('registry'),await a.api('registry')); assert.deepEqual((await c.api('peers')).connected,[configs[1].owner])
  await a.api('resources/1','DELETE'); await caught(13)
  await b.stop()
  await a.api('node/readdress','POST',{prefix:'fd01::/64'})
  await Promise.all(Array.from({length:8},(_,i)=>create(i+20)))
  assert.equal((await c.api('sync')).vector[owner],13)
  assert.ok((await c.api('registry'))[0].deleted)
  const bp=b.port; configs[1].port=bp; b=await start(1)
  await caught(22); assert.deepEqual(await c.api('registry'),await a.api('registry'))
  await until(async()=>(await c.api('peers')).claims.find((v:any)=>v.owner===owner)?.generation===2)
  await a.stop(); a=await start(0); assert.equal((await a.api('node')).revision,22)
  assert.equal((await create(99)).id,21); await a.connect(b.port); await caught(23)
  // D reuses A’s retired prefix after C receives the relayed withdrawal.
  let d=await start(3); await d.connect(c.port)
  await until(async()=>(await c.api('peers')).connected.includes(configs[3].owner))
  await d.stop()
  const outsider=configs[3].owner
  configs[2].allow=configs[2].allow.filter(x=>x!==outsider)
  await c.stop(); c=await start(2); d=await start(3); await d.connect(c.port)
  await until(async()=>(await c.api('sync')).rejections>0)
  assert.ok(!(await c.api('peers')).connected.includes(outsider))
  // A new database at a prefix still reserved by C is rejected despite the owner being offline.
  await d.stop(); configs[3].db=join(dir,'replacement.db'); configs[3].prefix='fd01::/64'
  configs[3].owner=execFileSync(process.execPath,[main,'init',configs[3].db,configs[3].prefix],{encoding:'utf8'}).trim()
  await c.stop(); configs[2].allow.push(configs[3].owner); c=await start(2); d=await start(3)
  await d.connect(c.port)
  await until(async()=>(await c.api('sync')).conflicts>0)
  await d.api('node/readdress','POST',{prefix:'fd04::/64'})
  await until(async()=>(await c.api('peers')).connected.includes(configs[3].owner))
})
