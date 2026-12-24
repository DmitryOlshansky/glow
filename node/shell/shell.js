import {compile} from '/firefly/src/idl/index.js'
import {createNode} from '/node/src/core.js'
import {attach, identity, protocol} from '/node/src/link.js'

const el = id => document.getElementById(id)
let node, link, selected, online = true, retry, failures = 0, generation = 0
let busy = false

async function browserIdentity() {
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

function status(state) {
    document.body.dataset.state = state
    el('status').textContent = state[0].toUpperCase()+state.slice(1)
    el('toggle').textContent = online ? 'Disconnect' : 'Connect'
    controls()
}
function controls() {
    const disabled = !selected || busy || document.body.dataset.state !== 'active'
    for (const id of ['refresh','entry','append']) el(id).disabled = disabled
}

function directory() {
    const list = node.resources().filter(r => r.type === 'Log[String]')
    el('resources').replaceChildren()
    for (const r of list) {
        const button = document.createElement('button')
        const type = document.createElement('code')
        type.textContent = r.type
        button.append(r.name,type)
        button.onclick = () => { if (!busy) select(r) }
        el('resources').append(button)
    }
    if (!list.length) {
        el('resources').textContent = online ? 'Discovering…' : 'Disconnected'
        selected = undefined
        controls()
    } else if (!list.some(r => r.address === selected?.address)) select(list[0])
}

function select(resource) {
    selected = resource
    el('name').textContent = resource.name
    el('type').textContent = resource.type
    el('address').textContent = resource.address
    if (document.body.dataset.state === 'active') run()
}

async function run(message) {
    if (busy || !selected) return
    const resource = selected
    busy = true
    controls()
    el('notice').textContent = ''
    try {
        if (message !== undefined) {
            el('operation').textContent = 'Append()'
            await node.call(resource,'Append',{value:message})
            el('entry').value = ''
        }
        el('operation').textContent = 'Follow()'
        const offset = await node.call(resource,'First')
        const reader = await node.call(resource,'Follow',{offset})
        const rows = []
        for await (const value of reader) {
            if (rows.length >= 1024) throw Error('Journal limit reached')
            const row = document.createElement('tr')
            row.insertCell().textContent = String(offset+BigInt(rows.length))
            row.insertCell().textContent = value
            rows.unshift(row)
        }
        if (selected !== resource) return
        el('rows').replaceChildren(...rows)
        el('empty').hidden = rows.length > 0
        el('empty').textContent = 'No entries yet.'
        el('count').textContent = rows.length
        el('operation').textContent = 'Follow('+offset+') · complete'
    } catch (error) {
        el('operation').textContent = ''
        el('notice').textContent = error.message
    } finally {
        busy = false
        controls()
        if (selected && selected !== resource) run()
    }
}

async function connect() {
    const attempt = ++generation
    status('connecting')
    try {
        const res = await fetch('/admit',{method:'POST',headers:{'Glow-Node':node.identity.id}})
        if (!res.ok) throw Error('Admission rejected ('+res.status+')')
        const {ticket,binding,prefix,expected} = await res.json()
        if (generation !== attempt) return
        if (prefix !== node.prefix) throw Error('Unexpected browser namespace')
        const pin = localStorage.getItem('glow-peer')
        if (pin && pin !== expected.id) throw Error('Server identity changed')
        el('remote').textContent = expected.prefix
        el('serverId').textContent = expected.id
        const url = new URL('/glow/'+ticket,location.href)
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const socket = new WebSocket(url,protocol)
        link = attach(node,socket,{initiator:true,binding,expected,status:state => {
            if (generation !== attempt) return
            status(state)
            if (state === 'active') {
                failures = 0
                localStorage.setItem('glow-peer',expected.id)
                el('notice').textContent = ''
                if (selected) run()
            }
        }})
        const reason = await link.ended
        throw Error(reason)
    } catch (error) {
        if (!online || generation !== attempt) return
        status('reconnecting')
        el('notice').textContent = error.message
        const wait = Math.min(30000,500 * 2 ** failures++) * (0.5 + Math.random()/2)
        retry = setTimeout(connect,wait)
    }
}

el('refresh').onclick = () => run()
document.querySelector('form').onsubmit = event => {
    event.preventDefault()
    if (el('entry').value.trim()) run(el('entry').value)
}
el('toggle').disabled = true
try {
    const schema = compile(await (await fetch('/firefly/storage.firefly')).text())
    const keys = await browserIdentity()
    node = createNode({schema,identity:keys,prefix:'fd00:2::/64',changed:directory})
    el('local').textContent = node.prefix
    el('browserId').textContent = keys.id
    el('toggle').disabled = false
    el('toggle').onclick = () => {
        online = !online
        if (online) return connect()
        generation++
        clearTimeout(retry)
        link?.close()
        status('disconnected')
    }
    connect()
} catch (error) {
    status('unavailable')
    el('notice').textContent = error.message
}
