import {concat, hex, unhex, encodeTypeId, readTypeId, varUInt, Cursor} from './wire.js'

export class UnknownMethodError extends Error {}
export class AmbiguousSelectorError extends Error {}

const domain = new TextEncoder().encode('Firefly/dispatch/v1')

function identity({declaring, method}) {
    return concat(unhex(method.id), encodeTypeId(declaring))
}

async function selectorOf(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', concat(domain, bytes))
    return new Uint8Array(digest, 0, 8)
}

export async function prefixes(signature) {
    const full = identity(signature)
    const selector = await selectorOf(full)
    const suffix = concat(...signature.actuals.map(a =>
        typeof a === 'bigint' ? concat([0x70], varUInt(a)) : encodeTypeId(a)))
    return {...signature, selector, compact: concat(selector, suffix), extended: concat(full, suffix)}
}

// Install all views of one endpoint together so collisions across interfaces are visible.
export async function dispatchTable(schema, resources, derive = selectorOf) {
    const compact = new Map(), extended = new Map()
    for (const resource of resources) {
        for (const entry of schema.methods(resource)) {
            const full = identity(entry)
            if (extended.has(hex(full))) continue
            extended.set(hex(full), entry)
            const selector = hex(await derive(full))
            compact.set(selector, compact.has(selector) ? null : entry)
        }
    }

    return function resolveCall(bytes, mode = 'compact') {
        const input = new Cursor(bytes)
        let entry
        if (mode === 'compact') entry = compact.get(hex(input.take(8)))
        else if (mode === 'extended') {
            input.take(16)
            readTypeId(input)
            entry = extended.get(hex(bytes.subarray(0, input.pos)))
        } else throw Error('Unknown dispatch mode')
        if (entry === null) throw new AmbiguousSelectorError('Ambiguous selector')
        if (!entry) throw new UnknownMethodError('Unknown method')
        const actuals = entry.method.params.map(p => {
            if (p.constraint !== 'u64') return schema.fromId(readTypeId(input))
            if (input.byte() !== 0x70) throw Error('Expected constant')
            return input.uint()
        })
        const call = schema.signature(entry.declaring, entry.method, actuals)
        return {call, arguments: input.take(input.remaining)}
    }
}
