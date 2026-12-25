import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

const profile = 'glow.jpeg.v1'
const chunkSize = 56000
const ended = handle => ['aborted','completed'].includes(handle.state)
const key = bytes => Buffer.from(bytes).toString('hex')

// Input positions use normalized top-left workspace coordinates. The adapter
// owns the conversion to Blender pixels. Only one button can be held.
export function pointerState(revision,send) {
    let sequence = 0n, held, last
    function release() {
        if (held === undefined) return
        const button = held
        held = undefined
        send({tag:2,x:last.x,y:last.y,button,down:false})
    }
    function accept(message) {
        const {tag,value:v} = message.event
        if (message.revision !== revision || message.sequence !== ++sequence)
            throw Error('Stale pointer event')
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
        send({tag,...v})
    }
    return {accept,release}
}

export async function publishScreen(node,source,permitted) {
    const geometry = {revision:1n,width:1100,height:700,logicalWidth:1100,logicalHeight:700}
    const info = {title:'Blender',geometry,profile,maxFps:15,pointer:!!source.send}
    const sessions = new Map(), watches = new Set()
    let control, closed = false
    function revoke(s) {
        if (control !== s) return
        control = undefined
        clearInterval(s.watchdog)
        s.input.cancel()
        s.pointer.release()
    }
    function end(s) {
        if (!s || !sessions.delete(key(s.id))) return
        revoke(s)
        s.video.reset()
    }
    async function present(s,fps) {
        let n = 0n, previous, sentAt = 0
        const start = performance.now()
        while (!ended(s.video)) {
            const jpeg = source.latest()
            if (jpeg && (jpeg !== previous || performance.now()-sentAt >= 2000)) {
                if (!jpeg.length || jpeg.length > 1048576) throw Error('Frame size')
                previous = jpeg
                sentAt = performance.now()
                const frame = ++n, timestampUs = BigInt(Math.floor((sentAt-start)*1000))
                const count = Math.ceil(jpeg.length/chunkSize)
                for (let index=0; index<count; index++)
                    await s.video.write({revision:geometry.revision,frame,timestampUs,index,count,
                        data:jpeg.subarray(index*chunkSize,(index+1)*chunkSize)})
            }
            await delay(1000/fps)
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
        if (closed || !permitted(ctx)) return false
        const s = args.session && sessions.get(key(args.session))
        switch (op.method.name) {
            case 'GetInfo': return true
            case 'Watch': return watches.size < 4
            case 'Present': return args.profile === profile && args.fps >= 1 && args.fps <= info.maxFps && sessions.size < 4
            case 'EndPresentation': return !s || s.owner === ctx.principal
            case 'ConnectInput': return info.pointer && !control && s?.owner === ctx.principal && !s.input
            default: return false
        }
    }
    const resource = await node.publish({name:info.title,type:'Screen',disclose:permitted,authorize,
        invoke(op,args,ctx) {
            if (!authorize(op,args,ctx)) throw Error('Session unavailable')
            switch (op.method.name) {
                case 'GetInfo': return info
                case 'Watch': {
                    const {local,transfer} = ctx.streams.offer('Reader[ScreenInfo]')
                    watches.add(local)
                    async function watch() {
                        while (!closed && !ended(local)) {
                            await local.write(info)
                            await delay(1000)
                        }
                    }
                    watch().catch(()=>local.reset()).finally(()=>watches.delete(local))
                    return transfer
                }
                case 'Present': {
                    const {local,transfer} = ctx.streams.offer('Reader[VideoChunk]')
                    const s = {id:randomBytes(16),owner:ctx.principal,streams:ctx.streams,video:local}
                    sessions.set(key(s.id),s)
                    present(s,args.fps).catch(()=>{}).finally(()=>end(s))
                    return {session:s.id,geometry,video:transfer}
                }
                case 'ConnectInput': {
                    const s = sessions.get(key(args.session))
                    if (s.streams !== ctx.streams || ended(s.video)) throw Error('Link changed')
                    const {local,transfer} = ctx.streams.offer('Writer[UIEvent]')
                    control = s
                    s.input = local
                    s.pointer = pointerState(geometry.revision,source.send)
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
