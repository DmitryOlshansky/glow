import {spawn,execFile} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {videoModes} from '../src/screen.js'
import {start,serverIdentity} from '../src/server.js'
import {networkOptions,screenKey} from './network.mjs'

const here = path => fileURLToPath(new URL(path,import.meta.url))
const helper = here('../.macos-build/Glow Capture.app')
const flags = process.argv.slice(2)
if (flags.length === 1 && flags[0] === '--identity') {
    console.log((await serverIdentity(screenKey(process.env))).id)
    process.exit(0)
}
if (flags.length === 1 && flags[0] === '--enroll') {
    const options = await networkOptions(process.env,{enroll:true})
    const enrollment = await start(options)
    console.log('Open '+enrollment.origin+'/#identity in the remote browser. Ctrl+C ends enrollment.')
    const done = Promise.withResolvers()
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,done.resolve)
    await done.promise
    await enrollment.close()
    process.exit(0)
}
const network = flags.includes('--network')
if (flags.some(flag=>!['--view-only','--jpeg','--network','--control'].includes(flag)) ||
    (flags.includes('--control') && (!network || flags.includes('--view-only'))))
    throw Error('Use --network [--control], --view-only or --jpeg. Run --identity or --enroll separately.')
const viewOnly = network ? !flags.includes('--control') : flags.includes('--view-only')
const options = network ? await networkOptions(process.env) : {}
const folder = await mkdtemp('/private/tmp/glow-screen-')
const stop = Promise.withResolvers()
const sockets = [], listeners = []
let blender, app, input, exited, stopping = false
function fail(error) {
    stop.resolve(error)
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>stop.resolve())
async function listen(name,accept) {
    const listener = createServer(socket => {
        if (sockets.some(s => s.name === name)) return socket.destroy()
        sockets.push({name,socket})
        socket.on('error',fail)
        socket.on('close',()=>setTimeout(()=>fail(Error(name+' disconnected')),300))
        accept(socket)
    })
    listeners.push(listener)
    listener.listen(folder+'/'+name)
    await once(listener,'listening')
    listener.on('error',fail)
}
const source = {

    send:viewOnly ? undefined : event => {
        if (!input || input.destroyed) return
        if (input.writableLength > 16384) return fail(Error('Input queue full'))
        input.write(JSON.stringify(event)+'\n')
    }
}
// One command at a time, even across a disconnect/reconnect. No prefetched
// pictures or skipped references when a reader stops granting stream credit.
async function videoSource(socket) {
    const chunks = socket[Symbol.asyncIterator]()
    let buffer = Buffer.alloc(0)
    async function read(count) {
        while (buffer.length < count) {
            const {done,value} = await chunks.next()
            if (done) throw Error('Capture stopped')
            buffer = Buffer.concat([buffer,value])
        }
        const data = buffer.subarray(0,count)
        buffer = buffer.subarray(count)
        return data
    }
    const avc = (await read(1))[0] === 1 && !flags.includes('--jpeg')
    let tail = Promise.resolve()
    async function request(command) {
        for (;;) {
            if (socket.destroyed) throw Error('Video disconnected')
            socket.write(Buffer.from([command]))
            const size = (await read(4)).readUInt32BE()
            if (!size) continue
            if (size < 4 || size > 1048576) throw Error('Invalid frame length')
            const encodeUs = (await read(4)).readUInt32BE()
            return {data:await read(size),encodeUs}
        }
    }
    return {avc,adaptive:true,picture(command,width=1100) {
        const mode = videoModes.findIndex(m=>m.width === width)
        const operation = 'JKD'.indexOf(command)
        if (mode < 0 || operation < 0) throw Error('Unsupported picture request')
        const result = tail.then(()=>request(mode*3+operation))
        tail = result.then(()=>{},fail)
        return result
    }}
}
async function capture(arg) {
    const out = folder+'/out', err = folder+'/err'
    await writeFile(out,'')
    await writeFile(err,'')
    await new Promise(resolve=>execFile('/usr/bin/open',['-n','-g','-W','--stdout',out,
        '--stderr',err,helper,'--args',arg],error=>resolve(error)))
    if (arg === '--check' && (await readFile(out,'utf8')).trim() === 'allowed') return
    const reason = (await readFile(err,'utf8')).trim()
    throw Error(reason || (arg === '--check' ? 'Allow Screen Recording for '+helper : 'Capture stopped'))
}
async function launch() {
    await capture('--check')
    if (stopping) return
    const ready = Promise.withResolvers(), first = Promise.withResolvers()
    await listen('input',socket=>{
        input = socket
        createInterface({input:socket}).on('error',fail).on('line',line=>{
            console.log('Viewport',line)
            ready.resolve()
        })
    })
    if (stopping) return
    await listen('video',socket=>{
        videoSource(socket).then(async video=>{
            Object.assign(source,video)
            await source.picture(source.avc ? 'K' : 'J')
            console.log(source.avc ? 'VideoToolbox hardware H.264 ready' : 'JPEG only')
            first.resolve()
        }).catch(fail)
    })
    if (stopping) return
    // Keep terminal SIGINT in Node. Blender exits through the input socket.
    blender = spawn('/Applications/Blender.app/Contents/MacOS/Blender',[
        '--factory-startup','--disable-autoexec','--window-geometry','40','60','1100','700',
        '--enable-event-simulate','--python-exit-code','1','--python',here('screen.py'),'--',folder
    ],{detached:true,cwd:folder,stdio:['ignore','inherit','inherit'],env:{...process.env,TMPDIR:folder,TEMP:folder,
        TMP:folder,BLENDER_USER_RESOURCES:folder,BLENDER_USER_CONFIG:folder+'/config'}})
    exited = once(blender,'close').then(()=>fail(Error('Blender exited')),fail)
    await ready.promise
    if (stopping) return
    capture(String(blender.pid)).catch(fail)
    await first.promise
    if (stopping) return
    const screen = network ? {source,network:true,access:viewOnly ? 'view' : 'control',
        activity:(id,action)=>console.log('Screen client',id,action)} :
        {source,token:randomBytes(32).toString('hex')}
    app = await start({...options,screen})
    if (stopping) return app.close()
    if (network) {
        console.log('Blender Screen',app.origin,app.node.prefix,'NodeId',app.node.identity.id)
        console.log('Browser',options.allowed,screen.access)
        for (const peer of options.peers)
            console.log('Peer',peer.id,viewOnly && peer.screenAccess ? 'view' : peer.screenAccess ?? 'discovery')
    } else {
        console.log('Open the private '+(viewOnly?'view-only':'interactive')+' link in one browser tab:')
        console.log(app.origin+'/#screen='+app.node.identity.id+'.'+screen.token)
    }
    console.log('Keep this terminal open. Ctrl+C ends the disposable Blender session.')
}
const startup = setTimeout(()=>fail(Error('Timed out waiting for Blender or first frame')),30000)
launch().then(()=>clearTimeout(startup),fail)
const error = await stop.promise
stopping = true
clearTimeout(startup)
if (error) { console.error(error.message); process.exitCode = 1 }
for (const server of listeners) server.close()
for (const {socket} of sockets) socket.destroy()
await app?.close().catch(error=>{ console.error(error.message); process.exitCode = 1 })
if (blender && !await Promise.race([exited.then(()=>true),delay(3000,false,{ref:false})])) {
    blender.kill('SIGTERM')
    if (!await Promise.race([exited.then(()=>true),delay(2000,false,{ref:false})])) blender.kill('SIGKILL')
    await exited
}
await rm(folder,{recursive:true,force:true})
