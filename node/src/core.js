import {checkModules,linkSchema} from './schemas.js'
import {address,namespace} from './address.js'
export {address,namespace}
import {registry} from './registry.js'
import {addressBytes, addressText, createCaller, createProvider, encodeDatagram, decodeDatagram} from '../../firefly/src/rpc/index.js'
import {createSession} from '../../firefly/src/streams/index.js'
import {hex} from '../../firefly/src/idl/index.js'

export const ceiling = 65575
const servicePort = 5050, streamPort = 5051
const codec = {addressOf: addressBytes, resolveAddress: addressText}

export function createNode({schema, publicModules = [], identity, prefix, store, retention, changed = () => {}, joined = () => {}}) {
    checkModules(publicModules)
    publicModules = Object.freeze([...publicModules])
    if (publicModules.some(source => !schema.sources.includes(source))) throw Error('Uncompiled public module')
    const id = identity.id
    const local = {address:address(prefix,0), port:40000}
    const services = new Map(), routes = new Map()
    const db = registry({id,prefix,store,retention,changed})
    const directory = () => db.rows(id)

    function send(d) {
        if (namespace(d.from.address) !== prefix) throw Error('Invalid local origin')
        const packet = encodeDatagram(d)
        const dest = namespace(d.to.address)
        if (dest === prefix) return deliver(id, prefix, packet)
        const route = routes.get(dest)
        if (!route || (d.peer !== undefined && route.id !== d.peer)) throw Error('No direct route')
        route.send(packet)
    }

    // Schema specialisation awaits Web Crypto. Choose automatic addresses
    // inside the serialized operation so overlapping requests cannot collide.
    let publishing = Promise.resolve()
    function publish(options) {
        const result = publishing.then(() => register(options))
        publishing = result.catch(() => {})
        return result
    }
    async function register({host = db.next, type, name, invoke, authorize, disclose, restore = false}) {
        if (!host || services.has(host) || typeof name !== 'string' || name.length > 80 ||
            typeof type !== 'string' || type.length > 256) throw Error('Invalid registration')
        const endpoint = {address:address(prefix,host),port:servicePort}
        const record = Object.freeze({host, name, type, typeId:hex(schema.typeId(type)), address:endpoint.address})
        const provider = await createProvider({schema, local:endpoint, resources:[type], codec,
            authorize, disclose, invoke,
            streamsFor: ctx => ctx.principal === id ? localProvider : routes.get(namespace(ctx.from.address))?.streams,
            send})
        if (services.has(host)) throw Error('Duplicate provider')
        const old = directory().find(r => r.host === host)
        if (restore && old) {
            if (old.typeId !== record.typeId) throw Error('Provider type changed')
        } else db.mutate('create',host,record)
        services.set(host,provider)
        return old ?? record
    }

    function update(host,name) { return db.mutate('update',host,{name}) }
    function remove(host) {
        db.mutate('delete',host)
        services.delete(host)
    }

    const localCaller = createSession({schema,peer:id,codec,send:b => localProvider.receive(b)})
    const localProvider = createSession({schema,peer:id,codec,send:b => localCaller.receive(b)})
    const loop = {schema,id, prefix, streams:localCaller, signal:new AbortController().signal}
    function callerFor(route) {
        return createCaller({schema:route.schema,local,codec,streams:route.streams,send:d => send({...d,peer:route.id})})
    }
    loop.caller = callerFor(loop)

    function install(peer, transmit, sources = []) {
        if (routes.has(peer.prefix) || [...routes.values()].some(route => route.id === peer.id)) throw Error('Duplicate link')
        let compiled = schema, schemaError
        try { compiled = linkSchema(schema,sources) }
        catch (error) { schemaError = error.message }
        db.claim(peer)
        const stop = new AbortController()
        const here = {address:local.address,port:streamPort}
        const there = {address:address(peer.prefix,0),port:streamPort}
        const streams = createSession({schema:compiled,peer:peer.id,codec,limit:60000,
            send:bytes => transmit(encodeDatagram({from:here,to:there,bytes}))})
        const route = {...peer,schema:compiled,schemaError,send:transmit,streams,signal:stop.signal}
        route.caller = callerFor(route)
        routes.set(peer.prefix,route)
        joined(peer)
        changed()
        return () => {
            if (routes.get(peer.prefix) !== route) return
            routes.delete(peer.prefix)
            streams.disconnect()
            stop.abort()
            changed()
        }
    }

    function deliver(principal, origin, packet) {
        const d = decodeDatagram(packet)
        if (!d || namespace(d.from.address) !== origin || namespace(d.to.address) !== prefix) return
        const route = origin === prefix ? loop : routes.get(origin)
        if (!route || route.id !== principal) return
        if (d.to.port === streamPort) {
            if (d.from.port === streamPort && d.from.address === address(origin,0) && d.to.address === local.address)
                route.streams.receive(d.bytes)
            return
        }
        const datagram = {...d,principal,verified:true}
        if (d.to.port === local.port && d.to.address === local.address) return route.caller.receive(datagram)
        if (d.to.port === servicePort) {
            const host = Number(new DataView(packet.buffer,packet.byteOffset+32,8).getBigUint64(0))
            if (Number.isSafeInteger(host)) return services.get(host)?.receive(datagram)
        }
    }

    async function call(resource, method, args = {}, options = {}) {
        const dest = namespace(resource.address)
        const route = dest === prefix ? loop : routes.get(dest)
        if (!route || (resource.owner && route.id !== resource.owner)) throw Error('No direct route')
        if (resource.typeId !== hex(route.schema.typeId(resource.type))) throw Error('Unrecognized resource type')
        const op = await route.schema.call(resource.type, method, options.actuals, options.declaringId)
        const signal = options.signal ? AbortSignal.any([route.signal,options.signal]) : route.signal
        return route.caller.invoke({address:resource.address,port:servicePort},op,args,
            {...options,peer:route.id,signal})
    }
    function resources() {
        return [...directory().map(r => ({...r,owner:id})), ...[...routes.values()].flatMap(route =>
            (db.moved(route.id) ? [] : db.rows(route.id)).map(r => ({...r,owner:route.id})))]
    }
    function schemaFor(resource) {
        const route = routes.get(namespace(resource.address))
        if (route && route.id === resource.owner) return route.schema
        return schema
    }
    function schemaStatus(net) {
        const route = routes.get(net)
        if (!route) return
        const modules = route.schema.files.filter(f => !schema.files.some(local => local.module === f.module) &&
            f.module !== 'glow.linkSchema').map(f => f.module)
        return {modules,error:route.schemaError}
    }
    return {publicModules,schemaFor,schemaStatus,
        connected:peer => routes.get(peer.prefix)?.id === peer.id,
        identity,prefix,publish,update,remove,resources,call,directory,install,deliver,registry:db,
        reconcile:db.install, get revision() { return db.version(id) }, version:db.version}
}
