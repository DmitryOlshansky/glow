import {keyboard} from '../src/keys.js'
import {adaptation,telemetry} from './quality.js'
const el = id => document.getElementById(id)
const jpeg = 'glow.jpeg.v1', avc = 'glow.avc.annexb.v1'
const config = {codec:'avc1.4d001f',codedWidth:1100,codedHeight:700,
    optimizeForLatency:true,hardwareAcceleration:'prefer-hardware'}

export async function videoProfile(info,Decoder = globalThis.VideoDecoder) {
    if (info.profile === jpeg) return jpeg
    if (info.profile !== avc) throw Error('Unsupported screen profile')
    try {
        if ((await Decoder?.isConfigSupported(config))?.supported) return avc
    } catch { /* Older WebCodecs implementations can reject the configuration. */ }
    return jpeg
}

// This profile uses four-byte Annex B start codes and inline SPS/PPS at IDRs.
export function pictureType(bytes) {
    let sps = false, pps = false
    for (let i=0;i+4<bytes.length;i++) {
        if (bytes[i] || bytes[i+1] || bytes[i+2] || bytes[i+3] !== 1) continue
        i += 4
        switch (bytes[i]&31) {
            case 7: sps = true; break
            case 8: pps = true; break
            case 5:
                if (!sps || !pps) throw Error('Missing AVC parameter sets')
                return 'key'
            case 1: return 'delta'
        }
    }
    throw Error('Missing AVC picture')
}

export function position(rect,x,y) {
    return {x:Math.min(0.999999,Math.max(0,(x-rect.left)/rect.width)),
        y:Math.min(0.999999,Math.max(0,(y-rect.top)/rect.height))}
}

export async function* frames(reader,geometry,profile = jpeg,received) {
    let parts = [], size = 0, current, previous = 0n
    for await (const chunk of reader) {
        if (chunk.index === 0) current = chunk
        if (!current || chunk.frame <= previous || chunk.frame !== current.frame || chunk.timestampUs !== current.timestampUs ||
            chunk.mode?.width !== current.mode?.width || chunk.mode?.height !== current.mode?.height ||
            chunk.mode?.independent !== current.mode?.independent || chunk.mode?.fps !== current.mode?.fps || chunk.encodeUs !== current.encodeUs ||
            chunk.revision !== geometry.revision || chunk.count !== current.count ||
            chunk.count < 1 || chunk.count > 19 || chunk.index !== parts.length ||
            !chunk.data.length || chunk.data.length > 56000 || (size += chunk.data.length) > 1048576)
            throw Error('Invalid video chunk')
        parts.push(chunk.data)
        if (parts.length === current.count) {
            if (profile === avc && current.frame !== previous+1n) throw Error('Missing AVC reference')
            previous = current.frame
            received?.({mode:current.mode,timestampUs:current.timestampUs,encodeUs:current.encodeUs,
                bytes:size,received:performance.now()})
            if (profile === avc) {
                const data = new Uint8Array(size)
                let offset = 0
                for (const part of parts) {
                    data.set(part,offset)
                    offset += part.length
                }
                yield {data,type:pictureType(data),timestamp:Number(current.timestampUs)}
            } else yield new Blob(parts,{type:'image/jpeg'})
            parts = []
            size = 0
        }
    }
    if (parts.length) throw Error('Incomplete video frame')
}

function waitForDecoder(decoder,signal) {
    return new Promise((resolve,reject)=>{
        const timeout = setTimeout(()=>finish(Error('Video decoder stalled')),1500)
        const ready = () => finish()
        function finish(error) {
            clearTimeout(timeout)
            decoder.removeEventListener('dequeue',ready)
            signal.removeEventListener('abort',ready)
            if (error) reject(error)
            else resolve()
        }
        decoder.addEventListener('dequeue',ready)
        signal.addEventListener('abort',ready)
    })
}

export function screenView(node,resource) {
    const canvas = el('viewport'), ctx = canvas.getContext('2d')
    const status = el('screenStatus'), control = el('control')
    const navigation = [...el('navigation').querySelectorAll('button')]
    const keys = keyboard(send)
    let tool, canType = false
    function controls(enabled) {
        for (const button of navigation) button.disabled = !enabled
        canvas.tabIndex = enabled && canType ? 0 : -1
        el('keyboardHelp').hidden = !enabled || !canType
    }
    function selectTool(id) {
        tool = id
        for (const button of navigation) button.setAttribute('aria-pressed',String(button.id === id))
    }
    const lifetime = new AbortController()
    const {signal} = lifetime
    const on = (target,name,fn) => target.addEventListener(name,fn,{signal,passive:false})
    const quality = el('quality'), metrics = el('metrics')
    quality.replaceChildren(new Option('Auto','auto'))
    quality.disabled = true
    metrics.textContent = ''
    let decoder, firstFrameTimeout, codec, reporting
    let session, reader, writer, sequence = 0n, busy = false, drag, timer, stopped = false
    const queue = []
    function stop(reason) {
        if (stopped) return
        stopped = true
        lifetime.abort()
        clearTimeout(firstFrameTimeout)
        if (decoder && decoder.state !== 'closed') decoder.close()
        clearInterval(timer)
        clearInterval(reporting)
        quality.disabled = true
        metrics.textContent = ''
        queue.length = 0
        writer?.reset()
        reader?.cancel()
        if (session) node.call(resource,'EndPresentation',{session}).catch(()=>{})
        ctx.clearRect(0,0,canvas.width,canvas.height)
        control.disabled = true
        controls(false)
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
        keys.clear()
        send(4,{focused:false})
    }
    const point = e => position(canvas.getBoundingClientRect(),e.clientX,e.clientY)
    on(canvas,'contextmenu',e=>e.preventDefault())
    on(canvas,'auxclick',e=>e.preventDefault())
    on(canvas,'pointerdown',e=>{
        if (!writer || drag || e.button < 0 || e.button > 2) return
        e.preventDefault()
        canvas.focus({preventScroll:true})
        canvas.setPointerCapture(e.pointerId)
        const button = e.button === 0 && tool ? 1 : e.button
        const synthetic = e.button === 0 && tool === 'pan' ? 'Shift' :
            e.button === 0 && tool === 'zoom' ? 'Control' : undefined
        drag = {id:e.pointerId,button,synthetic}
        if (canType) keys.sync(e,synthetic)
        send(2,{...point(e),button,down:true})
    })
    on(canvas,'pointermove',e=>{
        if (!writer || (drag && drag.id !== e.pointerId)) return
        if (canType && document.activeElement === canvas) keys.sync(e,drag?.synthetic)
        send(1,point(e))
    })
    on(canvas,'pointerup',e=>{
        if (drag?.id !== e.pointerId) return
        send(2,{...point(e),button:drag.button,down:false})
        drag = undefined
        if (canType) keys.sync(e)
    })
    on(canvas,'blur',focusLost)
    on(canvas,'keydown',e=>{ if (writer && canType) keys.key(e,true,drag?.synthetic) })
    on(canvas,'keyup',e=>{ if (writer && canType) keys.key(e,false,drag?.synthetic) })
    on(canvas,'lostpointercapture',()=>{ if (drag) focusLost() })
    on(canvas,'pointercancel',focusLost)
    on(window,'blur',focusLost)
    on(window,'pagehide',()=>stop())
    on(canvas,'wheel',e=>{
        if (!writer || !e.deltaY) return
        e.preventDefault()
        if (canType) keys.sync(e,drag?.synthetic)
        send(3,{...point(e),dx:0,dy:Math.sign(e.deltaY)})
        if (document.activeElement !== canvas) focusLost()
    })
    for (const button of navigation) on(button,'click',()=>{
        selectTool(tool === button.id ? undefined : button.id)
        canvas.focus({preventScroll:true})
    })
    for (const button of el('views3d').querySelectorAll('button')) on(button,'click',()=>{
        if (!writer || !canType) return
        canvas.focus({preventScroll:true})
        send(1,{x:0.4125,y:0.4675})
        for (const down of [true,false]) send(5,{code:button.dataset.key,down,text:''})
    })
    on(control,'click',async ()=>{
        if (writer) return stop('Control released')
        control.disabled = true
        try {
            writer = await node.call(resource,'ConnectInput',{session},{signal})
            if (stopped) return writer.reset()
            timer = setInterval(()=>{
                if (document.hasFocus() && document.activeElement === canvas) send(4,{focused:true})
                else focusLost()
            },1000)
            control.textContent = 'End session'
            control.disabled = false
            controls(true)
            canvas.focus({preventScroll:true})
            status.textContent = 'Controlling Blender · '+codec
        } catch (error) { fail(error) }
    })
    async function open() {
        status.textContent = 'Connecting to Blender…'
        control.textContent = 'Take control'
        control.disabled = true
        controls(false)
        selectTool()
        el('resume').hidden = true
        const info = await node.call(resource,'GetInfo',{},{signal})
        canType = info.keyboard
        let profile = await videoProfile(info)
        let painted = false, meter, active, requested, pending, probing = false
        const modes = info.modes
        if (!modes?.length || modes.some((m,i)=>![660,880,1100].includes(m.width) ||
            m.height*11 !== m.width*7 || (i && modes[i-1].width >= m.width))) throw Error('Unsupported modes')
        for (const m of modes) quality.add(new Option(m.width+' × '+m.height,String(m.width)))
        let decide = adaptation(modes)
        let independent = false, slow = 0
        async function configure(width,force = independent) {
            if (stopped || (width === requested && force === independent) || pending) return
            pending = true
            try {
                const mode = await node.call(resource,'Configure',{session,width,independent:force},{signal})
                if (mode.width !== width) throw Error('Unexpected resolution')
                requested = mode.width
                independent = mode.independent
            } catch (error) { fail(error) }
            finally { pending = false }
        }
        on(quality,'change',()=>{
            decide = adaptation(modes)
            if (quality.value !== 'auto') configure(Number(quality.value))
        })
        async function report() {
            if (probing || stopped) return
            probing = true
            const sent = performance.now()
            try {
                const server = await node.call(resource,'Probe',{session},{signal})
                if (stopped) return
                const now = performance.now()
                meter.probe(sent,now,server)
                const stats = meter.report(now)
                const ms = n => n == null ? '—' : n.toFixed(1)+' ms'
                metrics.textContent = [
                    active.width+' × '+active.height+(profile === avc && active.independent ? ' · Intra' : ''), stats.fps.toFixed(1)+' / '+active.fps+' fps',
                    stats.mbps.toFixed(2)+' Mbps', 'RTT '+ms(stats.rtt), 'Encode '+ms(stats.encode),
                    'Decode '+ms(stats.decode), 'Est. p95 to canvas '+ms(stats.p95)
                ].join('   ·   ')
                if (active.width !== requested || document.hidden) return
                slow = stats.decode > 90 ? slow+1 : 0
                if (profile === avc && !independent && slow >= 2) {
                    decide = adaptation(modes)
                    await configure(active.width,true)
                    return
                }
                const target = quality.value === 'auto'
                    ? decide(active.width,canvas.clientWidth*devicePixelRatio,stats).width
                    : Number(quality.value)
                await configure(target)
            } catch (error) { fail(error) }
            finally { probing = false }
        }
        const packets = new Map()
        let packet
        function received(meta) {
            if (!modes.some(m=>m.width === meta.mode.width && m.height === meta.mode.height))
                throw Error('Unadvertised video resolution')
            packet = meta
        }
        function draw(image) {
            try {
                if (stopped) return
                const meta = profile === avc ? packets.get(image.timestamp) : packet
                // No B-frames. A later output retires older, skipped pictures too.
                for (const timestamp of packets.keys()) {
                    if (timestamp > image.timestamp) break
                    packets.delete(timestamp)
                }
                if (!meta || (image.displayWidth ?? image.width) !== meta.mode.width ||
                    (image.displayHeight ?? image.height) !== meta.mode.height)
                    throw Error('Frame size changed')
                active = meta.mode
                if (canvas.width !== active.width) {
                    canvas.width = active.width
                    canvas.height = active.height
                }
                ctx.drawImage(image,0,0)
                meter.draw(meta,performance.now())
                if (!painted) {
                    clearTimeout(firstFrameTimeout)
                    painted = true
                    quality.disabled = modes.length < 2
                    requested = active.width
                    independent = active.independent
                    reporting = setInterval(report,1000)
                    report()
                    status.textContent = (info.pointer ? 'Viewing Blender · ' : 'View only · ')+codec
                    control.disabled = !info.pointer
                }
            } catch (error) { fail(error) }
            finally { image.close() }
        }
        while (!stopped) {
            codec = profile === avc ? 'H.264 / WebCodecs' : 'JPEG'
            const presentation = await node.call(resource,'Present',
                {profile,fps:Math.min(info.maxFps,profile === avc ? 30 : 15)},{signal})
            meter = telemetry(performance.now())
            session = presentation.session
            reader = presentation.video
            if (stopped) return reader.cancel()
            const g = presentation.geometry
            if (g.width !== 1100 || g.height !== 700 || g.revision !== 1n) throw Error('Unsupported screen geometry')
            if (profile === jpeg) {
                for await (const blob of frames(reader,g,profile,received)) draw(await createImageBitmap(blob))
                break
            }
            // Some browsers advertise AVC but cannot instantiate a platform decoder.
            const unavailable = error => painted ? fail(error) : reader.cancel()
            try {
                decoder = new VideoDecoder({output:draw,error:unavailable})
                let width, intra
                firstFrameTimeout = setTimeout(()=>unavailable(Error('No decoded frame')),3000)
                for await (const unit of frames(reader,g,profile,received)) {
                    if (packet.mode.width !== width || intra !== packet.mode.independent) {
                        if (unit.type !== 'key') throw Error('Resolution change requires a keyframe')
                        if (width) decoder.reset()
                        packets.clear()
                        intra = packet.mode.independent
                        width = packet.mode.width
                        decoder.configure({...config,codedWidth:width,codedHeight:packet.mode.height})
                    }
                    if (packets.size >= 32) throw Error('Decoder stalled')
                    packets.set(unit.timestamp,packet)
                    decoder.decode(new EncodedVideoChunk(unit))
                    if (intra) await decoder.flush()
                    // Pause Firefly credit instead of dropping a reference picture.
                    if (decoder.decodeQueueSize >= 2) await waitForDecoder(decoder,signal)
                }
            } catch (error) {
                if (painted || stopped) throw error
            } finally {
                clearTimeout(firstFrameTimeout)
                if (decoder && decoder.state !== 'closed') decoder.close()
            }
            if (painted || stopped) break
            reader.cancel()
            await node.call(resource,'EndPresentation',{session},{signal})
            profile = jpeg
        }
        stop('Screen closed')
    }
    open().catch(fail)
    return stop
}
