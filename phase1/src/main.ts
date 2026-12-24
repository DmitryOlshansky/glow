import {Tun} from '../../phase2/tun.ts'
import http from 'node:http'
import {readFileSync} from 'node:fs'
import {Store} from './store.ts'
import {Network} from './network.ts'
import {prefix} from './registry.ts'
process.umask(0o077)
const args=process.argv.slice(2)
if (args[0]==='init') {
  const store=new Store(args[1],args[2]); console.log(store.state().owner); store.db.close()
} else {
  const config=JSON.parse(readFileSync(args[0],'utf8'))
  if (!Array.isArray(config.allow) || !Number.isInteger(config.retention??256) || (config.retention??256)<1) throw Error('Invalid configuration')
  const store=new Store(config.db,config.prefix,config.retention)
  const net=new Network(store,config)
  if (process.env.GLOW_TUN_FD) {
    const tun=new Tun(Number(process.env.GLOW_TUN_FD),config.tun??'glow0')
    net.tun=tun
    net.syncTun=()=>tun.reconcile(store.externalAddresses(),[...net.claims.values()].filter(c=>c.owner!==net.owner).map(c=>c.prefix))
    net.syncTun()
    tun.receive(data=>net.packet(data))
  } else if (config.tun) throw Error('Start TUN-enabled configurations with phase2/native.py')
  if(config.port!==undefined) await net.listen(config.port)
  const server=http.createServer(async(req,res)=>{
    try {
      // A loopback bind alone does not protect a browser user against DNS rebinding or cross-site writes.
      const host = req.headers.host ?? ''
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
          (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        res.writeHead(403).end(); return
      }
      const url=new URL(req.url!,'http://localhost'), path=url.pathname
      let size=0; const parts=[]
      for await (const part of req) { size+=part.length; if(size>65536) throw Error('Request too large'); parts.push(part) }
      const body=size ? JSON.parse(Buffer.concat(parts).toString()) : {}
      let result:any, status=200
      const s=store.state()
      if(req.method==='GET') {
        if(path==='/v1/node') result={identity:s.owner,prefix:s.prefix,generation:s.generation,revision:s.rev,peerPort:net.port}
        else if(path==='/v1/registry') result=store.records()
        else if(path==='/v1/peers') result={trusted:config.allow,connected:[...net.links.keys()],claims:[...net.claims.values()]}
        else if(path==='/v1/events') {
          if(url.searchParams.has('origin') && url.searchParams.get('origin')!==s.owner) throw Error('Only owner retains history')
          result=store.events(Number(url.searchParams.get('after')??0),64)
        } else if(path==='/v1/sync') {
          const vector=store.vector(), rows=store.records()
          result={vector,outstanding:net.pending.size,checkpoints:Object.fromEntries(net.syncEngine.installed),conflicts:net.conflicts,rejections:net.rejects,
            peerVectors:Object.fromEntries([...net.links].map(([owner,l])=>[owner,l.vector])),
            lag:Object.fromEntries([...net.routes()].map(([o,r])=>[o,Math.max(0,r.route.revision-(vector[o]??0))])),
            events:store.eventCount(),resources:rows.filter(r=>!r.deleted).length,tombstones:rows.filter(r=>r.deleted).length}
        }
      } else if(req.method==='POST' && path==='/v1/resources/external') {
        if (!net.tun) throw Error('RegisterExternal requires a TUN device')
        const row=store.mutate('registerExternal',0,body)
        try { net.syncTun!() } catch(e) {
          store.mutate('delete',row.id,{})
          net.syncTun!()
          throw e
        }
        result=row; status=201
      } else if(req.method==='POST' && path==='/v1/resources') { result=store.mutate('create',0,body); status=201 }
      else if(['PATCH','DELETE'].includes(req.method!) && /^\/v1\/resources\/[1-9]\d*$/.test(path))
        result=store.mutate(req.method==='PATCH'?'update':'delete',Number(path.split('/').pop()),body)
      else if(req.method==='POST' && path==='/v1/node/readdress') {
        const next=prefix(body.prefix)
        if([...net.claims.values()].some(c=>c.owner!==s.owner && c.prefix===next)) throw Error('address_conflict')
        result=store.mutate('readdress',0,{prefix:next}); net.refreshClaim()
      } else if(req.method==='POST' && path==='/v1/peers/connect') {net.connect(body.endpoint); result={connecting:body.endpoint}}
      else if(req.method==='POST' && path==='/v1/peers/listen') result={port:await net.listen(body.port)}
      if (result && (req.method==='DELETE' || path==='/v1/node/readdress')) net.syncTun?.()
      if(result===undefined) {status=404; result={error:'Unknown endpoint'}}
      if(result.revision && req.method!=='GET') console.log(JSON.stringify({event:'mutation',revision:result.revision}))
      res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(result))
    } catch(e) {res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:(e as Error).message}))}
  })
  server.listen(config.httpPort??0,'127.0.0.1',()=>{
    console.log(JSON.stringify({event:'ready',identity:net.owner,httpPort:(server.address() as any).port,peerPort:net.port}))
  })
}
