import {inspectPacket} from '../../phase2/routing.ts'
import type {Tun} from '../../phase2/tun.ts'
import {SyncEngine} from './sync.ts'
import tls from 'node:tls'
import { readFileSync } from 'node:fs'
import { createPublicKey, sign, verify, randomBytes } from 'node:crypto'
import {compile} from './codec.ts'
import {prefix, type RegistryStore} from './registry.ts'
export const wire = compile(readFileSync(new URL('../registry.firefly',import.meta.url),'utf8'))
const MAX_FRAME = 1024*1024, VERSION = 5
const log = (event: string, fields: object) => console.log(JSON.stringify({event,...fields}))
const domain = (name: string, body: Uint8Array) => Buffer.concat([Buffer.from('Glow/1/'+name+'\0'),body])
function check(owner: string,name: string,body: Uint8Array,sig: Uint8Array) {
  const der = Buffer.from(owner,'base64url')
  const key = createPublicKey({key:der,type:'spki',format:'der'})
  if (key.asymmetricKeyType !== 'ed25519' || key.export({format:'der',type:'spki'}).toString('base64url') !== owner ||
      !verify(null,domain(name,body),key,sig)) throw Error('invalid_signature')
}
export function verifyHello(hello:any,binding:Uint8Array,ownKey:string,allowed:string[]) {
  if (hello.version!==VERSION) throw Error('unsupported_handshake')
  const claim=hello.claim.claim
  if (claim.owner===ownKey || !allowed.includes(claim.owner)) throw Error('unauthorized')
  check(claim.owner,'Proof',wire.encode('Proof',{version:VERSION,binding,claim:hello.claim}),hello.proof)
  return claim
}
type Link = {socket:tls.TLSSocket, peer:string, routes:any[], vector:Record<string,number>, rank:string}
export class Network {
  store: RegistryStore; config:any; owner:string; secret:string; options:any
  links = new Map<string,Link>(); dialing = new Set<string>(); endpoints = new Set<string>()
  endpointPeers = new Map<string,string>()
  claims = new Map<string,any>(); pending = new Map<string,any>(); busy = new Set<string>()
  transit = new Map<string,{link:Link,via:Link,until:number}>()
  tun?: Tun
  syncTun?: ()=>void
  syncEngine: SyncEngine; rejects = 0; conflicts = 0
  server?: tls.Server; port?:number; timer:NodeJS.Timeout
  constructor(store: RegistryStore,config:any) {
    this.store=store; this.config=config
    const s=store.state(); this.owner=s.owner; this.secret=s.secret
    this.options={key:readFileSync(config.key),cert:readFileSync(config.cert),ca:readFileSync(config.ca),minVersion:'TLSv1.3'}
    for (const c of store.claims()) this.claims.set(c.owner,c)
    this.syncEngine=new SyncEngine(store,wire,this.owner,this.callRegistry.bind(this),log)
    this.refreshClaim()
    for (const endpoint of config.peers ?? []) this.connect(endpoint)
    this.timer=setInterval(()=>this.tick(),config.interval ?? 500)
  }
  signed(type:string,value:any) {
    const body=wire.encode(type,value)
    return {body,signature:sign(null,domain(type,body),this.secret)}
  }
  refreshClaim() {
    const s=this.store.state(), c={owner:s.owner,prefix:s.prefix,generation:s.generation}
    const signed=this.signed('Claim',c)
    this.claims.set(this.owner,{...c,sig:signed.signature.toString('base64url')})
  }
  claimWire({owner,prefix,generation,sig}:any) {
    return {claim:{owner,prefix,generation},signature:Buffer.from(sig,'base64url')}
  }
  observe(signed:any, admission=false) {
    const c=signed.claim
    check(c.owner,'Claim',wire.encode('Claim',c),signed.signature)
    if (prefix(c.prefix)!==c.prefix || !Number.isSafeInteger(c.generation) || c.generation<1) throw Error('invalid_claim')
    const old=this.claims.get(c.owner)
    if (old && old.generation>=c.generation) {
      if (old.generation===c.generation && old.prefix!==c.prefix) throw Error('contradictory_claim')
      if (admission && old.generation>c.generation) throw Error('stale_claim')
      if (!admission) return
    }
    const conflict=[...this.claims.values()].find(k=>k.owner!==c.owner && k.prefix===c.prefix)
    if (conflict) { this.conflicts++; throw Error('address_conflict '+conflict.owner+' '+c.prefix) }
    if (!old || old.generation<c.generation) {
      const record={...c,sig:Buffer.from(signed.signature).toString('base64url')}
      this.store.observe(c.owner,record); this.claims.set(c.owner,record)
    }
  }
  listen(port:number) {
    if (this.server) throw Error('Already listening')
    const server=tls.createServer(this.options,s=>this.attach(s))
    this.server=server
    return new Promise<number>((resolve,reject)=>{
      server.once('error',e=>{this.server=undefined; reject(e)})
      server.listen(port,this.config.peerHost ?? '127.0.0.1',()=>{
        this.port=(server.address() as any).port; resolve(this.port!)
      })
    })
  }
  connect(endpoint:string) {
    const url=new URL(endpoint)
    if (url.protocol!=='tls:' || !url.port) throw Error('Expected tls://host:port')
    this.endpoints.add(endpoint)
    const knownPeer = this.endpointPeers.get(endpoint)
    if (this.dialing.has(endpoint) || (knownPeer && this.links.has(knownPeer))) return
    this.dialing.add(endpoint)
    const s=tls.connect({...this.options,host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port)},()=>this.attach(s,endpoint))
    s.setTimeout(5000,()=>s.destroy())
    s.on('error',()=>{}); s.once('close',()=>this.dialing.delete(endpoint))
  }
  send(l:Link,name:string,value:any) {
    const m=wire.method('Peer',name), body=m.args.encode(value)
    if (body.length+1>MAX_FRAME || l.socket.writableLength>4*MAX_FRAME) { l.socket.destroy(); throw Error('Frame limit') }
    const header=Buffer.alloc(5); header.writeUInt32BE(body.length+1); header[4]=m.id
    l.socket.write(Buffer.concat([header,body]))
  }
  attach(socket:tls.TLSSocket,endpoint?:string) {
    const binding=socket.exportKeyingMaterial(32,'EXPORTER-Glow-v1',Buffer.alloc(0))
    const l:Link={socket,peer:'',routes:[],vector:{},rank:binding.toString('hex')}
    socket.setTimeout(5000)
    socket.once('timeout',()=>socket.destroy())
    socket.on('error',()=>{})
    const claim=this.claimWire(this.claims.get(this.owner))
    this.send(l,'hello',{version:VERSION,claim,proof:this.signed('Proof',{version:VERSION,binding,claim}).signature})
    let buffer=Buffer.alloc(0)
    socket.on('data',(data:Buffer)=>{
      try {
        buffer=Buffer.concat([buffer,data])
        while (buffer.length>=4) {
          const len=buffer.readUInt32BE(); if (!len || len>MAX_FRAME) throw Error('Invalid frame')
          if (buffer.length<4+len) break
          const m=wire.method('Peer',buffer[4]), value=m.args.decode(buffer.subarray(5,4+len))
          buffer=buffer.subarray(4+len)
          if (m.name==='reject') { log('rejected',{reason:value.reason,detail:value.detail}); socket.destroy(); return }
          if (!l.peer) {
            if (m.name!=='hello') throw Error('unsupported_handshake')
            const c=verifyHello(value,binding,this.owner,this.config.allow)
            this.observe(value.claim,true)
            if (endpoint) this.endpointPeers.set(endpoint,c.owner)
            const other=this.links.get(c.owner)
            if (other && other.rank < l.rank) { socket.destroy(); return }
            other?.socket.destroy(); l.peer=c.owner; this.links.set(l.peer,l); socket.setTimeout(Math.max(5000,10*(this.config.interval??500)))
            log('admitted',{peer:l.peer}); this.beat(l)
          } else this.handle(l,m.name,value)
        }
      } catch(e) {
        this.rejects++; const detail=String((e as Error).message)
        log('reject',{detail})
        try { this.send(l,'reject',{reason:detail.split(' ')[0],detail}); socket.end() } catch { socket.destroy() }
        socket.removeAllListeners('data')
      }
    })
    socket.once('close',()=>{if(this.links.get(l.peer)===l) this.links.delete(l.peer)})
  }
  routes() {
    const result=new Map<string,{link:Link,route:any}>()
    for(const link of this.links.values()) for(const route of link.routes) {
      if (route.path.includes(this.owner)) continue
      const prev=result.get(route.owner)
      if (!prev || route.path.length<prev.route.path.length) result.set(route.owner,{link,route})
    }
    return result
  }
  beat(link:Link) {
    const routes=[{owner:this.owner,revision:this.store.state().rev,path:[this.owner]}]
    for(const {route} of this.routes().values()) if(!route.path.includes(link.peer) && route.path.length<16)
      routes.push({...route,path:[this.owner,...route.path]})
    const vector = Object.entries(this.store.vector()).map(([owner,revision])=>({owner,revision}))
    this.send(link,'heartbeat',{vector,claims:[...this.claims.values()].map(c=>this.claimWire(c)),routes})
  }
  packet(data:Uint8Array, incoming?:Link) {
    const packet=inspectPacket(data)
    if (!packet) return
    const claims=[...this.claims.values()]
    const origin=claims.find(c=>c.prefix===packet.sourcePrefix)
    const dest=claims.find(c=>c.prefix===packet.destinationPrefix)
    if (!origin || !dest) return
    if (incoming) {
      if (origin.owner===this.owner) return
      // Only accept sources reachable through this neighbor's advertised path.
      if (!incoming.routes.some(r=>r.owner===origin.owner && !r.path.includes(this.owner))) return
    } else if (origin.owner!==this.owner || !this.tun?.addresses.has(packet.source)) return
    if (dest.owner===this.owner) {
      if (incoming && this.tun?.addresses.has(packet.destination)) this.tun.deliver(data)
      return
    }
    const next=this.routes().get(dest.owner)?.link
    if (!next || next===incoming || data[7]<=1) return
    data[7]--
    try { this.send(next,'packet',{ipv6:data}) } catch { next.socket.destroy() }
  }
  tick() {
    try { this.syncTun?.() } catch(e) { log('tun_reconcile_failed',{reason:String(e)}) }
    for (const ep of this.endpoints) this.connect(ep)
    for (const [id,v] of this.transit) if (v.until<Date.now()) this.transit.delete(id)
    for (const link of this.links.values()) { try {this.beat(link)} catch {link.socket.destroy()} }
    const vector=this.store.vector()
    for (const [owner,{route}] of this.routes()) if (route.revision>(vector[owner]??0) && !this.busy.has(owner)) {
      this.busy.add(owner)
      this.syncEngine.sync(owner).catch(e=>log('sync_retry',{owner,reason:e.message})).finally(()=>this.busy.delete(owner))
    }
  }
  handle(l:Link,name:string,v:any) {
    if(name==='packet') { this.packet(v.ipv6,l); return }
    if(name==='heartbeat') {
      for (const c of v.claims) {
        try { this.observe(c) } catch(e) { if (!String(e).includes('address_conflict')) throw e }
      }
      l.vector=Object.fromEntries(v.vector.filter((v:any)=>Number.isSafeInteger(v.revision)).map((v:any)=>[v.owner,v.revision]))
      l.routes=v.routes.filter((r:any)=>Number.isSafeInteger(r.revision) && r.path.length<=16 && r.path[0]===l.peer && r.path.at(-1)===r.owner && new Set(r.path).size===r.path.length)
    } else if(name==='request') {
      const p=v.packet
      try {
        if(p.destination===this.owner) {
          void this.serveRegistry(p).then(result=>{
            this.send(l,'response',{id:p.id,result})
          }).catch(e=>{ if(!l.socket.destroyed) { try { this.send(l,'error',{id:p.id,reason:e.message}) } catch { l.socket.destroy() } } })
        } else {
          const key=Buffer.from(p.id).toString('hex')
          const next=this.routes().get(p.destination)?.link
          if(!next || next===l || !Number.isSafeInteger(p.ttl) || p.ttl<=1 || this.transit.has(key) || this.pending.has(key) || this.transit.size>=4096) throw Error('unreachable')
          this.transit.set(key,{link:l,via:next,until:Date.now()+5000})
          this.send(next,'request',{packet:{...p,ttl:p.ttl-1}})
        }
      } catch(e) { this.send(l,'error',{id:p.id,reason:(e as Error).message}) }
    } else if(name==='response' || name==='error') {
      const key=Buffer.from(v.id).toString('hex')
      const req=this.pending.get(key)
      if(req && req.link===l) {
        if(name==='error') req.reject(Error(v.reason))
        else req.resolve(v.result)
      } else {
        const hop=this.transit.get(key)
        if(hop?.via===l) { this.transit.delete(key); this.send(hop.link,name,v) }
      }
    } else throw Error('Unexpected message')
  }
  registryProof(owner:string,id:Uint8Array,method:number,name:string,value:any) {
    const types: Record<string,string> = {changes:'Page', snapshot:'Chunk'}
    const payloadType = types[name]
    if (!payloadType) throw Error('Unknown registry result')
    return wire.encode('RegistryProof',{owner,id,method,result:wire.encode(payloadType,value)})
  }
  async serveRegistry(packet:any) {
    const method=wire.method('Registry',packet.method)
    const value=await this.syncEngine.serve(method.name,method.args.decode(packet.args))
    const proof=this.registryProof(this.owner,packet.id,method.id,method.name,value)
    const signature=sign(null,domain('RegistryProof',proof),this.secret)
    return method.result!.encode({value,signature})
  }
  async callRegistry(owner:string,name:string,args:any) {
    const method=wire.method('Registry',name)
    const id=randomBytes(24)
    const bytes=await this.call(owner,id,method.id,method.args.encode(args))
    const {value,signature}=method.result!.decode(bytes)
    const proof=this.registryProof(owner,id,method.id,name,value)
    check(owner,'RegistryProof',proof,signature)
    return value
  }
  async call(owner:string,id:Uint8Array,method:number,args:Uint8Array):Promise<Uint8Array> {
    const link=this.routes().get(owner)?.link
    if(!link) throw Error('unreachable')
    const key=Buffer.from(id).toString('hex')
    let timer:NodeJS.Timeout | undefined
    try {
      return await new Promise((resolve,reject)=>{
        this.pending.set(key,{resolve,reject,link})
        timer=setTimeout(()=>reject(Error('request timeout')),3000)
        this.send(link,'request',{packet:{id,destination:owner,ttl:16,method,args}})
      })
    } finally { clearTimeout(timer); this.pending.delete(key) }
  }
}
