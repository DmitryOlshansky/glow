import {timingSafeEqual} from 'node:crypto'

// This surface is independent of link admission, including on loopback.
export async function manage(req,res,{token,node,createJournal,connections,configure}) {
    const reply = (status,value) => {
        res.writeHead(status,{'Content-Type':'application/json'})
        res.end(JSON.stringify(value))
    }
    const supplied = Buffer.from(req.headers.authorization ?? '')
    const expected = Buffer.from('Bearer '+token)
    if (!token || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) return reply(403)
    try {
        const db = node.registry
        if (req.method === 'GET' && req.url === '/admin/registry')
            return reply(200,{id:node.identity.id,prefix:node.prefix,vector:db.vector(),origins:db.status(),
                events:db.events(),retainedFrom:db.floor,next:db.next,connections:connections()})
        const route = /^\/admin\/(resources|peers)(?:\/(\d+|[a-f0-9]{64}))?$/.exec(req.url)
        if (!route) return reply(404)
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
            raw += chunk
            if (raw.length > 4096) return reply(413)
        }
        const body = raw ? JSON.parse(raw) : {}
        const [,kind,key] = route
        if (kind === 'peers' && key && ['POST','DELETE'].includes(req.method)) {
            configure(key,req.method === 'POST')
            return reply(200,{id:key})
        }
        if (kind === 'resources') {
            if (req.method === 'POST' && !key) return reply(201,await createJournal(body.name))
            const host = Number(key)
            if (req.method === 'PATCH' && key) return reply(200,node.update(host,body.name))
            if (req.method === 'DELETE' && key) {
                node.remove(host)
                return reply(200,{host})
            }
        }
        reply(405)
    } catch (error) { reply(400,{error:error.message}) }
}
