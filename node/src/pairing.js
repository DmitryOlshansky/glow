import {randomBytes,randomInt} from 'node:crypto'
import {ownerId} from './registry.js'

// The code travels from the requesting browser to the operator's terminal.
// There is deliberately no HTTP endpoint for approving a request.
export function pairingWindow(now = ()=>performance.now()) {
    const challenge = randomBytes(32).toString('hex')
    const expires = now()+300000
    const requests = new Map()
    let closed = false, attempts = 0
    const expired = ()=>closed || now() >= expires

    async function handle(req,res,origin) {
        const reply = (status,value) => {
            res.writeHead(status,{'Content-Type':'application/json'})
            res.end(JSON.stringify(value))
        }
        if (expired()) return reply(410)
        if (req.method === 'GET') return reply(200,{challenge})
        if (req.method !== 'POST' || req.headers.origin !== origin) return reply(403)
        if (++attempts > 32) return reply(429)
        const id = req.headers['glow-node'], proof = req.headers['glow-proof']
        if (!ownerId(id) || typeof proof !== 'string' || !/^[0-9a-f]{128}$/.test(proof)) return reply(400)
        const key = await crypto.subtle.importKey('raw',Buffer.from(id,'hex'),'Ed25519',false,['verify'])
        const message = new TextEncoder().encode(JSON.stringify(['glow.screen.pair.v1',origin,challenge,id]))
        if (!await crypto.subtle.verify('Ed25519',key,Buffer.from(proof,'hex'),message)) return reply(403)
        if (expired()) return reply(410)
        for (const [code,browser] of requests) if (browser === id) return reply(200,{code,remaining:Math.ceil(expires-now())})
        if (requests.size >= 8) return reply(429)
        let code
        do { code = String(randomInt(100000000)).padStart(8,'0') } while (requests.has(code))
        requests.set(code,id)
        return reply(200,{code,remaining:Math.ceil(expires-now())})
    }
    function approve(input) {
        if (expired()) throw Error('Pairing window closed')
        const id = requests.get(input.trim().replaceAll(' ',''))
        if (!id) return
        closed = true
        requests.clear()
        return id
    }
    return {handle,approve}
}
