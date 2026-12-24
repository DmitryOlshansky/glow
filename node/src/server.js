import http from 'node:http'
import https from 'node:https'
import {randomBytes} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {WebSocketServer} from 'ws'
import {compile} from '../../firefly/src/idl/index.js'
import {ceiling, createNode} from './core.js'
import {attach, identity, protocol} from './link.js'

const root = new URL('../../',import.meta.url)
const file = path => readFile(new URL(path,root))
const browserPrefix = 'fd00:2::/64'
const assets = new Map([
    ['/','node/shell/index.html'], ['/shell.js','node/shell/shell.js'], ['/style.css','node/shell/style.css'],
    ['/node/src/core.js','node/src/core.js'], ['/node/src/link.js','node/src/link.js'],
    ['/firefly/storage.firefly','firefly/storage.firefly']
])

async function serverIdentity(path) {
    if (!path) return identity()
    let jwk
    try { jwk = JSON.parse(await readFile(path,'utf8')) }
    catch (error) {
        if (error.code !== 'ENOENT') throw error
        const pair = await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
        jwk = await crypto.subtle.exportKey('jwk',pair.privateKey)
        await writeFile(path,JSON.stringify(jwk),{flag:'wx',mode:0o600})
    }
    const privateKey = await crypto.subtle.importKey('jwk',jwk,'Ed25519',false,['sign'])
    const publicKey = await crypto.subtle.importKey('raw',Buffer.from(jwk.x,'base64url'),'Ed25519',true,['verify'])
    return identity({privateKey,publicKey})
}

export async function start({port = 0, host = '127.0.0.1', tls, origin, allowed, keyFile} = {}) {
    if (!tls && (host !== '127.0.0.1' || origin)) throw Error('Plain HTTP is loopback-only')
    if (tls && ((origin ? new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin : host !== '127.0.0.1') || !/^[a-f0-9]{64}$/.test(allowed)))
        throw Error('HTTPS requires a configured origin and browser NodeId')
    const schema = compile((await file('firefly/storage.firefly')).toString())
    const node = createNode({schema,identity:await serverIdentity(keyFile),prefix:'fd00:1::/64'})
    const rows = []
    const permitted = ctx => ctx.principal === node.identity.id || ctx.principal === allowed
    const resource = await node.publish({host:1,name:'Node journal',type:'Log[String]',
        authorize:(op,args,ctx) => permitted(ctx) && (op.method.name !== 'Append' ||
            (args.value.length > 0 && args.value.length <= 512 && rows.length < 1024)),
        disclose:permitted,
        invoke(op,args,ctx) {
            switch (op.method.name) {
                case 'Append': rows.push(args.value); return
                case 'First': return 0n
                case 'Follow': {
                    const {local,transfer} = ctx.streams.offer('Reader[String]')
                    const snapshot = rows.slice(Number(args.offset))
                    async function produce() {
                        for (const row of snapshot) await local.write(row)
                        await local.close()
                    }
                    produce().catch(() => local.reset())
                    return transfer
                }
                default: throw Error('Unknown method')
            }
        }
    })
    await node.call(resource,'Append',{value:'Node started'})
    const tickets = new Map()
    const ws = new WebSocketServer({noServer:true,maxPayload:ceiling,perMessageDeflate:false,
        handleProtocols:offered => offered.has(protocol) && protocol})
    const server = tls ? https.createServer(tls) : http.createServer()
    const matches = req => req.headers.host === new URL(origin).host && req.headers.origin === origin
    server.on('request',async (req,res) => {
        res.setHeader('Cache-Control','no-store')
        res.setHeader('X-Content-Type-Options','nosniff')
        res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' "+origin.replace(/^http/,'ws')+"; frame-ancestors 'none'; base-uri 'none'")
        const reject = code => { res.writeHead(code); res.end() }
        try {
            if (req.headers.host !== new URL(origin).host) return reject(403)
            if (req.method === 'POST' && req.url === '/admit') {
                const id = req.headers['glow-node']
                if (!matches(req) || id === node.identity.id || !/^[0-9a-f]{64}$/.test(id) || (allowed && allowed !== id)) return reject(403)
                for (const [k,v] of tickets) if (v.until <= performance.now()) tickets.delete(k)
                if (tickets.size >= 32) return reject(429)
                const ticket = randomBytes(24).toString('hex')
                const binding = randomBytes(32).toString('hex')
                tickets.set(ticket,{id,binding,until:performance.now()+8000})
                res.writeHead(200,{'Content-Type':'application/json'})
                return res.end(JSON.stringify({ticket,binding,prefix:browserPrefix,
                    expected:{id:node.identity.id,prefix:node.prefix}}))
            }
            if (req.method !== 'GET') return reject(405)
            const path = assets.get(req.url) ??
                (/^\/firefly\/src\/(idl|rpc|streams)\/[a-z0-9]+\.js$/.test(req.url) ? req.url.slice(1) : null)
            if (!path) return reject(404)
            const bytes = await file(path)
            const mime = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' :
                path.endsWith('.js') ? 'text/javascript' : 'text/plain'
            res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'})
            res.end(bytes)
        } catch { reject(404) }
    })
    server.on('upgrade',(req,socket,head) => {
        const ticket = /^\/glow\/([0-9a-f]{48})$/.exec(req.url)?.[1]
        const grant = tickets.get(ticket)
        if (!matches(req) || ws.clients.size >= 8 || req.headers['sec-websocket-protocol'] !== protocol ||
            !grant || grant.until <= performance.now() || (allowed && allowed !== grant.id))
            return socket.destroy()
        tickets.delete(ticket)
        ws.handleUpgrade(req,socket,head,connection => {
            const expected = {id:grant.id,prefix:browserPrefix}
            const link = attach(node,connection,{initiator:false,expected,binding:grant.binding,
                status:state => {
                    // Local development enrolls only the first proven browser identity.
                    if (state === 'active') allowed ??= grant.id
                }})
            link.ended.then(() => connection.terminate())
        })
    })
    await new Promise((resolve,reject) => {
        server.once('error',reject)
        server.listen(port,host,resolve)
    })
    origin ??= (tls ? 'https' : 'http')+'://127.0.0.1:'+server.address().port
    return {node,origin,close:async () => {
        for (const client of ws.clients) client.terminate()
        ws.close()
        await new Promise(resolve => {server.close(resolve); server.closeAllConnections()})
    }}
}

if (import.meta.main) {
    const {PORT, HOST, TLS_CERT, TLS_KEY, GLOW_ORIGIN, BROWSER_ID, GLOW_KEY} = process.env
    const tls = TLS_CERT || TLS_KEY ? {cert:await readFile(TLS_CERT),key:await readFile(TLS_KEY),minVersion:'TLSv1.3'} : undefined
    const app = await start({port:Number(PORT ?? 8787),host:HOST,tls,origin:GLOW_ORIGIN,
        allowed:BROWSER_ID,keyFile:GLOW_KEY ?? '.glow-node-key.json'})
    console.log('Glow shell',app.origin,'\nNodeId',app.node.identity.id)
}
