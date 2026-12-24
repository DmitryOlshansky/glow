// Compare positional generic parameters and published identities independently of source spelling.
function reference(type, params) {
    if (typeof type === 'bigint') return String(type)
    if (type.constraint) return '$' + params.indexOf(type)
    return (type.id ?? type.name) + '[' + type.args.map(a => reference(a, params)).join(',') + ']'
}

function declarations(schema) {
    const result = new Map()
    for (const file of schema.files)
        for (const d of file.declarations) if (d.id) result.set(d.id, d)
    return result
}

export function compatibility(previous, next) {
    const errors = []
    const current = declarations(next)
    function compareParams(path, a, b) {
        if (a.length !== b.length || a.some((p,i) => p.constraint !== b[i].constraint))
            errors.push(path + ' changed generic parameters')
    }
    function compareSlots(path, before, after, oldParams, newParams, kind, open, oldSource = before) {
        const high = oldSource.reduce((max, m) => Math.max(max, m.id), -1)
        const old = new Map(before.map(m => [m.id, m]))
        const updated = new Map(after.map(m => [m.id, m]))
        for (const a of before) {
            const b = updated.get(a.id)
            const label = path + '.' + a.name
            if (!b) {
                errors.push(label + ' removed')
                continue
            }
            if (kind === 'enum') continue
            if (a.fields && b.fields) {
                compareSlots(label, a.type.fields, b.type.fields, oldParams, newParams, 'struct', false, a.fields)
            } else if (!!a.fields !== !!b.fields || reference(a.type, oldParams) !== reference(b.type, newParams))
                errors.push(label + ' changed type')
            if (a.default !== b.default) errors.push(label + ' changed default')
        }
        for (const b of after) if (!old.has(b.id)) {
            const label = path + '.' + b.name
            if (b.id <= high) errors.push(label + ' reused a number or filled a gap')
            if (kind === 'struct') {
                if (b.default === undefined && b.type.name !== 'Optional') errors.push(label + ' required addition')
            } else if (!open) errors.push(label + ' added to closed ' + kind)
        }
    }
    for (const [id, a] of declarations(previous)) {
        const b = current.get(id)
        const path = a.module + '.' + a.name
        if (!b || a.kind !== b.kind || a.open !== b.open) {
            errors.push(path + ' removed or changed declaration')
            continue
        }
        compareParams(path, a.params, b.params)
        const left = previous.describe(a), right = next.describe(b)
        if (a.kind !== 'resource') {
            compareSlots(path, left.members, right.members, a.params, b.params, a.kind, a.open, a.members)
            for (const m of a.members) if (m.reserved && !b.members.some(n => n.reserved && n.id === m.id))
                errors.push(path + ' lost reservation ' + m.id)
            continue
        }
        const bases = (types, params) => types.map(t => reference(t, params)).sort().join(';')
        if (bases(left.bases, a.params) !== bases(right.bases, b.params)) errors.push(path + ' changed bases')
        for (const op of left.methods) {
            const updated = right.methods.find(x => x.method.id === op.method.id)
            const label = path + '.' + op.method.name
            if (!updated) {
                errors.push(label + ' removed')
                continue
            }
            compareParams(label, op.method.params, updated.method.params)
            const p = a.params.concat(op.method.params), q = b.params.concat(updated.method.params)
            if (reference(op.result, p) !== reference(updated.result, q)) errors.push(label + ' changed result')
            compareSlots(label, op.fields, updated.fields, p, q, 'struct', false)
        }
    }
    return errors
}
