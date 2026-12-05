import type {compile} from './codec.ts'

type MaybePromise<T> = T | Promise<T>
export interface SyncStorage {
  state(): MaybePromise<{rev:number}>
  snapshot(): MaybePromise<{owner:string,revision:number,resources:any[]}>
  vector(): MaybePromise<Record<string,number>>
  events(after:number,limit:number): MaybePromise<any[]>
  apply(owner:string,events:any[]): MaybePromise<void>
  install(owner:string,revision:number,rows:any[]): MaybePromise<void>
}
const CHUNK = 64 * 1024
const digest = async (bytes:Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
export class SyncEngine {
  checkpoints = new Map<string,any>()
  installed = new Map<string,number>()
  store: SyncStorage
  wire: ReturnType<typeof compile>
  owner: string
  call: (owner:string,method:string,args:any)=>Promise<any>
  report: (event:string,fields:object)=>void
  constructor(store:SyncStorage,wire:ReturnType<typeof compile>,owner:string,
    call:(owner:string,method:string,args:any)=>Promise<any>,report=(event:string,fields:object)=>{}) {
    this.store = store
    this.wire = wire
    this.owner = owner
    this.call = call
    this.report = report
  }
  async serve(name:string,args:any) {
    const revision=(await this.store.state()).rev
    if(name==='changes') {
      const events=await this.store.events(args.after,8)
      const reached=events.at(-1)?.revision ?? args.after
      return {snapshot:args.after<revision && events[0]?.revision!==args.after+1,events,reached,more:reached<revision}
    }
    for (const [id, item] of this.checkpoints) if (item.expires <= Date.now()) this.checkpoints.delete(id)
    let c = this.checkpoints.get(args.checkpoint)
    if (!args.checkpoint) {
      if (args.offset !== 0) throw Error('Invalid offset')
      c = [...this.checkpoints.values()].find(item => item.revision === revision)
      if (!c) {
        if (this.checkpoints.size >= 8) this.checkpoints.delete(this.checkpoints.keys().next().value!)
        const snapshot = await this.store.snapshot()
        const data = this.wire.encode('Snapshot', snapshot)
        c = {checkpoint:crypto.randomUUID(),revision:snapshot.revision,data,digest:await digest(data),expires:Date.now()+30000}
        this.checkpoints.set(c.checkpoint,c)
      }
    }
    if (!c || !Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset >= c.data.length) throw Error('Checkpoint expired or invalid offset')
    return {...c,offset:args.offset,total:c.data.length,data:c.data.subarray(args.offset,args.offset+CHUNK)}
  }
  async sync(owner:string) {
    const after=(await this.store.vector())[owner]??0
    if(after) {
      const page=await this.call(owner,'changes',{after})
      if(!page.snapshot) {
        if(page.reached!==(page.events.at(-1)?.revision??after)) throw Error('Invalid page')
        await this.store.apply(owner,page.events); this.report('changes_applied',{owner,reached:page.reached}); return
      }
    }
    let offset=0, first:any, parts:Uint8Array[]=[]
    do {
      const c=await this.call(owner,'snapshot',{checkpoint:first?.checkpoint??'',offset})
      first??=c
      if(c.offset!==offset || c.checkpoint!==first.checkpoint || c.revision!==first.revision || c.total!==first.total ||
        !Number.isSafeInteger(c.total) || c.total>32*1024*1024 || !c.data.length || offset+c.data.length>c.total) throw Error('Invalid snapshot chunk')
      parts.push(c.data); offset+=c.data.length
    } while(offset<first.total)
    const data = new Uint8Array(offset)
    let position = 0
    for (const part of parts) { data.set(part,position); position += part.length }
    const actual = await digest(data)
    if(actual.length !== first.digest.length || actual.some((v,i)=>v !== first.digest[i])) throw Error('Checkpoint digest mismatch')
    const snap=this.wire.decode('Snapshot',data)
    if(snap.owner!==owner || snap.revision!==first.revision) throw Error('Checkpoint mismatch')
    await this.store.install(owner,snap.revision,snap.resources); this.installed.set(owner,snap.revision)
    this.report('snapshot_installed',{owner,revision:snap.revision})
  }
}
