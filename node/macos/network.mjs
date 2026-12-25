import {resolve} from 'node:path'
import {readFile} from 'node:fs/promises'
import {loadProfile,validateCertificate} from './profile.mjs'
import {ownerId} from '../src/registry.js'
import {validateOrigin,validatePeer} from '../src/peers.js'

export const screenKey = env => env.GLOW_KEY || '.glow-screen-key.json'

// Only the dedicated launcher can supply a live capture source. Never spread a
// generic server config into the Screen listener or inherit its admin token.
export async function networkOptions(env,{enroll = false} = {}) {
    if (!env.BROWSER_ID && !enroll) {
        const profile = await loadProfile(env)
        if (profile && (!env.HOST || env.HOST === profile.HOST) &&
            (!env.GLOW_ORIGIN || env.GLOW_ORIGIN === profile.GLOW_ORIGIN) &&
            (!env.TLS_CERT || resolve(env.TLS_CERT) === profile.TLS_CERT) &&
            (!env.TLS_KEY || resolve(env.TLS_KEY) === profile.TLS_KEY)) {
            const {HOST,GLOW_ORIGIN,TLS_CERT,TLS_KEY,BROWSER_ID} = profile
            env = {...env,HOST,GLOW_ORIGIN,TLS_CERT,TLS_KEY,BROWSER_ID}
        }
    }
    const {TLS_CERT,TLS_KEY,GLOW_ORIGIN:origin,HOST:host,PORT,BROWSER_ID:allowed,GLOW_CONFIG} = env
    if (!TLS_CERT || !TLS_KEY || !origin || !host)
        throw Error('Set HOST, GLOW_ORIGIN, TLS_CERT and TLS_KEY or run npm run screen:pair -- <host>')
    validateOrigin(origin)
    if (!origin.startsWith('https://')) throw Error('Screen requires an HTTPS origin')
    const port = Number(PORT ?? (new URL(origin).port || 443))
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid Screen port')
    const tls = {cert:await readFile(TLS_CERT),key:await readFile(TLS_KEY),minVersion:'TLSv1.3'}
    validateCertificate(tls,origin)
    if (enroll) return {host,origin,port,tls,browser:false}
    if (!ownerId(allowed)) throw Error('Set BROWSER_ID to the public NodeId from the authorized browser')
    const config = GLOW_CONFIG ? JSON.parse(await readFile(GLOW_CONFIG,'utf8')) : {}
    for (const name of Object.keys(config))
        if (!['prefix','peers','browserOrigins'].includes(name)) throw Error('Unexpected Screen setting: '+name)
    const {prefix='fd00:30::/64',peers=[],browserOrigins=[]} = config
    for (const peer of peers) {
        validatePeer(peer)
        if (peer.caFile) peer.ca = await readFile(peer.caFile)
    }
    for (const source of browserOrigins) validateOrigin(source)
    return {host,origin,port,tls,allowed,keyFile:screenKey(env),prefix,peers,browserOrigins}
}
