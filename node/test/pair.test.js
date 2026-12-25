import {it} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,existsSync,rmSync,statSync} from 'node:fs'
import {createServer} from 'node:net'
import {request} from 'node:https'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {identity} from '../src/link.js'
import {pairingWindow} from '../src/pairing.js'
import {endpoint,loadProfile,validateCertificate} from '../macos/profile.mjs'
import {networkOptions} from '../macos/network.mjs'
import {start} from '../src/server.js'

const script = fileURLToPath(new URL('../macos/pair.mjs',import.meta.url))
const origin = 'https://localhost:9443'
async function sign({id,keys},challenge,site=origin) {
    const data = Buffer.from(JSON.stringify(['glow.screen.pair.v1',site,challenge,id]))
    const proof = await crypto.subtle.sign('Ed25519',keys.privateKey,data)
    return {'glow-node':id,'glow-proof':Buffer.from(proof).toString('hex')}
}

it('limits pairing to valid, unexpired browser proofs and local one-time approval',async ()=>{
    let time = 0
    const pairing = pairingWindow(()=>time)
    async function call(method,headers={}) {
        const res = {writeHead(status){this.status=status},end(body){if(body)this.body=JSON.parse(body)}}
        await pairing.handle({method,headers:{origin,...headers}},res,origin)
        return res
    }
    const a = await identity(), b = await identity()
    const {challenge} = (await call('GET')).body
    const signed = await sign(a,challenge)
    assert.equal((await call('POST',{...signed,origin:'https://other.example'})).status,403)
    assert.equal((await call('POST',{...signed,'glow-node':b.id})).status,403)
    assert.equal((await call('POST',await sign(a,'old'))).status,403)
    const {code} = (await call('POST',signed)).body
    assert.match(code,/^[0-9]{8}$/)
    assert.equal((await call('POST',signed)).body.code,code)
    assert.notEqual((await call('POST',await sign(b,challenge))).body.code,code)
    assert.equal(pairing.approve('unknown'),undefined)
    assert.equal(pairing.approve(code),a.id)
    assert.throws(()=>pairing.approve(code),/closed/)
    assert.equal((await call('POST',signed)).status,410)
    const expired = pairingWindow(()=>time)
    time = 300000
    assert.throws(()=>expired.approve(code),/closed/)
    await assert.rejects(start({browser:false,pairing:pairing.handle}),/isolated HTTPS/)
})

it('validates dedicated endpoints and defaults to port 9443',()=>{
    assert.deepEqual(endpoint('mac.local'),{HOST:'mac.local',GLOW_ORIGIN:'https://mac.local:9443'})
    assert.equal(endpoint('127.0.0.1:443').GLOW_ORIGIN,'https://127.0.0.1')
    for (const host of ['0.0.0.0','*','example.org/path','x\nDNS:test','0.0.0.0:0','@mac','a:65536'])
        assert.throws(()=>endpoint(host))
})

it('pairs over trusted generated TLS, reloads the pin and forgets without changing system trust',{timeout:15000},async t=>{
    const dir = mkdtempSync(join(tmpdir(),'glow-pair-'))
    const env = {PATH:process.env.PATH,GLOW_SCREEN_HOME:dir,GLOW_KEY:join(dir,'node-key')}
    const socket = createServer().listen(0,'127.0.0.1')
    await once(socket,'listening')
    const address = '127.0.0.1:'+socket.address().port
    await new Promise(resolve=>socket.close(resolve))
    const cli = flag=>execFileSync(process.execPath,[script,flag],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']})
    execFileSync(process.execPath,[script,address,'--prepare'],{env,stdio:'pipe'})
    const prepared = await loadProfile(env)
    const child = spawn(process.execPath,[script],{env})
    const done = once(child,'close')
    t.after(async ()=>{
        if (child.exitCode === null) child.kill()
        await done
        rmSync(dir,{recursive:true,force:true})
    })
    let stdout='',stderr=''
    child.stderr.on('data',data=>stderr+=data)
    const ready = Promise.withResolvers()
    child.stdout.on('data',data=>{
        stdout+=data
        if (stdout.includes('Browser code')) ready.resolve()
    })
    await Promise.race([ready.promise,done.then(()=>{throw Error(stderr)})])
    const profile = await loadProfile(env)
    assert.deepEqual(profile,prepared)
    const ca = readFileSync(profile.caFile)
    const site = 'https://'+address
    assert.equal(existsSync(join(dirname(profile.caFile),'issuer.key')),false)
    assert.equal(statSync(join(dir,'profile.json')).mode & 0o077,0)
    await assert.rejects(networkOptions(env),/BROWSER_ID/)
    function get(path,headers) {
        return new Promise((resolve,reject)=>{
            request(site+path,{ca,method:headers?'POST':'GET',headers:{origin:site,...headers}},res=>{
                let body=''
                res.on('data',data=>body+=data)
                res.on('end',()=>resolve({status:res.statusCode,body}))
            }).on('error',reject).end()
        })
    }
    assert.match((await get('/')).body,/Pair this browser/)
    for (const path of ['/pair.js','/identity.js','/node/src/link.js']) assert.equal((await get(path)).status,200)
    const browser = await identity()
    const {challenge} = JSON.parse((await get('/pair')).body)
    const headers = await sign(browser,challenge,site)
    assert.equal((await get('/admit',headers)).status,403)
    const {code} = JSON.parse((await get('/pair',headers)).body)
    assert.ok(!stdout.includes(code))
    child.stdin.write(code.slice(0,4)+' '+code.slice(4)+'\n')
    assert.equal((await done)[0],0,stderr)
    const options = await networkOptions(env)
    assert.equal(options.allowed,browser.id)
    assert.equal(options.origin,site)
    assert.throws(()=>validateCertificate(options.tls,'https://another.example'),/does not cover/)
    const host = await start({...options,screen:{network:true,source:{latest:()=>null},access:'view'}})
    try {
        assert.equal((await get('/pair')).status,404)
        assert.equal((await get('/admit',{'glow-node':browser.id})).status,200)
        assert.equal((await get('/admit',{'glow-node':(await identity()).id})).status,403)
    } finally { await host.close() }
    assert.match(cli('--status'),new RegExp(browser.id))
    assert.throws(()=>cli(address),/already paired/)
    cli('--forget')
    await assert.rejects(networkOptions(env),/BROWSER_ID/)
    assert.equal((await loadProfile(env)).caFile,profile.caFile)
})
