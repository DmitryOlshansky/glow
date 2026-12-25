import {spawn,execFile} from 'node:child_process'
import {createServer} from 'node:net'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from '../src/server.js'

const here = path => fileURLToPath(new URL(path,import.meta.url))
const helper = here('../.macos-build/Glow Capture.app')
const viewOnly = process.argv[2] === '--view-only'
if (process.argv.length > 3 || process.argv[2] && !viewOnly) throw Error('Expected --view-only or no arguments')
const folder = await mkdtemp('/private/tmp/glow-screen-')
const stop = Promise.withResolvers()
const sockets = [], listeners = []
let blender, app, latest, input, exited, stopping = false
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
    latest:()=>latest,
    send:viewOnly ? undefined : event => {
        if (!input || input.destroyed) return
        if (input.writableLength > 16384) return fail(Error('Input queue full'))
        input.write(JSON.stringify(event)+'\n')
    }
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
        let bytes = Buffer.alloc(0)
        socket.on('data',data=>{
            bytes = Buffer.concat([bytes,data])
            while (bytes.length >= 4) {
                const size = bytes.readUInt32BE()
                if (size < 4 || size > 1048576) return socket.destroy(Error('Invalid frame length'))
                if (bytes.length < size+4) break
                latest = bytes.subarray(4,size+4)
                bytes = bytes.subarray(size+4)
                first.resolve()
            }
        })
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
    const token = randomBytes(32).toString('hex')
    app = await start({screen:{source,token}})
    if (stopping) return app.close()
    console.log('Open the private '+(viewOnly?'view-only':'interactive')+' link in one browser tab:')
    console.log(app.origin+'/#screen='+app.node.identity.id+'.'+token)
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
await app?.close()
if (blender && !await Promise.race([exited.then(()=>true),delay(3000,false,{ref:false})])) {
    blender.kill('SIGTERM')
    if (!await Promise.race([exited.then(()=>true),delay(2000,false,{ref:false})])) blender.kill('SIGKILL')
    await exited
}
await rm(folder,{recursive:true,force:true})
