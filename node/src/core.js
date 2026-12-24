import {addressBytes, addressText, createCaller, createProvider, encodeDatagram, decodeDatagram} from '../../firefly/src/rpc/index.js'
import {createSession} from '../../firefly/src/streams/index.js'
import {hex} from '../../firefly/src/idl/index.js'

export const ceiling = 65575
const servicePort = 5050, streamPort = 5051
const codec = {addressOf: addressBytes, resolveAddress: addressText}

export function namespace(address) {
    const bytes = addressBytes(address)
    bytes.fill(0, 8)
    return addressText(bytes) + '/64'
}

export function address(prefix, host) {
    const bytes = addressBytes(prefix.slice(0,-3))
    if (namespace(addressText(bytes)) !== prefix || !Number.isSafeInteger(host) || host < 0)
        throw Error('Expected canonical /64 and unsigned host')
    new DataView(bytes.buffer).setBigUint64(8, BigInt(host))
    return addressText(bytes)
}

export function createNode({schema, identity, prefix, changed = () => {}}) {
    const id = identity.id
    const local = {address:address(prefix,0), port:40000}
    const services = new Map(), routes = new Map(), known = new Map()
    let revision = 0

    function directory() {
        return [...services.values()].map(s => s.record)
    }
    function reconcile(peer, version, records) {
        const previous = known.get(peer.id)
        if (!Number.isSafeInteger(version) || version < 0 || !Array.isArray(records) || records.length > 64 ||
            version < (previous?.version ?? 0)) throw Error('Invalid registry revision')
        const unique = new Set()
        const entries = records.map(record => {
            const {name, type, host, typeId} = record
            if (typeof name !== 'string' || name.length > 80 || typeof type !== 'string' || type.length > 256 ||
                !/^(?:[0-9a-f]{2}){1,4096}$/.test(typeId) || !host || unique.has(host))
                throw Error('Invalid resource')
            unique.add(host)
            return Object.freeze({name, type, typeId, host, address:address(peer.prefix,host)})
        })
        if (previous?.version === version && JSON.stringify(entries) !== JSON.stringify(previous.entries))
            throw Error('Contradictory registry')
        known.set(peer.id,{version, prefix:peer.prefix, entries})
        changed()
    }

    function send(d) {
        if (namespace(d.from.address) !== prefix) throw Error('Invalid local origin')
        const packet = encodeDatagram(d)
        const dest = namespace(d.to.address)
        if (dest === prefix) return deliver(id, prefix, packet)
        const route = routes.get(dest)
        if (!route || (d.peer !== undefined && route.id !== d.peer)) throw Error('No direct route')
        route.send(packet)
    }

    async function publish({host, type, name, invoke, authorize, disclose}) {
        if (!host || services.has(host) || services.size >= 64 || typeof name !== 'string' || name.length > 80 ||
            typeof type !== 'string' || type.length > 256) throw Error('Invalid registration')
        const endpoint = {address:address(prefix,host),port:servicePort}
        const record = Object.freeze({host, name, type, typeId:hex(schema.typeId(type)), address:endpoint.address})
        const provider = await createProvider({schema, local:endpoint, resources:[type], codec,
            authorize, disclose, invoke,
            streamsFor: ctx => ctx.principal === id ? localProvider : routes.get(namespace(ctx.from.address))?.streams,
            send})
        if (services.has(host) || services.size >= 64 ||
            JSON.stringify([...directory(),record]).length > 12000) throw Error('Registry full or duplicate')
        services.set(host,{record,provider})
        revision++
        changed()
        return record
    }

    const localCaller = createSession({schema,peer:id,codec,send:b => localProvider.receive(b)})
    const localProvider = createSession({schema,peer:id,codec,send:b => localCaller.receive(b)})
    const loop = {id, prefix, streams:localCaller, signal:new AbortController().signal}
    function callerFor(route) {
        return createCaller({schema,local,codec,streams:route.streams,send:d => send({...d,peer:route.id})})
    }
    loop.caller = callerFor(loop)

    function install(peer, transmit) {
        if (peer.id === id || peer.prefix === prefix || routes.has(peer.prefix) ||
            [...known].some(([owner,claim]) => (owner === peer.id) !== (claim.prefix === peer.prefix)))
            throw Error('Namespace conflict or duplicate link')
        const stop = new AbortController()
        const here = {address:local.address,port:streamPort}
        const there = {address:address(peer.prefix,0),port:streamPort}
        const streams = createSession({schema,peer:peer.id,codec,limit:60000,
            send:bytes => transmit(encodeDatagram({from:here,to:there,bytes}))})
        const route = {...peer,send:transmit,streams,signal:stop.signal}
        route.caller = callerFor(route)
        routes.set(peer.prefix,route)
        if (!known.has(peer.id)) known.set(peer.id,{prefix:peer.prefix,version:-1,entries:[]})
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
            for (const service of services.values())
                if (d.to.address === service.record.address) return service.provider.receive(datagram)
        }
    }

    async function call(resource, method, args = {}, options = {}) {
        const dest = namespace(resource.address)
        const route = dest === prefix ? loop : routes.get(dest)
        if (!route || (resource.owner && route.id !== resource.owner)) throw Error('No direct route')
        if (resource.typeId !== hex(schema.typeId(resource.type))) throw Error('Unrecognized resource type')
        const op = await schema.call(resource.type, method, options.actuals)
        const signal = options.signal ? AbortSignal.any([route.signal,options.signal]) : route.signal
        return route.caller.invoke({address:resource.address,port:servicePort},op,args,
            {...options,peer:route.id,signal})
    }
    function resources() {
        return [...directory().map(r => ({...r,owner:id})), ...[...routes.values()].flatMap(route =>
            known.get(route.id).entries.map(r => ({...r,owner:route.id})))]
    }
    return {identity, prefix, publish, resources, call, directory, install, deliver, reconcile,
        get revision() { return revision }, version:owner => known.get(owner)?.version ?? -1}
}
