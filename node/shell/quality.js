// One sample per reporting interval. Idle capture cadence is not packet loss.
export function adaptation(modes) {
    let bad = 0, good = 0
    return (width,pixels,stats)=>{
        const current = modes.findIndex(mode=>mode.width === width)
        const fit = modes.findIndex(mode=>mode.width >= pixels)
        const ceiling = fit < 0 ? modes.length-1 : fit
        const pressured = stats.rtt > 100 || stats.p95 > 100 || stats.decode > 32
        const healthy = stats.rtt < 55 && stats.p95 < 55 && stats.decode < 16
        bad = pressured ? bad+1 : 0
        good = healthy ? good+1 : 0
        let target = current
        if (current > ceiling) target = ceiling
        else if (bad >= 2 && current > 0) target--
        else if (good >= 5 && current < ceiling) target++
        if (target !== current) bad = good = 0
        return modes[target]
    }
}

// Probe and frame timestamps share the provider's presentation clock.
// Estimate its offset from the lowest-RTT exchange in the last ten probes.
export function telemetry(start) {
    const probes = []
    let since = start, frames = 0, bytes = 0, encode = 0, decode = 0, delays = []
    return {
        probe(sent,received,serverUs) {
            probes.push({rtt:received-sent,offset:(sent+received)/2-Number(serverUs)/1000})
            if (probes.length > 10) probes.shift()
        },
        draw(packet,now) {
            frames++
            bytes += packet.bytes
            encode += packet.encodeUs/1000
            decode += now-packet.received
            if (probes.length) {
                const best = probes.reduce((a,b)=>a.rtt <= b.rtt ? a : b)
                delays.push(packet.encodeUs/1000+Math.max(0,now-best.offset-Number(packet.timestampUs)/1000))
            }
        },
        report(now) {
            const duration = Math.max(1,now-since)
            delays.sort((a,b)=>a-b)
            const stats = {fps:frames*1000/duration,mbps:bytes*8/1000/duration,
                rtt:probes.at(-1)?.rtt,encode:frames ? encode/frames : undefined,
                decode:frames ? decode/frames : undefined,p95:delays[Math.ceil(delays.length*.95)-1]}
            since = now
            frames = bytes = encode = decode = 0
            delays = []
            return stats
        }
    }
}
