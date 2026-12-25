import {blenderKey,modifierFlags} from './keys.js'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

const jpeg = 'glow.jpeg.v1', avc = 'glow.avc.annexb.v1'
export const videoModes = [
    {width:660,height:420,fps:15,bitrate:1200000},
    {width:880,height:560,fps:24,bitrate:2800000},
    {width:1100,height:700,fps:30,bitrate:5000000}
]
function modesFor(avcEnabled,limit,adaptive) {
    return (adaptive ? videoModes : videoModes.slice(-1)).map(mode=>({...mode,independent:!avcEnabled,
        fps:Math.min(limit,mode.fps,avcEnabled ? 30 : 15),bitrate:avcEnabled ? mode.bitrate : 0}))
}
const elapsed = s => BigInt(Math.floor((performance.now()-s.start)*1000))
const chunkSize = 56000
const ended = handle => ['aborted','completed'].includes(handle.state)
const key = bytes => Buffer.from(bytes).toString('hex')

// Input positions use normalized top-left workspace coordinates. The adapter
// owns the conversion to Blender pixels. Only one button can be held.
export function pointerState(revision,send) {
    let sequence = 0n, held, last = {x:0.4125,y:0.4675}
    const keys = new Set()
    function post(event) {
        const [shift,ctrl,alt,oskey] = modifierFlags(keys)
        send({...event,shift,ctrl,alt,oskey})
    }
    function keyChange(code,down,text) {
        const kind = blenderKey(code)
        if (!kind || keys.has(code) === down || (down && keys.size >= 24) ||
            typeof text !== 'string' || (text && (!down || !/^[ -~]$/.test(text))))
            throw Error('Invalid key transition')
        if (down) keys.add(code)
        else keys.delete(code)
        post({tag:5,x:last.x,y:last.y,kind,down,text})
    }
    function release() {
        if (held !== undefined) {
            post({tag:2,x:last.x,y:last.y,button:held,down:false})
            held = undefined
        }
        for (const code of [...keys].reverse()) keyChange(code,false,'')
    }
    function accept(message) {
        const {tag,value:v} = message.event
        if (message.revision !== revision || message.sequence !== ++sequence)
            throw Error('Stale input event')
        if (tag === 5) return keyChange(v.code,v.down,v.text)
        if (tag === 4) {
            if (!v.focused) release()
            return
        }
        if (![1,2,3].includes(tag) || ![v.x,v.y].every(x => Number.isFinite(x) && x >= 0 && x < 1))
            throw Error('Invalid pointer')
        if (tag === 2) {
            if (![0,1,2].includes(v.button) || (v.down ? held !== undefined : held !== v.button))
                throw Error('Invalid button transition')
            held = v.down ? v.button : undefined
        }
        if (tag === 3 && (!Number.isFinite(v.dy) || Math.abs(v.dy) !== 1 || v.dx !== 0))
            throw Error('Invalid wheel step')
        last = v
        post({tag,...v})
    }
    return {accept,release}
}

export async function publishScreen(node,source,access,activity = ()=>{}) {
    const geometry = {revision:1n,width:1100,height:700,logicalWidth:1100,logicalHeight:700}
    const info = {title:'Blender',geometry,profile:source.avc ? avc : jpeg,maxFps:source.avc ? 30 : 15,pointer:!!source.send,keyboard:!!source.send,
        modes:modesFor(source.avc,30,source.adaptive)}
    const sessions = new Map(), watches = new Set()
    let control, closed = false
    const interactive = ctx => !!source.send && access(ctx) === 'control'
    const encoderBusy = () => [...sessions.values()].some(s=>s.avc && !ended(s.video))
    function describe(ctx) {
        const input = interactive(ctx)
        const fallback = source.avc && encoderBusy()
        return {...info,pointer:input,keyboard:input,...(fallback ?
            {profile:jpeg,maxFps:15,modes:modesFor(false,15,source.adaptive)} : {})}
    }
    function revoke(s) {
        if (control !== s) return
        control = undefined
        clearInterval(s.watchdog)
        s.input.cancel()
        s.pointer.release()
        activity(s.owner,'released control')
    }
    function end(s) {
        if (!s || !sessions.delete(key(s.id))) return
        revoke(s)
        s.video.reset()
        activity(s.owner,'stopped viewing')
    }
    async function present(s) {
        let n = 0n, previous, sentAt = 0
        let lastMode
        while (!ended(s.video)) {
            const before = performance.now()
            // Snapshot before awaiting the encoder. A concurrent Configure
            // applies to the next request, never to chunks already in flight.
            const mode = s.mode
            const picture = source.picture
                ? await source.picture(s.avc ? (lastMode === mode && !mode.independent ? 'D' : 'K') : 'J',mode.width)
                : source.latest()
            const data = picture?.data ?? picture
            if (ended(s.video)) break
            if (data && (source.picture || data !== previous || performance.now()-sentAt >= 2000)) {
                if (!data.length || data.length > 1048576) throw Error('Frame size')
                lastMode = mode
                previous = data
                sentAt = performance.now()
                const frame = ++n, timestampUs = elapsed(s)
                const count = Math.ceil(data.length/chunkSize)
                for (let index=0; index<count; index++)
                    await s.video.write({revision:geometry.revision,frame,timestampUs,index,count,mode,encodeUs:picture.encodeUs ?? 0,
                        data:data.subarray(index*chunkSize,(index+1)*chunkSize)})
            }
            const remaining = 1000/mode.fps - (performance.now()-before)
            if (remaining > 0) await delay(remaining)
        }
    }
    async function consume(s) {
        let start = performance.now(), count = 0
        for await (const event of s.input) {
            if (control !== s) return
            s.seen = performance.now()
            if (s.seen-start >= 1000) { count = 0; start = s.seen }
            if (++count > 240) throw Error('Input rate exceeded')
            s.pointer.accept(event)
        }
    }
    function authorize(op,args,ctx) {
        if (closed || !['view','control'].includes(access(ctx))) return false
        const s = args.session && sessions.get(key(args.session))
        switch (op.method.name) {
            case 'GetInfo': return true
            case 'Watch': return watches.size < 4
            case 'Present':
                if (args.fps < 1 || sessions.size >= 4) return false
                if (args.profile === jpeg) return args.fps <= 15
                // The native encoder owns a single reference chain.
                return args.profile === avc && source.avc && args.fps <= 30 &&
                    !encoderBusy()
            case 'Configure':
            case 'Probe':
                return !!s && s.owner === ctx.principal && !s.streams.closed && !ended(s.video) &&
                    (op.method.name === 'Probe' || (s.avc || args.independent) && s.modes.some(m=>m.width === args.width))
            case 'EndPresentation': return !s || s.owner === ctx.principal
            case 'ConnectInput': return interactive(ctx) && !control && s?.owner === ctx.principal && !s.input
            default: return false
        }
    }
    const resource = await node.publish({name:info.title,type:'Screen',disclose:ctx=>!!access(ctx),authorize,
        invoke(op,args,ctx) {
            if (!authorize(op,args,ctx)) throw Error('Session unavailable')
            switch (op.method.name) {
                case 'GetInfo': return describe(ctx)
                case 'Watch': {
                    const {local,transfer} = ctx.streams.offer('Reader[ScreenInfo]')
                    watches.add(local)
                    async function watch() {
                        while (!closed && !ended(local)) {
                            await local.write(describe(ctx))
                            await delay(1000)
                        }
                    }
                    watch().catch(()=>local.reset()).finally(()=>watches.delete(local))
                    return transfer
                }
                case 'Present': {
                    const {local,transfer} = ctx.streams.offer('Reader[VideoChunk]')
                    const s = {avc:args.profile === avc,id:randomBytes(16),owner:ctx.principal,streams:ctx.streams,video:local}
                    s.start = performance.now()
                    s.modes = modesFor(s.avc,args.fps,source.adaptive)
                    s.mode = s.modes.at(-1)
                    sessions.set(key(s.id),s)
                    activity(s.owner,'started viewing')
                    present(s).catch(()=>{}).finally(()=>end(s))
                    return {session:s.id,geometry,video:transfer}
                }
                case 'Probe': return elapsed(sessions.get(key(args.session)))
                case 'Configure': {
                    const s = sessions.get(key(args.session))
                    const mode = s.modes.find(m=>m.width === args.width)
                    // Some decoders buffer inter frames even with reordering disabled.
                    s.mode = args.independent && s.avc
                        ? {...mode,independent:true,fps:Math.min(15,mode.fps),bitrate:0} : mode
                    return s.mode
                }
                case 'ConnectInput': {
                    const s = sessions.get(key(args.session))
                    if (s.streams !== ctx.streams || ended(s.video)) throw Error('Link changed')
                    const {local,transfer} = ctx.streams.offer('Writer[UIEvent]')
                    control = s
                    s.input = local
                    s.pointer = pointerState(geometry.revision,source.send)
                    activity(s.owner,'took control')
                    s.seen = performance.now()
                    s.watchdog = setInterval(()=>{
                        if (performance.now()-s.seen > 5000) revoke(s)
                    },500)
                    consume(s).catch(()=>{}).finally(()=>revoke(s))
                    return transfer
                }
                case 'EndPresentation': end(sessions.get(key(args.session))); return
            }
        }
    })
    return {resource,close() {
        if (closed) return
        closed = true
        for (const s of sessions.values()) end(s)
        for (const handle of watches) handle.reset()
        node.remove(resource.host)
    }}
}
