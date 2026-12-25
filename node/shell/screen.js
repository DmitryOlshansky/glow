const el = id => document.getElementById(id)
const profile = 'glow.jpeg.v1'

export function position(rect,x,y) {
    return {x:Math.min(0.999999,Math.max(0,(x-rect.left)/rect.width)),
        y:Math.min(0.999999,Math.max(0,(y-rect.top)/rect.height))}
}

export async function* frames(reader,geometry) {
    let parts = [], size = 0, current, previous = 0n
    for await (const chunk of reader) {
        if (chunk.index === 0) current = chunk
        if (!current || chunk.frame <= previous || chunk.frame !== current.frame ||
            chunk.revision !== geometry.revision || chunk.count !== current.count ||
            chunk.count < 1 || chunk.count > 19 || chunk.index !== parts.length ||
            !chunk.data.length || chunk.data.length > 56000 || (size += chunk.data.length) > 1048576)
            throw Error('Invalid video chunk')
        parts.push(chunk.data)
        if (parts.length === current.count) {
            previous = current.frame
            yield new Blob(parts,{type:'image/jpeg'})
            parts = []
            size = 0
        }
    }
    if (parts.length) throw Error('Incomplete video frame')
}

export function screenView(node,resource) {
    const canvas = el('viewport'), ctx = canvas.getContext('2d')
    const status = el('screenStatus'), control = el('control'), orbit = el('orbit')
    const lifetime = new AbortController()
    const {signal} = lifetime
    const on = (target,name,fn) => target.addEventListener(name,fn,{signal,passive:false})
    let session, reader, writer, sequence = 0n, busy = false, drag, timer, stopped = false
    const queue = []
    function stop(reason) {
        if (stopped) return
        stopped = true
        lifetime.abort()
        clearInterval(timer)
        queue.length = 0
        writer?.reset()
        reader?.cancel()
        if (session) node.call(resource,'EndPresentation',{session}).catch(()=>{})
        ctx.clearRect(0,0,canvas.width,canvas.height)
        control.disabled = orbit.disabled = true
        status.textContent = reason || 'Disconnected'
        el('resume').hidden = false
    }
    const fail = error => stop(error.message || 'Screen unavailable')
    async function flush() {
        busy = true
        try {
            while (queue.length && !stopped) {
                const event = queue.shift()
                await writer.write({sequence:++sequence,revision:1n,event})
            }
        } catch (error) { fail(error) }
        finally { busy = false }
    }
    function send(tag,value) {
        if (!writer || stopped) return
        if (tag === 1 && queue.at(-1)?.tag === 1) queue.pop()
        if (queue.length >= 64) return stop('Input queue full')
        queue.push({tag,value})
        if (!busy) flush()
    }
    function focusLost() {
        drag = undefined
        send(4,{focused:false})
    }
    const point = e => position(canvas.getBoundingClientRect(),e.clientX,e.clientY)
    on(canvas,'contextmenu',e=>e.preventDefault())
    on(canvas,'auxclick',e=>e.preventDefault())
    on(canvas,'pointerdown',e=>{
        if (!writer || drag || e.button < 0 || e.button > 2) return
        e.preventDefault()
        canvas.setPointerCapture(e.pointerId)
        const button = e.button === 0 && orbit.getAttribute('aria-pressed') === 'true' ? 1 : e.button
        drag = {id:e.pointerId,button}
        send(2,{...point(e),button,down:true})
    })
    on(canvas,'pointermove',e=>{
        if (drag && drag.id !== e.pointerId) return
        send(1,point(e))
    })
    on(canvas,'pointerup',e=>{
        if (drag?.id !== e.pointerId) return
        send(2,{...point(e),button:drag.button,down:false})
        drag = undefined
    })
    on(canvas,'lostpointercapture',()=>{ if (drag) focusLost() })
    on(canvas,'pointercancel',focusLost)
    on(window,'blur',focusLost)
    on(window,'pagehide',()=>stop())
    on(canvas,'wheel',e=>{
        if (!writer || !e.deltaY) return
        e.preventDefault()
        send(3,{...point(e),dx:0,dy:Math.sign(e.deltaY)})
    })
    on(orbit,'click',()=>orbit.setAttribute('aria-pressed',String(orbit.getAttribute('aria-pressed') !== 'true')))
    on(control,'click',async ()=>{
        if (writer) return stop('Control released')
        control.disabled = true
        try {
            writer = await node.call(resource,'ConnectInput',{session},{signal})
            if (stopped) return writer.reset()
            timer = setInterval(()=>send(4,{focused:document.hasFocus()}),1000)
            control.textContent = 'End session'
            control.disabled = orbit.disabled = false
            status.textContent = 'Controlling Blender'
        } catch (error) { fail(error) }
    })
    async function open() {
        status.textContent = 'Connecting to Blender…'
        control.textContent = 'Take control'
        control.disabled = orbit.disabled = true
        orbit.setAttribute('aria-pressed','false')
        el('resume').hidden = true
        const info = await node.call(resource,'GetInfo',{},{signal})
        if (info.profile !== profile) throw Error('Unsupported screen profile')
        const presentation = await node.call(resource,'Present',{profile,fps:15},{signal})
        session = presentation.session
        reader = presentation.video
        if (stopped) return reader.cancel()
        const g = presentation.geometry
        if (g.width !== 1100 || g.height !== 700 || g.revision !== 1n) throw Error('Unsupported screen geometry')
        let count = 0
        for await (const blob of frames(reader,g)) {
            const image = await createImageBitmap(blob)
            try {
                if (stopped) return
                if (image.width !== g.width || image.height !== g.height) throw Error('Frame size changed')
                ctx.drawImage(image,0,0)
            } finally { image.close() }
            if (!count++) {
                status.textContent = 'Viewing Blender'
                control.disabled = !info.pointer
            }
        }
        stop('Screen closed')
    }
    open().catch(fail)
    return stop
}
