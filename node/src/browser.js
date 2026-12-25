import {attach,protocol} from './link.js'
import {address} from './address.js'
import {ownerId} from './registry.js'

// A separate lifecycle per target. Disabling a peer cancels both admission
// and backoff, even if a response was already queued for the old attempt.
export function browserLink(node,peer,changed,{
    discover, screenToken, request = fetch, open = (url,protocol) => new WebSocket(url,protocol)
} = {}) {
    let controller, link, timer, failures = 0
    const connection = {peer,state:'disconnected',enabled:false,enable}
    function update(state,error) {
        Object.assign(connection,{state,error})
        changed(connection)
    }
    function enable(on) {
        if (connection.enabled === on) return
        connection.enabled = on
        if (on) return attempt()
        controller?.abort()
        clearTimeout(timer)
        link?.close()
        failures = 0
        update('disconnected')
    }
    async function attempt() {
        controller = new AbortController()
        const {signal} = controller
        update('connecting')
        try {
            const response = await request(peer.origin+'/admit',{
                method:'POST',credentials:'omit',redirect:'error',
                headers:{'Glow-Node':node.identity.id,'Glow-Prefix':node.prefix,
                    ...(screenToken ? {'Glow-Screen':screenToken} : {}),
                    ...(discover ? {'Glow-Discover':'1'} : {})},
                signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])
            })
            if (!response.ok) throw Error('Admission rejected ('+response.status+')')
            const {expected,prefix,ticket,binding} = await response.json()
            if (signal.aborted) return
            if (expected.id !== peer.id || expected.prefix !== peer.prefix || prefix !== node.prefix ||
                !ownerId(binding) || !/^[0-9a-f]{48}$/.test(ticket)) throw Error('Unexpected peer grant')
            const socket = open(peer.origin.replace(/^http/,'ws')+'/glow/'+ticket,protocol)
            link = attach(node,socket,{initiator:true,expected,binding,discover,status:state => {
                if (signal.aborted) return
                if (state === 'active') failures = 0
                update(state)
            }})
            throw Error(await link.ended)
        } catch (error) {
            if (signal.aborted) return
            timer = setTimeout(attempt,Math.min(30000,500 * 2 ** failures++)*(0.5+Math.random()/2))
            update('retrying',error.message)
        }
    }
    return connection
}

// Only the bootstrap link receives this callback. Reserve each identity,
// prefix and origin for the page lifetime, including manually disabled links.
export function discovery(node,seeds,origins,add) {
    const known = [...seeds]
    return record => {
        if (!Array.isArray(record) || record.length !== 3) throw Error('Invalid introduction')
        const [id,prefix,origin] = record
        if (!ownerId(id) || id === node.identity.id || !origins.includes(origin))
            throw Error('Untrusted introduction')
        address(prefix,0)
        if (known.some(p => p.id === id || p.prefix === prefix || p.origin === origin)) return
        if (node.registry.occupied(prefix) && node.registry.prefixOf(id) !== prefix) return
        const peer = {id,prefix,origin}
        known.push(peer)
        add(peer)
    }
}
