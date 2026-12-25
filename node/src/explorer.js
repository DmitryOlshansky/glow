import {compile,parse,encodeTypeId,encode,encodeArguments,hex,unhex} from '../../firefly/src/idl/index.js'
import {addressBytes} from '../../firefly/src/rpc/index.js'

export function explorerSchema(storage,extra = []) {
    const sources = [storage,...extra]
    const imports = sources.map(source => 'import '+parse(source).module)
    const schema = compile(['module glow.explorer',...imports].join('\n'),sources)
    schema.type('Log[String]')
    return schema
}

export function typeName(t) {
    if (typeof t === 'bigint') return String(t)
    if (t.fields) return '{'+t.fields.map(fieldName).join(', ')+'}'
    return t.name+(t.args?.length ? '['+t.args.map(typeName).join(', ')+']' : '')
}
const fieldName = f => f.name+': '+typeName(f.type)

export function inspect(schema,resource) {
    if (hex(schema.typeId(resource.type)) !== resource.typeId) throw Error('Type ID differs from the local schema')
    const methods = schema.methods(resource.type)
    return methods.map(({declaring,method}) => {
        const {fields,result} = schema.signature(declaring,method,method.params)
        const params = method.params.map(p => p.name+': '+p.constraint)
        const name = method.name+(params.length ? '['+params.join(', ')+']' : '')
        const qualifier = methods.filter(m => m.method.name === method.name).length > 1 ? typeName(declaring)+'.' : ''
        return {method,declaring,declaringId:hex(encodeTypeId(declaring)),fields,result,
            label:qualifier+name+'('+fields.map(fieldName).join(', ')+') → '+typeName(result)}
    })
}

export function format(value) {
    if (value === undefined) return 'Unit'
    return JSON.stringify(value,(_,v) => {
        if (typeof v === 'bigint' || typeof v === 'number' && !Number.isFinite(v)) return String(v)
        if (v instanceof Uint8Array) return hex(v)
        if (v instanceof Map || v instanceof Set) return [...v]
        return v
    },2)
}

export function example(schema,t,depth = 0) {
    if (depth > 6) return null
    if (t.kind === 'struct') return Object.fromEntries(schema.layout(t).map(f =>
        [f.name,f.default === undefined ? example(schema,f.type,depth+1) : f.default]))
    if (t.kind === 'enum') return t.decl.members.find(m => !m.reserved)?.id
    if (t.kind === 'variant' || t.name === 'Result') {
        const arm = t.kind === 'variant' ? schema.layout(t)[0] : {id:0,type:t.args[0]}
        return arm ? {tag:arm.id,value:example(schema,arm.type,depth+1)} : null
    }
    if (t.kind === 'resource' || t.name === 'Resource' || t.name === 'IPv6Address') return '::1'
    switch (t.name) {
        case 'String': case 'Bytes': return ''
        case 'UUID': return '0'.repeat(32)
        case 'TypeId': return 'String'
        case 'Optional': case 'Unit': return null
        case 'bool': return false
        case 'List': case 'Array': case 'Set': case 'Map': return []
        default: return 0
    }
}

function convert(schema,t,v,depth = 0) {
    if (depth > 64) throw Error('Argument nesting limit')
    const child = (type,value) => convert(schema,type,value,depth+1)
    if (t.kind === 'struct') {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('Expected a JSON object')
        const fields = schema.layout(t)
        return Object.fromEntries(Object.entries(v).map(([name,value]) => {
            const field = fields.find(f => f.name === name)
            if (!field) throw Error('Unknown field '+name)
            return [name,child(field.type,value)]
        }))
    }
    if (t.kind === 'variant' || t.name === 'Result') {
        const arm = t.kind === 'variant' ? schema.layout(t).find(f => f.id === v.tag)?.type : t.args[v.tag]
        if (!arm) throw Error('Unknown variant tag')
        return {tag:v.tag,value:child(arm,v.value)}
    }
    if (/^([iu](8|16|32|64|128)|VarU?Int)$/.test(t.name)) {
        if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v)
        if (!Number.isSafeInteger(v)) throw Error('Use a quoted decimal for large integers')
    }
    switch (t.name) {
        case 'Unit': if (v === null) return undefined; break
        case 'IPv6Address': return addressBytes(v)
        case 'UUID': case 'Bytes': return unhex(v)
        case 'Optional': return v === null ? null : {some:child(t.args[0],v.some)}
        case 'List': case 'Array': return v.map(item => child(t.args[0],item))
        case 'Map': case 'Set': {
            const out = t.name === 'Map' ? new Map(v.map(pair => {
                if (!Array.isArray(pair) || pair.length !== 2) throw Error('Expected [key, value] pairs')
                return [child(t.args[0],pair[0]),child(t.args[1],pair[1])]
            })) : new Set(v.map(item => child(t.args[0],item)))
            if (out.size !== v.length) throw Error('Duplicate key')
            return out
        }
        case 'Reader': case 'Writer': case 'Any': throw Error(t.name+' requires a runtime binding')
    }
    return v
}

export function writerItems(schema,type,json) {
    const values = JSON.parse(json)
    if (!Array.isArray(values) || values.length > 1024) throw Error('Expected up to 1024 stream items')
    return values.map(item => {
        const value = convert(schema,type,item)
        encode(schema,type,value,{addressOf:addressBytes})
        return value
    })
}

export function argumentsFor(schema,op,json) {
    const args = convert(schema,{kind:'struct',fields:op.fields},JSON.parse(json))
    encodeArguments(schema,op,args,{addressOf:addressBytes})
    return args
}
