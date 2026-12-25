import {screenView} from '/screen.js'
import {methodExplorer} from '/methods.js'
import {explorerSchema} from '/node/src/explorer.js'
import {createNode} from '/node/src/core.js'
import {browserLink,discovery} from '/node/src/browser.js'
import {browserIdentity} from '/identity.js'

const el = id => document.getElementById(id)
let stopScreen, explorer, node, selected, links, pending

function network() {
    const active = links.filter(c => c.state === 'active').length
    const enabled = links.some(c => c.enabled)
    document.body.dataset.state = active ? 'active' : 'offline'
    el('status').textContent = active+' / '+links.length+' online'
    el('toggle').textContent = enabled ? 'Disconnect' : 'Connect'
    for (const c of links) {
        c.button.textContent = c.enabled ? 'Disconnect' : 'Connect'
        c.summary.className = c.state
        c.summary.textContent = c.state+(c.discovered ? ' · discovered' : '')+(c.error ? ' · '+c.error : '')
    }
    directory()
}

function showPeer(c) {
    const row = document.createElement('div')
    const prefix = document.createElement('code')
    prefix.textContent = c.peer.prefix
    c.button = document.createElement('button')
    c.button.onclick = () => c.enable(!c.enabled)
    c.summary = document.createElement('small')
    row.title = c.peer.origin
    row.append(c.button,prefix,c.summary)
    el('peers').append(row)
    const label = document.createElement('p')
    label.textContent = c.peer.origin
    const id = document.createElement('code')
    id.textContent = c.peer.id
    el('identities').append(label,id)
}

function controls() {
    for (const id of ['refresh','entry','append']) el(id).disabled = !selected || !!pending
}

function renderRegistry() {
    const rows = node.registry.status().filter(row => row.owner !== node.identity.id)
    el('registry').replaceChildren(...rows.map(row => {
        const div = document.createElement('div')
        const title = document.createElement('code')
        title.textContent = row.prefix ?? row.owner.slice(0,12)+'…'
        const summary = document.createElement('small')
        summary.textContent = 'Rev '+row.version+' · '+row.state+(row.lag ? ' · '+row.lag+' behind' : '')
        const error = node.schemaStatus(row.prefix)?.error
        if (error) summary.textContent += ' · Schema rejected · '+error
        div.append(title,summary)
        return div
    }))
}

function directory() {
    renderRegistry()
    const active = links.filter(c => c.state === 'active').map(c => c.peer.id)
    el('learned').replaceChildren(...links.flatMap(({peer}) => {
        const status = node.schemaStatus(peer.prefix)
        if (!status?.modules.length) return []
        const line = document.createElement('p')
        line.textContent = peer.prefix+' · '+status.modules.join(', ')
        return [line]
    }))
    const list = node.resources().filter(r => active.includes(r.owner))
        .sort((a,b) => active.indexOf(a.owner)-active.indexOf(b.owner) || a.host-b.host)
    const current = list.find(r => r.owner === selected?.owner && r.address === selected.address && r.type === selected.type && r.typeId === selected.typeId)
    if (current) el('name').textContent = current.name
    else select(list.find(r => r.type === 'Log[String]') ?? list[0])
    el('resources').replaceChildren()
    for (const r of list) {
        const button = document.createElement('button')
        const type = document.createElement('code')
        type.textContent = r.address+' · '+r.type
        button.append(r.name,type)
        button.setAttribute('aria-pressed',String(selected?.address === r.address))
        button.onclick = () => {
            if (selected?.address === r.address) return
            select(r)
            directory()
        }
        el('resources').append(button)
    }
    if (!list.length) el('resources').textContent = active.length ? 'No resources' : 'No nodes online'
}

function select(resource) {
    stopScreen?.()
    stopScreen = undefined
    pending?.abort()
    pending = undefined
    selected = resource
    el('name').textContent = resource?.name ?? 'Journal'
    el('type').textContent = resource?.type ?? 'Log[String]'
    el('address').textContent = resource?.address ?? ''
    el('entry').value = ''
    el('notice').textContent = el('operation').textContent = ''
    el('rows').replaceChildren()
    el('count').textContent = '0'
    el('empty').hidden = false
    el('empty').textContent = resource ? 'Loading…' : 'No journal available.'
    controls()
    const screen = resource?.type === 'Screen' && resource.typeId === 'e016c65bd672fa0bb6e361754cf252a18f'
    explorer(screen ? undefined : resource)
    el('screen').hidden = !screen
    if (screen) {
        el('refresh').hidden = el('journal').hidden = true
        el('resume').onclick = () => select(resource)
        const owner = links.find(c=>c.peer.id === resource.owner).peer
        const remote = owner.origin !== location.origin || location.protocol === 'https:'
        el('screenOwner').hidden = !remote
        el('screenOwner').textContent = remote ? 'Host · '+owner.origin+' · '+owner.id.slice(0,12)+'…' : ''
        el('screenOwner').title = owner.id
        stopScreen = screenView(node,resource)
    }
    if (resource?.type === 'Log[String]') run()
}

async function run(message) {
    if (pending || !selected) return
    const resource = selected
    pending = new AbortController()
    const {signal} = pending
    const call = (method,args) => node.call(resource,method,args,{signal})
    controls()
    el('notice').textContent = ''
    try {
        if (message !== undefined) {
            el('operation').textContent = 'Append()'
            await call('Append',{value:message})
            if (selected !== resource) return
            el('entry').value = ''
        }
        el('operation').textContent = 'Follow()'
        const offset = await call('First')
        if (selected !== resource) return
        const reader = await call('Follow',{offset})
        if (signal.aborted) return reader.cancel()
        signal.addEventListener('abort',() => reader.cancel(),{once:true})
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
        if (selected !== resource) return
        el('empty').textContent = 'Could not load journal.'
        el('operation').textContent = ''
        el('notice').textContent = error.message
    } finally {
        if (!signal.aborted) {
            pending = undefined
            controls()
        }
    }
}

el('refresh').onclick = () => run()
document.querySelector('form').onsubmit = event => {
    event.preventDefault()
    if (el('entry').value.trim()) run(el('entry').value)
}
el('toggle').disabled = true
try {
    const storage = await (await fetch('/firefly/storage.firefly')).text()
    const saved = sessionStorage.getItem('glow.schemas')
    el('resetSchemas').hidden = !saved
    el('resetSchemas').onclick = () => {
        sessionStorage.removeItem('glow.schemas')
        location.reload()
    }
    el('files').onchange = async event => {
        try {
            const files = [...event.target.files]
            if (!files.length) return
            if (files.reduce((sum,f) => sum+f.size,0) > 1048576) throw Error('Schema limit is 1 MiB')
            const sources = await Promise.all(files.map(f => f.text()))
            explorerSchema(storage,sources)
            sessionStorage.setItem('glow.schemas',JSON.stringify(sources))
            location.reload()
        } catch (error) {
            el('schemaError').textContent = error.message
        }
    }
    const schema = explorerSchema(storage,JSON.parse(saved ?? '[]'))
    el('modules').textContent = 'Local · '+schema.files.slice(1).map(f => f.module).join(', ')
    const keys = await browserIdentity()
    el('browserId').textContent = keys.id
    if (location.hash === '#identity') {
        el('browserId').closest('details').open = true
        el('status').textContent = 'Identity only'
        el('name').textContent = 'Browser NodeId'
        el('address').textContent = location.origin
        el('type').textContent = 'Public key'
        el('resources').textContent = 'Disconnected'
        el('journal').hidden = el('toggle').hidden = el('refresh').hidden = true
        const id = document.createElement('code')
        id.textContent = keys.id
        const message = document.createElement('p')
        message.textContent = 'Verify this public key on the Blender host before authorizing this browser. Reload without #identity to connect.'
        el('journal').before(message,id)
    } else await connectBrowser(keys,schema)
} catch (error) {
    el('status').textContent = 'Unavailable'
    el('notice').textContent = error.message
}

async function connectBrowser(keys,schema) {
    if (/^#screen=[a-f0-9]{64}\.[a-f0-9]{64}$/.test(location.hash)) {
        sessionStorage.setItem('glow.screen',location.hash.slice(8))
        history.replaceState(null,'',location.pathname)
    }
    const [screenId,screenToken] = (sessionStorage.getItem('glow.screen') ?? '').split('.')
    const headers = {'Glow-Node':keys.id}
    if (screenToken) headers['Glow-Screen'] = screenToken
    const response = await fetch('/browser-peers',{headers,redirect:'error'})
    if (!response.ok) throw Error('Browser discovery unavailable ('+response.status+')')
    const {prefix,peers,discoveryOrigins = []} = await response.json()
    const pin = screenId || localStorage.getItem('glow-peer')
    if (peers[0].origin !== location.origin || (pin && pin !== peers[0].id)) throw Error('Server identity changed')
    const namespace = 'glow.registry.'+keys.id+'.'
    const store = {
        load:() => Object.keys(localStorage).filter(k => k.startsWith(namespace))
            .map(k => JSON.parse(localStorage.getItem(k))),
        save:part => localStorage.setItem(namespace+part.id,JSON.stringify(part))
    }
    node = createNode({schema,identity:keys,prefix,store:screenId ? undefined : store,changed:directory})
    explorer = methodExplorer(node,run)
    el('local').textContent = prefix
    function changed(c) {
        const {peer} = c
        if (!screenId && c.state === 'active' && peer.origin === location.origin) localStorage.setItem('glow-peer',peer.id)
        network()
    }
    const discover = discovery(node,peers,discoveryOrigins,peer => {
        const link = browserLink(node,peer,changed)
        link.discovered = true
        links.push(link)
        showPeer(link)
        link.enable(true)
    })
    links = peers.map((peer,i) => browserLink(node,peer,changed,i === 0 ? {discover,screenToken} : {}))
    links.forEach(showPeer)
    setInterval(renderRegistry,1500)
    el('toggle').disabled = false
    el('toggle').onclick = () => {
        const on = !links.some(c => c.enabled)
        links.forEach(c => c.enable(on))
    }
    links.forEach(c => c.enable(true))
}
