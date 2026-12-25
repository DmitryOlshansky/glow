import {request} from 'node:https'
import {request as plainRequest} from 'node:http'
import WebSocket from 'ws'
import {attach, protocol} from './link.js'
import {address, ceiling} from './core.js'
import {ownerId} from './registry.js'

export function validatePeer(peer) {
    if (!ownerId(peer.id)) throw Error('Invalid peer identity')
    address(peer.prefix,0)
    if (!peer.origin) return
    validateOrigin(peer.origin)
}

export function validateOrigin(origin) {
    const url = new URL(origin)
    if (url.origin !== origin || !(url.protocol === 'https:' ||
        (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) throw Error('Invalid peer origin')
}

function grant(node,peer,signal) {
    const post = peer.origin.startsWith('https:') ? request : plainRequest
    return new Promise((resolve,reject) => {
        const headers = {origin:peer.origin,'glow-node':node.identity.id,'glow-peer':'1'}
        const req = post(peer.origin+'/admit',{method:'POST',headers,signal,ca:peer.ca},res => {
            let body = ''
            res.on('error',reject)
            res.on('data',chunk => {
                body += chunk
                if (body.length > 4096) res.destroy(Error('Excessive grant'))
            })
            res.on('end',() => {
                if (res.statusCode !== 200) return reject(Error('Admission failed '+res.statusCode))
                try { resolve(JSON.parse(body)) } catch (e) { reject(e) }
            })
        })
        req.on('error',reject)
        req.end()
    })
}

export async function connect(node,peer,{interval,signal,status} = {}) {
    validatePeer(peer)
    const timeout = AbortSignal.timeout(8000)
    const ticket = await grant(node,peer,signal ? AbortSignal.any([signal,timeout]) : timeout)
    if (ticket.expected.id !== peer.id || ticket.expected.prefix !== peer.prefix ||
        ticket.prefix !== node.prefix || !/^[0-9a-f]{48}$/.test(ticket.ticket) ||
        !ownerId(ticket.binding)) throw Error('Unexpected peer grant')
    const socket = new WebSocket(peer.origin.replace(/^http/,'ws')+'/glow/'+ticket.ticket,protocol,
        {origin:peer.origin,maxPayload:ceiling,perMessageDeflate:false,ca:peer.ca,handshakeTimeout:8000})
    const link = attach(node,socket,{initiator:true,expected:{id:peer.id,prefix:peer.prefix},
        binding:ticket.binding,interval,status})
    const stop = () => link.close()
    signal?.addEventListener('abort',stop,{once:true})
    if (signal?.aborted) stop()
    link.ended.then(() => signal?.removeEventListener('abort',stop))
    await link.ready
    return link
}

export function dialer(node,peer,interval) {
    const state = {id:peer.id,state:'connecting'}
    const controller = new AbortController()
    const {signal} = controller
    let failures = 0, timer
    async function attempt() {
        try {
            const link = await connect(node,peer,{interval,signal,status:s => state.state = s})
            failures = 0
            delete state.error
            state.error = await link.ended
        } catch (error) { state.error = error.message }
        if (signal.aborted) return
        state.state = 'retrying'
        timer = setTimeout(attempt,Math.min(30000,500 * 2 ** failures++)*(0.5+Math.random()/2))
    }
    attempt()
    return {state,close() { clearTimeout(timer); controller.abort() }}
}
