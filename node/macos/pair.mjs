import {X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {start} from '../src/server.js'
import {pairingWindow} from '../src/pairing.js'
import {networkOptions} from './network.mjs'
import {endpoint,generateTLS,loadProfile,saveProfile} from './profile.mjs'

const help = `npm run screen:pair -- <host>[:port] [--prepare] [--renew]
npm run screen:pair -- --status
npm run screen:pair -- --forget
Set TLS_CERT and TLS_KEY to reuse an existing certificate. The default port is 9443.`

async function describe(profile) {
    console.log('Screen origin',profile.GLOW_ORIGIN)
    console.log('Paired browser',profile.BROWSER_ID || 'none')
    const cert = new X509Certificate(await readFile(profile.TLS_CERT))
    console.log('Server certificate expires',cert.validTo)
    if (profile.caFile) {
        const ca = new X509Certificate(await readFile(profile.caFile))
        console.log('Public certificate to trust on the browser machine:',profile.caFile)
        console.log('Verify its SHA-256 fingerprint:',ca.fingerprint256)
        console.log('Transfer only glow-ca.pem. Never share server.key.')
    }
}

async function pair(args,env) {
    const saved = await loadProfile(env)
    if (args.length === 1 && args[0] === '--help') return console.log(help)
    if (args.length === 1 && args[0] === '--status')
        return saved ? describe(saved) : console.log('No saved Screen profile.')
    if (args.length === 1 && args[0] === '--forget') {
        if (!saved?.BROWSER_ID) return console.log('No paired browser.')
        delete saved.BROWSER_ID
        await saveProfile(env,saved)
        return console.log('Browser forgotten for future starts. Stop any running Screen host to end active access.')
    }
    const renew = args.includes('--renew')
    const prepare = args.includes('--prepare')
    const hosts = args.filter(arg=>arg !== '--renew' && arg !== '--prepare')
    if (hosts.length > 1 || hosts[0]?.startsWith('-')) throw Error(help)
    if (saved?.BROWSER_ID) throw Error('A browser is already paired. Use --status or --forget before replacing it.')
    const address = hosts[0] ? endpoint(hosts[0]) : saved && {HOST:saved.HOST,GLOW_ORIGIN:saved.GLOW_ORIGIN}
    if (!address) throw Error(help)
    const {TLS_CERT,TLS_KEY} = env
    let profile
    if (TLS_CERT || TLS_KEY) {
        if (!TLS_CERT || !TLS_KEY || renew) throw Error('Supply both TLS_CERT and TLS_KEY without --renew')
        profile = {...address,TLS_CERT:resolve(TLS_CERT),TLS_KEY:resolve(TLS_KEY)}
    } else if (saved && !renew && address.GLOW_ORIGIN === saved.GLOW_ORIGIN) {
        profile = saved
    } else {
        profile = {...address,...await generateTLS(env,address.HOST)}
    }
    const options = await networkOptions(profile,{enroll:true})
    if (prepare) {
        await saveProfile(env,profile)
        await describe(profile)
        return console.log('Run npm run screen:pair when the remote browser trusts the certificate.')
    }
    const pairing = pairingWindow()
    const listener = await start({...options,pairing:pairing.handle})
    const terminal = createInterface({input:process.stdin,output:process.stdout})
    const stop = new AbortController()
    const abort = ()=>stop.abort()
    const timeout = setTimeout(abort,300000)
    terminal.once('close',abort)
    terminal.once('SIGINT',abort)
    process.once('SIGTERM',abort)
    process.once('SIGINT',abort)
    try {
        await saveProfile(env,profile)
        await describe(profile)
        console.log('Open',options.origin,'in the remote browser. Only approve a code from your own browser.')
        for (let i=0;i<5;i++) {
            const answer = await terminal.question('Browser code (Ctrl+C to cancel): ',{signal:stop.signal})
            const id = pairing.approve(answer)
            if (!id) { console.log('Unknown code.'); continue }
            await saveProfile(env,{...profile,BROWSER_ID:id})
            console.log('Paired browser',id)
            console.log('Start view-only with npm run screen -- --network')
            console.log('For keyboard and mouse add --control.')
            return
        }
        throw Error('Too many incorrect codes. Restart pairing.')
    } finally {
        clearTimeout(timeout)
        process.off('SIGINT',abort)
        process.off('SIGTERM',abort)
        terminal.close()
        await listener.close()
    }
}

pair(process.argv.slice(2),process.env).catch(error=>{
    console.error(error.name === 'AbortError' ? 'Pairing cancelled or expired.' : error.message)
    process.exitCode = 1
})
