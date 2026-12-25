import {address} from './address.js'
import {DatabaseSync} from 'node:sqlite'
import {existsSync, readFileSync, writeFileSync, renameSync} from 'node:fs'

// Each bounded origin partition is a single SQLite row. Compare the previous
// image inside the write to prevent two processes from overwriting one another.
export function openStore(path,keyFile,id) {
    const key = JSON.parse(readFileSync(keyFile,'utf8'))
    if (key.registryHead !== undefined && !existsSync(path)) throw Error('Missing registry history')
    const db = new DatabaseSync(path)
    let poisoned = false
    function checkpoint(head) {
        if (key.registryHead === head) return
        const temp = keyFile+'.next'
        writeFileSync(temp,JSON.stringify({...key,registryHead:head}),{mode:0o600,flush:true})
        renameSync(temp,keyFile)
        key.registryHead = head
    }
    try {
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS kv (host INTEGER, key TEXT, value BLOB NOT NULL,
                PRIMARY KEY(host,key)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS partitions(owner TEXT PRIMARY KEY, image TEXT NOT NULL)`)
        const entries = db.prepare('SELECT key,value FROM kv WHERE host=?')
        const put = db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?,?)')
        const erase = db.prepare('DELETE FROM kv WHERE host=? AND key=?')
        const drop = db.prepare('DELETE FROM kv WHERE host=?')
        const read = db.prepare('SELECT image FROM partitions WHERE owner=?')
        const insert = db.prepare('INSERT INTO partitions VALUES (?,?)')
        const replace = db.prepare('UPDATE partitions SET image=? WHERE owner=? AND image=?')
        const current = read.get(id)
        if (!current && (key.registryHead !== undefined || db.prepare('SELECT 1 FROM partitions').get()))
            throw Error('Wrong identity or missing registry history')
        if (current) {
            const head = JSON.parse(current.image).version
            if (head < key.registryHead) throw Error('Registry rollback detected')
            checkpoint(head)
        }
        return {
            entries:host => entries.all(host).map(row => [row.key,row.value]),
            put:(host,key,bytes) => put.run(host,key,bytes),
            erase:(host,key) => erase.run(host,key),
            load:() => db.prepare('SELECT image FROM partitions').all().map(row => JSON.parse(row.image)),
            save(part,previous) {
                if (poisoned) throw Error('Registry needs recovery')
                const image = JSON.stringify(part)
                db.exec('BEGIN IMMEDIATE')
                try {
                    const result = previous ? replace.run(image,part.id,JSON.stringify(previous)) : insert.run(part.id,image)
                    if (result.changes !== 1) throw Error('Concurrent registry modification')
                    if (part.id === id && previous && part.entries.length < previous.entries.length) {
                        const live = new Set(part.entries.map(r => r.host))
                        for (const r of previous.entries) if (!live.has(r.host)) drop.run(r.host)
                    }
                    db.exec('COMMIT')
                } catch (e) {
                    db.exec('ROLLBACK')
                    throw e
                }
                if (part.id === id) {
                    try { checkpoint(part.version) }
                    catch (e) { poisoned = true; throw e }
                }
            },
            close:() => db.close()
        }
    } catch (e) {
        db.close()
        throw e
    }
}

// Offline only. A prefix change invalidates every older delta path. The next
// sync replaces this origin's partition at the new claim generation.
export function readdress(store,id,prefix) {
    address(prefix,0)
    const parts = store.load()
    const old = parts.find(p => p.id === id)
    if (!old) throw Error('No authority to readdress')
    if (parts.some(p => p.prefix === prefix)) throw Error('Namespace conflict')
    const version = old.version + 1, generation = old.generation + 1
    if (!Number.isSafeInteger(version) || !Number.isSafeInteger(generation)) throw Error('Revision exhausted')
    const entries = old.entries.map(row => ({...row,address:address(prefix,row.host)}))
    store.save({...old,prefix,version,generation,entries,events:[]},old)
    return {id,prefix,generation,version}
}
