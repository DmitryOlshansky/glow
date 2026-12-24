import { DatabaseSync } from 'node:sqlite'
import { generateKeyPairSync } from 'node:crypto'
import {address, metadata, prefix, type RegistryStore} from './registry.ts'
export class Store implements RegistryStore {
  db: DatabaseSync
  retention: number
  constructor(path: string, net: string, retention = 256) {
    this.retention = retention
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    const version = this.db.prepare('PRAGMA user_version').get()!.user_version
    if (version !== 0 && version !== 1) throw Error('Unsupported database version')
    this.tx(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS node(singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, secret TEXT, prefix TEXT, generation INTEGER, next INTEGER, rev INTEGER);
      CREATE TABLE IF NOT EXISTS resources(owner TEXT,id INTEGER,row TEXT,PRIMARY KEY(owner,id));
      CREATE TABLE IF NOT EXISTS events(rev INTEGER PRIMARY KEY,event TEXT);
      CREATE TABLE IF NOT EXISTS external(id INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS vector(owner TEXT PRIMARY KEY,rev INTEGER);
      CREATE TABLE IF NOT EXISTS claims(owner TEXT PRIMARY KEY,claim TEXT);
      PRAGMA user_version=1;`)
      if (!this.state()) {
        const {publicKey,privateKey} = generateKeyPairSync('ed25519')
        const owner = publicKey.export({format:'der',type:'spki'}).toString('base64url')
        this.db.prepare('INSERT INTO node VALUES(1,?,?,?,1,1,0)').run(owner,privateKey.export({format:'pem',type:'pkcs8'}),prefix(net))
      }
    })
  }
  tx<T>(fn:()=>T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const r = fn(); this.db.exec('COMMIT'); return r } catch(e) { this.db.exec('ROLLBACK'); throw e }
  }
  state(): any { return this.db.prepare('SELECT * FROM node').get() }
  records(owner?: string): any[] {
    const rows = owner ? this.db.prepare('SELECT row FROM resources WHERE owner=? ORDER BY id').all(owner) : this.db.prepare('SELECT row FROM resources ORDER BY owner,id').all()
    return rows.map(r=>JSON.parse(String(r.row)))
  }
  snapshot() {
    return this.tx(()=>{
      const {owner,rev}=this.state()
      return {owner,revision:rev,resources:this.records(owner)}
    })
  }
  externalAddresses(): string[] {
    return this.db.prepare('SELECT row FROM resources JOIN external USING(id) WHERE owner=?').all(this.state().owner)
      .map(r=>JSON.parse(String(r.row)).address)
  }
  eventCount() { return Number(this.db.prepare('SELECT count(*) AS n FROM events').get()!.n) }
  events(after: number, limit: number) { return this.db.prepare('SELECT event FROM events WHERE rev>? ORDER BY rev LIMIT ?').all(after,limit).map(r=>JSON.parse(String(r.event))) }
  vector() { return Object.fromEntries(this.db.prepare('SELECT * FROM vector').all().map(r=>[r.owner,Number(r.rev)])) }
  save(row: any) { this.db.prepare('INSERT OR REPLACE INTO resources VALUES(?,?,?)').run(row.owner,row.id,JSON.stringify(row)) }
  advance(owner: string, rev: number) { this.db.prepare('INSERT OR REPLACE INTO vector VALUES(?,?)').run(owner,rev) }
  applyEvent(owner: string, event: any) {
    if (event.kind === 'readdress') {
      const net = prefix(event.prefix)
      for (const row of this.records(owner)) if (!row.deleted) this.save({...row,address:address(net,row.id),revision:event.revision})
    } else {
      const [row] = event.resource
      if (event.kind !== 'put' || event.resource.length !== 1 || row.owner !== owner || row.revision !== event.revision || !Number.isSafeInteger(row.id) || row.id < 1) throw Error('Invalid event')
      this.save(row)
    }
  }
  mutate(action: string,id: number,data: any) {
    return this.tx(()=>{
      const s = this.state(), revision = s.rev+1
      if (!Number.isSafeInteger(revision)) throw Error('Revision exhausted')
      let event, result
      if (action === 'readdress') {
        const net = prefix(data.prefix)
        if (net === s.prefix) return {prefix:net,revision:s.rev}
        this.db.prepare('UPDATE node SET prefix=?,generation=generation+1').run(net)
        event = {kind:'readdress',prefix:net,resource:[],revision}; result = {prefix:net,revision}
      } else {
        let previous: any = {}
        if (action === 'create' || action === 'registerExternal') {
          id = s.next
          this.db.exec('UPDATE node SET next=next+1')
          if (action === 'registerExternal') this.db.prepare('INSERT INTO external VALUES(?)').run(id)
        }
        else {
          const saved = this.db.prepare('SELECT row FROM resources WHERE owner=? AND id=?').get(s.owner,id)
          if (!saved || (previous=JSON.parse(String(saved.row))).deleted) throw Error('Unknown resource')
        }
        result = {...metadata({...previous,...data}),id,owner:s.owner,address:address(s.prefix,id),deleted:action==='delete',revision}
        event = {kind:'put',prefix:'',resource:[result],revision}
      }
      if (action==='delete') this.db.prepare('DELETE FROM external WHERE id=?').run(id)
      this.applyEvent(s.owner,event); this.advance(s.owner,revision)
      this.db.prepare('UPDATE node SET rev=?').run(revision)
      this.db.prepare('INSERT INTO events VALUES(?,?)').run(revision,JSON.stringify(event))
      this.db.prepare('DELETE FROM events WHERE rev<=?').run(revision-this.retention)
      return result
    })
  }
  apply(owner: string, events: any[]) {
    if (owner === this.state().owner) throw Error('Cannot replace authority')
    this.tx(()=>{
      let rev = this.vector()[owner] ?? 0
      for (const e of events) {
        if (e.revision <= rev) continue
        if (e.revision !== rev+1) throw Error('Revision gap')
        this.applyEvent(owner,e); rev++
      }
      this.advance(owner,rev)
    })
  }
  install(owner: string,revision: number,rows: any[]) {
    if (owner === this.state().owner || !Number.isSafeInteger(revision)) throw Error('Invalid checkpoint')
    this.tx(()=>{
      if (revision <= (this.vector()[owner] ?? 0)) return
      this.db.prepare('DELETE FROM resources WHERE owner=?').run(owner)
      const ids = new Set()
      for (const r of rows) {
        if (r.owner !== owner || !Number.isSafeInteger(r.id) || r.id < 1 || ids.has(r.id) || r.revision > revision) throw Error('Invalid snapshot row')
        ids.add(r.id); this.save(r)
      }
      this.advance(owner,revision)
    })
  }
  claims() { return this.db.prepare('SELECT claim FROM claims ORDER BY owner').all().map(r=>JSON.parse(String(r.claim))) }
  observe(owner: string,claim: any) { this.db.prepare('INSERT OR REPLACE INTO claims VALUES(?,?)').run(owner,JSON.stringify(claim)) }
}
