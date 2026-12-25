import {publishScreen} from './screen.js'
import {collectionType,publishCollection} from './keyvalue.js'
import {validatePeer,validateOrigin,dialer} from './peers.js'
import {manage} from './admin.js'
import http from 'node:http'
import {openStore,readdress} from './store.js'
import https from 'node:https'
import {randomBytes} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {WebSocketServer} from 'ws'
import {compile,parse} from '../../firefly/src/idl/index.js'
import {ceiling, createNode, namespace} from './core.js'
import {attach, identity, protocol} from './link.js'

const root = new URL('../../',import.meta.url)
const file = path => readFile(new URL(path,root))
const browserPrefix = 'fd00:2::/64'
const assets = new Map([
    ['/identity.js','node/shell/identity.js'],
    ['/','node/shell/index.html'], ['/screen.js','node/shell/screen.js'], ['/quality.js','node/shell/quality.js'], ['/src/keys.js','node/src/keys.js'], ['/methods.js','node/shell/methods.js'], ['/shell.js','node/shell/shell.js'], ['/style.css','node/shell/style.css'],
    ...['address','registry','sync','browser','explorer','schemas'].map(name => ['/node/src/'+name+'.js','node/src/'+name+'.js']),
    ['/node/src/core.js','node/src/core.js'], ['/node/src/link.js','node/src/link.js'],
    ['/firefly/storage.firefly','firefly/storage.firefly']
])

export async function serverIdentity(path) {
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

export async function start({port = 0, host = '127.0.0.1', tls, origin, allowed, keyFile, prefix = 'fd00:1::/64',
    screen, pairing, numericLog = false, collections = [], schemaFiles = [], retention, peers = [], browser = true, browserPeers = [], browserOrigins = [], interval = 10000, token} = {}) {
    if (!tls && (host !== '127.0.0.1' || origin)) throw Error('Plain HTTP is loopback-only')
    if (tls && ((origin ? new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin : host !== '127.0.0.1') || (browser && !/^[a-f0-9]{64}$/.test(allowed))))
        throw Error('HTTPS requires a configured origin and browser NodeId')
    if (browser && prefix === browserPrefix) throw Error('Browser namespace is reserved')
    if (!Number.isSafeInteger(interval) || interval < 25 || interval > 60000) throw Error('Invalid heartbeat interval')
    if (pairing && (!tls || browser || peers.length || screen || keyFile || token || typeof pairing !== 'function'))
        throw Error('Pairing requires an isolated HTTPS listener')
    const remoteScreen = screen?.network === true
    if (screen && (numericLog || collections.length || schemaFiles.length || browserPeers.length || token ||
        !browser || !screen.source || typeof (screen.source.picture ?? screen.source.latest) !== 'function'))
        throw Error('Screen requires a dedicated listener')
    if (remoteScreen) {
        if (!tls || !keyFile || screen.token !== undefined || !['view','control'].includes(screen.access) ||
            peers.some(p=>p.id === allowed || p.browserOrigin !== undefined ||
                (p.origin !== undefined && !p.origin.startsWith('https://')) ||
                (p.screenAccess !== undefined && !['view','control'].includes(p.screenAccess))) ||
            browserOrigins.some(o=>!o.startsWith('https://')))
            throw Error('Network Screen requires TLS, a dedicated identity and explicit access')
        tls = {...tls,minVersion:'TLSv1.3'}
    } else if (screen && (tls || port !== 0 || host !== '127.0.0.1' || origin || keyFile ||
        peers.length || browserOrigins.length || !/^[0-9a-f]{64}$/.test(screen.token)))
        throw Error('Screen requires a private ephemeral listener')
    const publicModules = [(await file('firefly/storage.firefly')).toString()]
    if (screen) publicModules.push((await file('firefly/screen.firefly')).toString())
    const keyValueSource = (await file('firefly/keyvalue.firefly')).toString()
    const keys = await serverIdentity(keyFile)
    const store = keyFile && openStore(keyFile+'.sqlite',keyFile,keys.id)
    const previous = store?.load().find(p => p.id === keys.id)?.entries ?? []
    if ((screen && previous.some(row=>row.type !== 'Screen')) ||
        (!screen && previous.some(row=>row.type === 'Screen'))) {
        store?.close()
        throw Error('Use a dedicated Screen registry')
    }
    if (collections.length || previous.some(row => collectionType(row.type)))
        publicModules.push(keyValueSource)
    for (const path of schemaFiles) publicModules.push(await readFile(path,'utf8'))
    const imports = publicModules.map(source => 'import '+parse(source).module)
    const schema = compile(['module glow.server',...imports].join('\n'),publicModules)
    for (const {type,name} of collections) {
        if (typeof name !== 'string' || name.length > 80 || typeof type !== 'string' ||
            type.length > 256 || !collectionType(type) || schema.type(type).decl?.module !== 'glow.keyvalue')
            throw Error('Invalid collection resource')
    }
    const subscribers = new Set()
    const node = createNode({schema,publicModules,identity:keys,prefix,store,retention,joined(peer) {
        for (const notify of subscribers) notify(peer)
    }})
    const policy = new Map(), outgoing = new Map()
    for (const peer of peers) {
        validatePeer(peer)
        if (peer.id === keys.id || peer.prefix === prefix || policy.has(peer.id) ||
            (browser && peer.prefix === browserPrefix) || [...policy.values()].some(p => p.prefix === peer.prefix)) throw Error('Invalid peer configuration')
        policy.set(peer.id,peer)
    }
    for (const source of browserOrigins) validateOrigin(source)
    const targets = [], introductions = new Map()
    const advertised = peers.filter(p => p.browserOrigin !== undefined)
        .map(({id,prefix,browserOrigin}) => ({id,prefix,origin:browserOrigin}))
    if (advertised.length > 32) throw Error('Too many browser introductions')
    for (const {id,prefix:net,origin:target} of [...browserPeers,...advertised]) {
        validatePeer({id,prefix:net,origin:target})
        if (!target || target.length > 512 || target.includes('*') || (tls && !target.startsWith('https:')) || id === keys.id || net === prefix ||
            net === browserPrefix || targets.some(p => p.id === id || p.prefix === net || p.origin === target))
            throw Error('Invalid browser peer')
        targets.push({id,prefix:net,origin:target})
    }
    const seeds = targets.slice(0,browserPeers.length)
    for (const target of targets.slice(seeds.length)) introductions.set(target.id,target)
    function browserNetwork(id,requested) {
        const previous = node.registry.prefixOf(id)
        if (previous) return previous
        const occupied = net => node.registry.occupied(net) || [...policy.values()].some(p => p.prefix === net)
        if ((!requested || requested === browserPrefix) && !occupied(browserPrefix)) return browserPrefix
        const word = i => parseInt(id.slice(i,i+4),16).toString(16)
        const candidate = namespace('fd00:2:'+word(0)+':'+word(4)+'::')
        if (occupied(candidate)) throw Error('Browser namespace conflict')
        return candidate
    }
    function configure(id,on) {
        const peer = policy.get(id)
        if (!peer?.origin) throw Error('Unknown dial target')
        if (on && !outgoing.has(id)) outgoing.set(id,dialer(node,peer,interval))
        if (!on) { outgoing.get(id)?.close(); outgoing.delete(id) }
    }
    const connections = () => [...outgoing.values()].map(d => d.state)
    const permitted = ctx => ctx.principal === node.identity.id || ctx.principal === allowed || policy.get(ctx.principal)?.invoke === true
    async function createJournal(name,host,type = 'Log[String]') {
        const numeric = type === 'Log[u64]'
        const rows = []
        const resource = await node.publish({restore:!!host,host,name,type,
            authorize:(op,args,ctx) => permitted(ctx) && (op.method.name !== 'Append' ||
                (rows.length < 1024 && (numeric || args.value.length > 0 && args.value.length <= 512))),
            disclose:permitted,
            invoke(op,args,ctx) {
                switch (op.method.name) {
                    case 'Append': rows.push(args.value); return
                    case 'First': return 0n
                    case 'Follow': {
                        const {local,transfer} = ctx.streams.offer(numeric ? 'Reader[u64]' : 'Reader[String]')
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
        await node.call(resource,'Append',{value:numeric ? 0n : 'Node started'})
        return resource
    }
    let presentation
    if (screen) {
        // After a crash retire the old incarnation before publishing the fresh window.
        for (const row of previous) node.remove(row.host)
        const access = ctx => ctx.principal === allowed
            ? (remoteScreen ? screen.access : 'control')
            : policy.has(ctx.principal) ? policy.get(ctx.principal).screenAccess ?? 'discover' : undefined
        presentation = await publishScreen(node,screen.source,access,screen.activity)
    } else if (!node.revision) await createJournal('Node journal')
    else for (const row of node.directory()) {
        if (collectionType(row.type)) await publishCollection(node,schema,store,row,permitted)
        else await createJournal(row.name,row.host,row.type)
    }
    for (const {name,type} of collections) {
        if (!node.directory().some(row => row.name === name && row.type === type))
            await publishCollection(node,schema,store,{name,type},permitted)
    }
    if (numericLog && !node.directory().some(r => r.type === 'Log[u64]'))
        await createJournal('Measurements',undefined,'Log[u64]')
    const tickets = new Map()
    const ws = new WebSocketServer({noServer:true,maxPayload:ceiling,perMessageDeflate:false,
        handleProtocols:offered => offered.has(protocol) && protocol})
    const server = tls ? https.createServer(tls) : http.createServer()
    const destinations = targets.flatMap(p => [p.origin,p.origin.replace(/^http/,'ws')]).join(' ')
    server.on('request',async (req,res) => {
        res.setHeader('Cache-Control','no-store')
        res.setHeader('X-Content-Type-Options','nosniff')
        res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' "+origin.replace(/^http/,'ws')+" "+destinations+"; frame-ancestors 'none'; base-uri 'none'")
        const reject = code => { res.writeHead(code); res.end() }
        try {
            if (req.headers.host !== new URL(origin).host) return reject(403)
            if (pairing && req.url === '/pair') return await pairing(req,res,origin)
            if (req.url.startsWith('/admin/'))
                return await manage(req,res,{token,node,createJournal,connections,configure})
            if (screen && !remoteScreen && ['/browser-peers','/admit'].includes(req.url) &&
                req.headers['glow-screen'] !== screen.token) return reject(403)
            const source = req.headers.origin
            if (req.method === 'GET' && req.url === '/browser-peers') {
                const id = req.headers['glow-node']
                if (!browser || !/^[0-9a-f]{64}$/.test(id) || (source && source !== origin)) return reject(403)
                res.writeHead(200,{'Content-Type':'application/json'})
                return res.end(JSON.stringify({prefix:browserNetwork(id),
                    peers:[{origin,id:keys.id,prefix},...seeds],
                    discoveryOrigins:advertised.map(p => p.origin)}))
            }
            if (req.url === '/admit' && source !== origin) {
                if (!browser || !browserOrigins.includes(source) || req.headers['glow-peer']) return reject(403)
                res.setHeader('Vary','Origin')
                res.setHeader('Access-Control-Allow-Origin',source)
                if (req.method === 'OPTIONS') {
                    res.setHeader('Access-Control-Allow-Methods','POST')
                    res.setHeader('Access-Control-Allow-Headers','Glow-Node, Glow-Prefix')
                    return reject(204)
                }
            }
            if (req.method === 'POST' && req.url === '/admit') {
                const id = req.headers['glow-node']
                const machine = req.headers['glow-peer'] === '1'
                const peer = policy.get(id)
                if (id === node.identity.id || !/^[0-9a-f]{64}$/.test(id) ||
                    (machine ? !peer : !browser || peer || (allowed && allowed !== id))) return reject(403)
                const requested = req.headers['glow-prefix']
                let assigned
                try { assigned = machine ? peer.prefix : browserNetwork(id,requested) }
                catch { return reject(409) }
                if (requested && requested !== assigned) return reject(409)
                for (const [k,v] of tickets) if (v.until <= performance.now()) tickets.delete(k)
                if (tickets.size >= 32) return reject(429)
                const ticket = randomBytes(24).toString('hex')
                const binding = randomBytes(32).toString('hex')
                const discover = !machine && source === origin && req.headers['glow-discover'] === '1'
                tickets.set(ticket,{discover,source,id,binding,machine,assigned,until:performance.now()+8000})
                res.writeHead(200,{'Content-Type':'application/json'})
                return res.end(JSON.stringify({ticket,binding,prefix:assigned,
                    expected:{id:node.identity.id,prefix:node.prefix}}))
            }
            if (req.method !== 'GET') return reject(405)
            const pairAsset = pairing && (req.url === '/' ? 'node/shell/pair.html' :
                req.url === '/pair.js' ? 'node/shell/pair.js' : undefined)
            const path = (pairAsset || assets.get(req.url)) ??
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
        if (req.headers.host !== new URL(origin).host || req.headers.origin !== grant?.source || ws.clients.size >= 8 || req.headers['sec-websocket-protocol'] !== protocol ||
            !grant || grant.until <= performance.now() || (!grant.machine && allowed && allowed !== grant.id))
            return socket.destroy()
        tickets.delete(ticket)
        ws.handleUpgrade(req,socket,head,connection => {
            const expected = {id:grant.id,prefix:grant.assigned}
            const announced = new Set()
            function notify(peer) {
                const target = introductions.get(peer.id)
                if (!target || announced.has(peer.id) || link.state !== 'active' || !node.connected(target)) return
                announced.add(peer.id)
                link.introduce(target)
            }
            const link = attach(node,connection,{initiator:false,receiveSchemas:grant.machine,expected,interval,binding:grant.binding,
                status:state => {
                    // Local development enrolls only the first proven browser identity.
                    if (!grant.machine && state === 'active') allowed ??= grant.id
                    if (grant.discover && state === 'active') {
                        subscribers.add(notify)
                        for (const target of introductions.values()) notify(target)
                    }
                }})
            link.ended.then(() => {
                subscribers.delete(notify)
                connection.terminate()
            })
        })
    })
    await new Promise((resolve,reject) => {
        server.once('error',reject)
        server.listen(port,host,resolve)
    })
    origin ??= (tls ? 'https' : 'http')+'://127.0.0.1:'+server.address().port
    for (const peer of peers) if (peer.origin) configure(peer.id,true)
    return {node,origin,configure,connections,close:async () => {
        try {
            presentation?.close()
        } finally {
            for (const d of outgoing.values()) d.close()
            for (const client of ws.clients) client.terminate()
            ws.close()
            await new Promise(resolve => {server.close(resolve); server.closeAllConnections()})
            store?.close()
        }
    }}
}

if (import.meta.main) {
    const {PORT, HOST, TLS_CERT, TLS_KEY, GLOW_ORIGIN, BROWSER_ID, GLOW_KEY} = process.env
    const tls = TLS_CERT || TLS_KEY ? {cert:await readFile(TLS_CERT),key:await readFile(TLS_KEY),minVersion:'TLSv1.3'} : undefined
    const config = process.env.GLOW_CONFIG ? JSON.parse(await readFile(process.env.GLOW_CONFIG,'utf8')) : {}
    if (process.argv.includes('--identity')) {
        console.log((await serverIdentity(GLOW_KEY ?? '.glow-node-key.json')).id)
        process.exit(0)
    }
    if (process.argv[2] === '--readdress') {
        const path = GLOW_KEY ?? '.glow-node-key.json'
        const id = (await serverIdentity(path)).id
        const store = openStore(path+'.sqlite',path,id)
        try { console.log(readdress(store,id,process.argv[3])) }
        finally { store.close() }
        process.exit(0)
    }
    const app = await start({...config,token:process.env.GLOW_ADMIN_TOKEN,
        port:Number(PORT ?? config.port ?? 8787),host:HOST,tls,origin:GLOW_ORIGIN,
        allowed:BROWSER_ID,keyFile:GLOW_KEY ?? '.glow-node-key.json'})
    console.log('Glow shell',app.origin,'\nNodeId',app.node.identity.id)
}
