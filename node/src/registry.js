import {address} from './address.js'

export const maxOrigins = 64
export const maxRecords = 1024
export const ownerId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
export const revision = n => Number.isSafeInteger(n) && n >= 0
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b)

function record(prefix, data) {
    const {name,type,typeId,host} = data
    if (typeof name !== 'string' || name.length > 80 || typeof type !== 'string' || type.length > 256 ||
        typeof typeId !== 'string' || !/^(?:[0-9a-f]{2}){1,4096}$/.test(typeId) || !host)
        throw Error('Invalid resource')
    return Object.freeze({host,name,type,typeId,address:address(prefix,host)})
}

// One immutable partition per origin. A replacement includes both its records
// and cursor, so a failed storage write cannot publish a higher version.
export function registry({id,prefix,store,retention = 256,changed}) {
    if (!revision(retention) || retention > 4096) throw Error('Invalid retention')
    const parts = new Map(), listeners = new Set(), adverts = new Map()
    const active = new Map()
    const local = () => parts.get(id)
    const version = owner => parts.get(owner)?.version ?? -1
    const vector = () => Object.fromEntries([...parts].map(([key,p]) => [key,p.version]))
    const rows = owner => structuredClone(parts.get(owner)?.entries ?? [])
    function commit(p, notify = true) {
        if (p.entries.length > maxRecords) throw Error('Registry full')
        const previous = parts.get(p.id)
        store?.save(p,previous)
        parts.set(p.id,p)
        if (notify) {
            for (const listener of listeners) listener()
            changed()
        }
    }
    function checkClaim(peer) {
        if (!ownerId(peer.id) || peer.id === id) throw Error('Invalid origin')
        address(peer.prefix,0)
        const old = parts.get(peer.id)
        if (old && (peer.generation ?? 1) < old.generation) throw Error('Stale claim')
        if (!parts.has(peer.id) && parts.size >= maxOrigins) throw Error('Registry origin limit')
        for (const p of parts.values()) {
            if (p.id !== peer.id && p.prefix === peer.prefix) throw Error('Namespace conflict')
            if (p.id === peer.id && p.prefix !== peer.prefix &&
                (!revision(peer.generation) || peer.generation <= p.generation)) throw Error('Namespace conflict')
        }
    }
    function claim(peer) {
        checkClaim(peer)
        const old = parts.get(peer.id)
        const generation = peer.generation ?? 1
        if (!revision(generation) || !generation || generation < (old?.generation ?? 1)) throw Error('Stale claim')
        if (!old || old.generation < generation) {
            commit({id:peer.id,prefix:peer.prefix,generation,version:old?.version ?? 0,
                entries:old?.entries ?? [],events:[],moved:!!old},false)
        }
    }
    for (const part of store?.load() ?? []) {
        if (!ownerId(part.id) || !revision(part.version) || !revision(part.generation) ||
            !Array.isArray(part.entries) || !Array.isArray(part.events)) throw Error('Invalid stored registry')
        parts.set(part.id,part)
    }
    if (!local()) {
        if (parts.size) throw Error('Missing local authority')
        commit({id,prefix,generation:1,version:0,next:1,entries:[],events:[]},false)
    }
    if (local().prefix !== prefix) throw Error('Registry prefix mismatch')
    function mutate(action,host,data) {
        if (!['create','update','delete'].includes(action)) throw Error('Invalid mutation')
        const p = local(), through = p.version + 1
        if (!revision(through)) throw Error('Revision exhausted')
        const old = p.entries.find(r => r.host === host)
        const create = action === 'create'
        if (create ? host < p.next : !old) throw Error(create ? 'Host already allocated' : 'Unknown resource')
        const row = action === 'delete' ? null : record(prefix,{...old,...data,host})
        const event = {revision:through,host,row}
        const entries = p.entries.filter(r => r.host !== host)
        if (row) entries.push(row)
        entries.sort((a,b) => a.host-b.host)
        const next = create ? host+1 : p.next
        if (!revision(next)) throw Error('Address exhausted')
        commit({...p,next,version:through,entries,events:retention ? [...p.events,event].slice(-retention) : []})
        return row
    }
    function cut(after,force) {
        const {version:through,entries,events} = local()
        if (!revision(after) || after > through) throw Error('HistoryMismatch')
        const changes = events.filter(e => e.revision > after)
        const snapshot = force || (after < through && (!after || changes.length !== through-after))
        return {through,mode:snapshot ? 'snapshot' : 'delta',items:structuredClone(snapshot ? entries : changes)}
    }
    function install(peer,through,items,after = version(peer.id)) {
        const p = parts.get(peer.id)
        if (!p || p.id === id || p.prefix !== peer.prefix || !revision(through) || through < p.version ||
            after !== p.version || items.length > maxRecords) throw Error('Invalid registry revision')
        let last = 0
        const entries = items.map(data => {
            const row = record(peer.prefix,data)
            if (row.host <= last || (data.address && row.address !== data.address)) throw Error('Invalid resource order or address')
            last = row.host
            return row
        })
        if (through === p.version && !p.moved) {
            if (!equal(p.entries,entries)) throw Error('Contradictory registry')
            return
        }
        commit({...p,entries,version:through,events:[],moved:false})
    }
    function apply(peer,after,batch) {
        const p = parts.get(peer.id)
        if (!p || peer.id === id || p.prefix !== peer.prefix || p.moved || after > p.version || !batch.length)
            throw Error('Stale delta')
        const entries = new Map(p.entries.map(r => [r.host,r]))
        let cursor = after
        const seen = [...p.events]
        for (const e of batch) {
            if (!revision(e.revision) || e.revision !== ++cursor) throw Error('Revision gap')
            if (cursor <= p.version) {
                const prior = seen.find(event => event.revision === cursor)
                if (prior && !equal(prior,e)) throw Error('Contradictory replay')
                continue
            }
            if (e.row === null) {
                if (!entries.delete(e.host)) throw Error('Unknown deletion')
            } else {
                const row = record(peer.prefix,e.row)
                if (row.host !== e.host || row.address !== e.row.address) throw Error('Invalid change')
                entries.set(row.host,row)
            }
            seen.push({revision:cursor,host:e.host,row:entries.get(e.host) ?? null})
        }
        if (cursor <= p.version) return
        commit({...p,events:seen.slice(-32),version:cursor,entries:[...entries.values()].sort((a,b) => a.host-b.host)})
    }
    function status() {
        const targets = new Map()
        for (const v of adverts.values()) for (const [owner,n] of Object.entries(v))
            targets.set(owner,Math.max(targets.get(owner) ?? 0,n))
        return [...new Set([...parts.keys(),...targets.keys()])].map(owner => {
            const p = parts.get(owner)
            const lag = Math.max(0,(targets.get(owner) ?? 0)-(p?.version ?? 0))
            return {owner,prefix:p?.prefix,generation:p?.generation,version:p?.version ?? 0,lag,
                state:owner === id ? 'local' : active.has(owner) ? 'receiving' :
                    adverts.has(owner) ? 'connected' : lag ? 'waiting for origin' : 'offline',
                transfer:active.get(owner)?.stats,records:rows(owner)}
        })
    }
    return {version,vector,rows,claim,checkClaim,mutate,cut,install,apply,status,active,adverts,
        get floor() { return local().events[0]?.revision ?? local().version+1 },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
        get next() { return local().next },
        get generation() { return local().generation },
        moved:owner => parts.get(owner)?.moved,
        prefixOf:owner => parts.get(owner)?.prefix,
        occupied:net => [...parts.values()].some(p => p.prefix === net),
        events:() => structuredClone(local().events)}
}
