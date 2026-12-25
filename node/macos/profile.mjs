import {execFileSync} from 'node:child_process'
import {X509Certificate,randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,readFile,rename,unlink,writeFile} from 'node:fs/promises'
import {isIP} from 'node:net'
import {join,resolve} from 'node:path'
import {createSecureContext} from 'node:tls'

export const home = env=>resolve(env.GLOW_SCREEN_HOME || '.glow-screen')

export async function loadProfile(env) {
    try { return JSON.parse(await readFile(join(home(env),'profile.json'),'utf8')) }
    catch (error) {
        if (error.code !== 'ENOENT') throw error
    }
}

export async function saveProfile(env,profile) {
    const dir = home(env)
    await mkdir(dir,{recursive:true,mode:0o700})
    const temp = join(dir,randomUUID()+'.tmp')
    await writeFile(temp,JSON.stringify(profile,null,2)+'\n',{mode:0o600,flag:'wx'})
    await rename(temp,join(dir,'profile.json'))
}

export function endpoint(address) {
    if (!address || !/^[a-zA-Z0-9.-]+(:[0-9]+)?$/.test(address))
        throw Error('Expected a DNS name or IPv4 address with an optional port')
    const url = new URL('https://'+(address.includes(':') ? address : address+':9443'))
    if (url.hostname === '0.0.0.0' || url.hostname.length > 253 || url.port === '0' ||
        url.hostname.split('.').some(s=>!s || s.length > 63 || s.startsWith('-') || s.endsWith('-')))
        throw Error('Use a specific reachable host name or address')
    return {HOST:url.hostname,GLOW_ORIGIN:url.origin}
}

export function validateCertificate(tls,origin) {
    createSecureContext(tls)
    const cert = new X509Certificate(tls.cert)
    const host = new URL(origin).hostname.replace(/^\[|\]$/g,'')
    if (!(isIP(host) ? cert.checkIP(host) : cert.checkHost(host)))
        throw Error('TLS certificate does not cover '+host)
    if (Date.now() < Date.parse(cert.validFrom) || Date.now() >= Date.parse(cert.validTo))
        throw Error('TLS certificate is outside its validity period. Renew before starting Screen.')
    return cert
}

// Issue one leaf and discard the temporary signing key. Only the public
// certificate of this dedicated issuer ever needs to leave the host.
export async function generateTLS(env,hostname) {
    const root = home(env)
    await mkdir(root,{recursive:true,mode:0o700})
    const dir = await mkdtemp(join(root,'tls-'))
    const run = (...args)=>execFileSync('openssl',args,{cwd:dir,stdio:['ignore','ignore','pipe']})
    const issuer = join(dir,'issuer.key')
    const san = (isIP(hostname) ? 'IP:' : 'DNS:')+hostname
    await writeFile(join(dir,'issuer.cnf'),`[req]
distinguished_name = dn
prompt = no
x509_extensions = issuer
[dn]
CN = Glow Screen ${randomUUID()}
[issuer]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
`)
    await writeFile(join(dir,'server.cnf'),`basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${san}
`)
    try {
        run('req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','365',
            '-config','issuer.cnf','-keyout','issuer.key','-out','glow-ca.pem')
        run('req','-newkey','rsa:2048','-nodes','-subj','/CN=Glow Screen',
            '-keyout','server.key','-out','server.csr')
        run('x509','-req','-in','server.csr','-CA','glow-ca.pem','-CAkey','issuer.key',
            '-CAcreateserial','-days','180','-sha256','-extfile','server.cnf','-out','server.pem')
    } finally {
        await unlink(issuer).catch(error=>{ if (error.code !== 'ENOENT') throw error })
    }
    return {TLS_CERT:join(dir,'server.pem'),TLS_KEY:join(dir,'server.key'),caFile:join(dir,'glow-ca.pem')}
}
