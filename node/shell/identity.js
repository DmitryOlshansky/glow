import {identity} from '/node/src/link.js'

export async function browserIdentity() {
    const db = await new Promise((resolve,reject) => {
        const open = indexedDB.open('glow',1)
        open.onupgradeneeded = () => open.result.createObjectStore('identity')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => resolve(open.result)
    })
    const fresh = await identity()
    const keys = await new Promise((resolve,reject) => {
        const tx = db.transaction('identity','readwrite')
        const store = tx.objectStore('identity')
        const get = store.get('keys')
        get.onsuccess = () => { if (!get.result) store.put(fresh.keys,'keys') }
        tx.oncomplete = () => resolve(get.result ?? fresh.keys)
        tx.onabort = () => reject(tx.error)
    })
    db.close()
    return identity(keys)
}
