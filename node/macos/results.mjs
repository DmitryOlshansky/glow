// Blender's quaternions q and -q represent the same orientation.
export function rotationDelta(before,after) {
    const dot = after.rotation.reduce((s,n,i) => s+n*before.rotation[i],0)
    const length = Math.hypot(...before.rotation)*Math.hypot(...after.rotation)
    return 2*Math.acos(Math.min(1,Math.abs(dot)/length))*180/Math.PI
}

export function measure(before,after) {
    if (!after || after.elapsed <= before.elapsed+1) throw Error('Stale Blender telemetry')
    if (before.pid !== after.pid || before.width !== after.width || before.height !== after.height)
        throw Error('Blender workspace changed')
    const orbitDegrees = rotationDelta(before,after)
    const zoomRatio = after.distance/before.distance
    if (!Number.isFinite(orbitDegrees) || !Number.isFinite(zoomRatio) || zoomRatio <= 0)
        throw Error('Invalid Blender view')
    const selected = !before.selected && after.selected
    return {selected,orbitDegrees,zoomRatio,passed:selected && orbitDegrees > 1 && Math.abs(zoomRatio-1)>0.01}
}
