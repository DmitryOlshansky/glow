import {maxOrigins, maxRecords, ownerId, revision} from './registry.js'

const size = value => new TextEncoder().encode(JSON.stringify(value)).length
const limit = 48000
const batchLimit = 32

export function validateVector(value,owner) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value,owner) ||
        Object.keys(value).length > maxOrigins ||
        Object.entries(value).some(([k,n]) => !ownerId(k) || !revision(n))) throw Error('Invalid vector')
}

// One inbound and one outbound transfer per direct link. Each credit permits
// exactly one bounded record. Only committed changes or staged rows earn credit.
export function synchronize(node,peer,send) {
    const db = node.registry, owner = peer.id
    let reading, writing, target = 0, serial = 0, remoteSerial = 0, closed = false
    const emit = (...args) => send(3,args)
    async function compare(vector) {
        if (closed) return
        db.adverts.set(owner,vector)
        target = Math.max(target,vector[owner])
        if ((vector[node.identity.id] ?? 0) > node.revision)
            throw Error('HistoryMismatch')
        if (reading || db.active.has(owner) || (node.version(owner) >= target && !db.moved(owner))) return
        const after = node.version(owner)
        reading = {id:++serial,after,cursor:after,rows:[],index:0,count:0,stats:{after,bytes:0},last:performance.now()}
        db.active.set(owner,reading)
        await emit('open',serial,after,!!db.moved(owner))
    }
    async function advance() {
        const w = writing
        if (w.offset === w.items.length) {
            await emit('end',w.id,w.through,w.offset)
            if (!closed) await emit('finish',w.id)
            writing = undefined
            return
        }
        const items = []
        let bytes = 0
        while (items.length < batchLimit && w.offset < w.items.length) {
            const item = w.items[w.offset]
            const cost = size(item)+1
            if (cost > limit) throw Error('Oversized registry item')
            if (bytes+cost > limit) break
            bytes += cost
            items.push(item)
            w.offset++
        }
        await emit(w.mode,w.id,w.mode === 'snapshot' ? w.index++ : items[0].revision,items)
    }
    async function receive(message) {
        if (closed) return
        if (!Array.isArray(message) || !revision(message[1]) || !message[1]) throw Error('Invalid transfer')
        const [op,id,a,b] = message
        if (message.length !== (['credit','finish'].includes(op) ? 2 : 4)) throw Error('Invalid operation')
        if (op === 'open') {
            if (writing || id <= remoteSerial || typeof b !== 'boolean') throw Error('Invalid open')
            remoteSerial = id
            writing = {...db.cut(a,b),id,index:0,offset:0,last:performance.now()}
            return emit('begin',id,writing.through,writing.mode)
        }
        if (op === 'credit') {
            if (writing?.id !== id) throw Error('Unexpected credit')
            writing.last = performance.now()
            return advance()
        }
        const r = reading
        if (!r || r.id !== id || db.active.get(owner) !== r) throw Error('Stale transfer')
        r.last = performance.now()
        if (op === 'begin') {
            if (r.mode || !revision(a) || a <= r.after || !['snapshot','delta'].includes(b) ||
                (db.moved(owner) && b !== 'snapshot')) throw Error('Invalid cut')
            r.through = a
            r.mode = b
            Object.assign(r.stats,{through:a,mode:b})
        } else if (op === 'end') {
            if (!r.mode || r.ended || a !== r.through || b !== r.count ||
                (r.mode === 'delta' && r.cursor !== a)) throw Error('Incomplete transfer')
            r.ended = true
            return
        } else if (op === 'finish') {
            if (!r.ended) throw Error('Premature finish')
            if (r.mode === 'snapshot') db.install(peer,r.through,r.rows,r.after)
            db.active.delete(owner)
            reading = undefined
            return compare(db.adverts.get(owner))
        } else {
            if (op !== r.mode || r.ended || !Array.isArray(b) || !b.length || b.length > batchLimit)
                throw Error('Invalid batch')
            r.stats.bytes += size(b)
            if (r.mode === 'snapshot') {
                if (a !== r.index++ || r.rows.length + b.length > maxRecords || r.stats.bytes > 12*1024*1024)
                    throw Error('Invalid snapshot chunk')
                r.rows.push(...b)
            } else {
                if (a !== r.cursor+1 || r.cursor+b.length > r.through) throw Error('Revision gap')
                db.apply(peer,r.cursor,b)
                r.cursor += b.length
            }
            r.count += b.length
        }
        await emit('credit',id)
    }
    return {compare,receive,
        expired:() => [reading,writing].some(r => r && performance.now()-r.last > 30000),
        close() {
            closed = true
            if (reading && db.active.get(owner) === reading) db.active.delete(owner)
            db.adverts.delete(owner)
            reading = writing = undefined
        }}
}
