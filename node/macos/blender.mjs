import {measure,rotationDelta} from './results.mjs'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,readFile,writeFile,rm,stat,rename} from 'node:fs/promises'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const here = path => fileURLToPath(new URL(path,import.meta.url))
const helper = here('../.macos-build/Glow Mouse.app')
const scene = join(helper,'Contents/Resources/scene.py')
const blender = '/Applications/Blender.app/Contents/MacOS/Blender'
const [mode = '--check', ...extra] = process.argv.slice(2)
const live = mode === '--live'
const simulate = mode === '--simulate'

async function feed(folder,baseline,sample) {
    const x = Math.round(baseline.x), y = Math.round(baseline.y)
    const request = join(folder,'next-event')
    async function send(kind,value,dx=0,dy=0) {
        const temp = join(folder,'writing')
        await writeFile(temp,[kind,value,x+dx,y-dy].join(' '))
        await rename(temp,request)
        for (let i=0;i<60;i++) {
            await delay(15)
            if (!await stat(request).catch(() => null)) return
            await sample()
        }
        throw Error('Blender did not acknowledge '+kind)
    }
    await send('MOUSEMOVE','NOTHING')
    await delay(120)
    await send('LEFTMOUSE','PRESS')
    await delay(60)
    await send('LEFTMOUSE','RELEASE')
    await delay(450)
    await send('MIDDLEMOUSE','PRESS')
    for (let i=1;i<=16;i++) await send('MOUSEMOVE','NOTHING',i*10,i*4)
    await send('MIDDLEMOUSE','RELEASE',160,64)
    await delay(450)
    const released = await sample()
    await send('MOUSEMOVE','NOTHING')
    await delay(250)
    const moved = await sample()
    const drift = rotationDelta(released,moved)
    console.log('Rotation after release and pointer return (degrees)',drift)
    if (moved.elapsed <= released.elapsed || !(drift < 0.1)) throw Error('Orbit release unconfirmed')
    await send('WHEELUPMOUSE','PRESS')
}

async function adapter(action, target = {}) {
    const io = await mkdtemp(join(tmpdir(),'glow-io-'))
    try {
        const input = join(io,'in'), output = join(io,'out'), errors = join(io,'err')
        await writeFile(input,JSON.stringify({...target,launcher:process.pid}))
        await writeFile(output,'')
        await writeFile(errors,'')
        await promisify(execFile)('/usr/bin/open',['-n','-g','-W','--stdin',input,
            '--stdout',output,'--stderr',errors,helper,'--args',action],{timeout:10000}).catch(error => {
            // A short-lived preflight can finish before open registers its exit observer.
            if (!error.stderr?.includes('kevent() failed: No such process')) throw error
        })
        const error = (await readFile(errors,'utf8')).trim()
        const lines = (await readFile(output,'utf8')).trim()
        if (!lines) throw Error(error || 'No adapter response')
        const reports = lines.split('\n').map(line => JSON.parse(line))
        if (action !== '--check') for (const report of reports) console.log(report)
        const last = reports.at(-1)
        if (action === '--inspect' && !last.inspected || action === '--live' && !last.posted)
            throw Error(error || 'Adapter stopped')
        return last
    } finally {
        await rm(io,{recursive:true,force:true})
    }
}

async function preflight() {
    const modified = await stat(join(helper,'Contents/MacOS/glow-mouse')).catch(() => null)
    if (!modified || modified.mtimeMs < Math.max((await stat(here('Mouse.swift'))).mtimeMs,
        (await stat(here('scene.py'))).mtimeMs))
        throw Error('Run npm run blender:build first')
    const access = await adapter('--check')
    console.log('Event posting permitted:',access.post)
    if (live && !access.post) throw Error('Accessibility approval required for '+helper)
}

async function experiment() {
    if (process.platform !== 'darwin' || !['--check','--inspect','--live','--simulate'].includes(mode) || extra.length)
        throw Error('Run on macOS with --check, --inspect, --live or --simulate')
    if (!simulate) await preflight()
    if (mode === '--check') return
    const folder = await mkdtemp(join(tmpdir(),'glow-blender-'))
    const child = spawn(blender,['--factory-startup','--disable-autoexec','--window-geometry',
        '40','60','1100','700',...(simulate ? ['--enable-event-simulate'] : []),'--python-exit-code','1','--python',simulate ? here('simulate.py') : scene,'--',folder],{
        cwd:folder, stdio:['ignore','inherit','inherit'],
        env:{...process.env,TMPDIR:folder,TEMP:folder,TMP:folder,BLENDER_USER_RESOURCES:folder,BLENDER_USER_CONFIG:join(folder,'config')}
    })
    let stopped = false
    const interrupt = () => { stopped = true }
    process.on('SIGINT',interrupt)
    process.on('SIGTERM',interrupt)
    const exited = once(child,'close').catch(error => { console.error(error.message) })
    async function sample() {
        if (stopped || child.exitCode !== null || child.signalCode) throw Error('Experiment interrupted or Blender exited')
        try {
            const state = JSON.parse(await readFile(join(folder,'state.json'),'utf8'))
            if (state.pid !== child.pid) throw Error('PID mismatch')
            return state
        } catch (error) {
            if (error.code !== 'ENOENT') throw error
        }
    }
    try {
        await once(child,'spawn')
        console.log('Disposable Blender PID',child.pid,'— keep it in front and leave the mouse still.')
        const deadline = performance.now()+20000
        let baseline
        while (performance.now() < deadline) {
            await delay(150)
            baseline = await sample()
            if (baseline?.elapsed >= 2) break
        }
        if (!baseline || baseline.elapsed < 2 || baseline.selected) throw Error('No clean Blender baseline')
        console.log('Workspace',baseline.width,baseline.height,'cube center',baseline.x,baseline.y)
        if (simulate) await feed(folder,baseline,sample)
        else await adapter(mode,baseline)
        if (!live && !simulate) return
        await delay(750)
        const after = await sample()
        console.log('Blender mouse events',after.events.slice(baseline.events.length))
        const result = measure(baseline,after)
        console.log(result)
        if (!result.passed)
            throw Error('Blender did not confirm every gesture')
    } finally {
        process.off('SIGINT',interrupt)
        process.off('SIGTERM',interrupt)
        await writeFile(join(folder,'stop'),'')
        if (await Promise.race([exited.then(()=>true),delay(3000,false,{ref:false})]) === false) {
            child.kill('SIGTERM')
            if (await Promise.race([exited.then(()=>true),delay(3000,false,{ref:false})]) === false) {
                child.kill('SIGKILL')
                await exited
            }
        }
        await rm(folder,{recursive:true,force:true})
    }
}
experiment().catch(error => { console.error(error.message); process.exitCode = 1 })
