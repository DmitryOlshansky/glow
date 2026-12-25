import {prefixes} from './dispatch.js'
import {parse, parseType, assignIds} from './parser.js'
import {integer, builtins, hex, unhex, encodeTypeId, decodeTypeId} from './wire.js'

export {dispatchTable} from './dispatch.js'
export {parse, parseType, hex, unhex, encodeTypeId, decodeTypeId}

export class UnknownTypeError extends Error {}

export function freeze(source, dependencies = []) {
    const published = assignIds(source)
    compile(published, dependencies)
    return published
}

const key = /^(bool|[iu](8|16|32|64|128)|VarU?Int|String|Bytes)$/
const isResource = t => t.kind === 'resource' || t.name === 'Resource'
const isConstant = t => typeof t === 'bigint' || t.constraint === 'u64'
const live = t => ['Reader', 'Writer'].includes(t.name)
const active = members => members.filter(m => !m.reserved)
const fieldsById = members => active(members).sort((a,b) => a.id - b.id)

function checkDefault(field) {
    const {type: {name}, default: value} = field
    if (value === undefined) return
    if (key.test(name) && typeof value === 'bigint' && !['String','Bytes','bool'].includes(name)) {
        const n = integer(name, value)
        if (/^[iu](8|16|32)$/.test(name)) field.default = Number(n)
    } else if (!(value === null && name === 'Optional' || typeof value === 'boolean' && name === 'bool'
        || typeof value === 'string' && name === 'String' && value.isWellFormed()))
        throw Error('Invalid default for ' + field.name)
}

function bind(params, args, parent = new Map()) {
    if (params.length !== args.length) throw Error('Wrong generic arity')
    const scope = new Map(parent)
    for (const [i, p] of params.entries()) {
        if (scope.has(p.name)) throw Error('Duplicate parameter ' + p.name)
        scope.set(p.name, args[i])
    }
    return scope
}

export function compile(source, dependencies = [], {workLimit = Infinity} = {}) {
    // A compact schema can expand into a large tree of aliases or bases.
    // Share a budget across recursive calls, resetting at each public entry.
    let remaining = workLimit
    function charge(cost = 1) {
        remaining -= cost
        if (remaining < 0) throw RangeError('Schema work limit')
    }
    const sources = Object.freeze([source, ...dependencies])
    const files = sources.map(parse)
    const modules = new Map(), declarations = new Map(), ids = new Map()
    for (const file of files) {
        if (modules.has(file.module)) throw Error('Duplicate module ' + file.module)
        modules.set(file.module, file)
        for (const d of file.declarations) {
            const path = file.module + '.' + d.name
            if (declarations.has(path)) throw Error('Duplicate declaration ' + path)
            declarations.set(path, d)
            if (!d.id) continue
            for (const item of d.kind === 'resource' ? [d, ...d.members] : [d]) {
                if (ids.has(item.id)) throw Error('Duplicate global ID ' + item.id)
                ids.set(item.id, item)
            }
        }
    }

    function lookup(name, mod) {
        if (builtins.has(name)) return builtins.get(name)
        const paths = [mod, ...modules.get(mod).imports]
        charge(paths.length)
        const matches = new Set(paths.map(m => declarations.get(m + '.' + name)).filter(Boolean))
        const qualified = declarations.get(name)
        if (qualified && paths.includes(qualified.module)) matches.add(qualified)
        if (matches.size !== 1) throw Error((matches.size ? 'Ambiguous' : 'Unknown') + ' type ' + name)
        return [...matches][0]
    }

    function construct(d, args, check) {
        if (args.length !== d.params.length) throw Error('Wrong arity for ' + d.name)
        if (check) for (const [i, arg] of args.entries()) {
            const constraint = d.params[i].constraint
            if (!satisfies(arg, constraint)) throw Error(d.name + ' requires ' + constraint)
        }
        return d.id ? {name: d.name, kind: d.kind, id: d.id, args, decl: d} : {name: d.name, args}
    }

    function resolve(expr, mod, scope, check = true, aliases = new Set()) {
        charge()
        if (typeof expr === 'bigint') return integer('u64', expr)
        if (scope.has(expr.name)) {
            if (expr.args.length) throw Error('Parameter cannot take arguments')
            return scope.get(expr.name)
        }
        const d = lookup(expr.name, mod)
        if (d.kind === 'alias') {
            if (aliases.has(d) || expr.args.length) throw Error('Cyclic or parameterized alias ' + d.name)
            return resolve(d.type, d.module, new Map(), check, new Set(aliases).add(d))
        }
        return construct(d, expr.args.map(a => resolve(a, mod, scope, check, aliases)), check)
    }

    function memberType(expr, d, scope, check) {
        const t = resolve(expr, d.module, scope, check)
        if (isConstant(t)) throw Error('Constant used as type')
        return t
    }
    function fields(items, d, scope, check) {
        charge(items.length)
        return fieldsById(items).map(m => {
            const type = m.fields ? {kind: 'struct', fields: fields(m.fields, d, scope, check)}
                : memberType(m.type, d, scope, check)
            const field = {...m, type}
            checkDefault(field)
            return field
        })
    }
    function layout(t, check = false) {
        if (t.fields) return t.fields
        return fields(t.decl.members, t.decl, bind(t.decl.params, t.args), check)
    }
    function satisfies(t, constraint, seen = new Set()) {
        charge()
        if (constraint === 'u64') return isConstant(t)
        if (isConstant(t)) return false
        if (constraint === 'Message') return true
        if (t.constraint) return t.constraint === constraint ||
            (['Value','Storable'].includes(constraint) && ['Value','Key'].includes(t.constraint))
        if (constraint === 'Resource') return isResource(t)
        if (constraint === 'Key') return key.test(t.name)
        if (live(t)) return false
        if (isResource(t)) return constraint === 'NoEndpoints'
        if (t.kind === 'struct' || t.kind === 'variant') {
            if (seen.has(t.decl ?? t)) return t.args?.every(a => isConstant(a) || satisfies(a, constraint, seen)) ?? true
            const path = new Set(seen).add(t.decl ?? t)
            return layout(t).every(f => satisfies(f.type, constraint, path))
        }
        return t.args.every(a => isConstant(a) || satisfies(a, constraint, seen))
    }

    // Unwrapping Box[Box[T]] revisits Box with a smaller argument. Expanding
    // Node[T] into a required Node[List[T]] never reaches a finite leaf.
    function typeDepth(t) {
        charge()
        return t.args?.length ? 1 + Math.max(...t.args.map(typeDepth)) : 1
    }
    function finite(t, seen = new Map()) {
        charge()
        if (t.name === 'Array') return t.args[1] === 0n || finite(t.args[0], seen)
        if (t.name === 'Result') return t.args.some(a => finite(a, seen))
        if (!['struct','variant'].includes(t.kind)) return true
        const identity = t.decl ?? t
        const depth = typeDepth(t)
        if (seen.has(identity) && depth >= seen.get(identity)) return false
        const path = new Map(seen).set(identity, depth)
        const members = layout(t)
        const valid = f => finite(f.type, path)
        return t.kind === 'struct' ? members.every(valid) : members.some(valid)
    }

    function signature(t, method, actuals) {
        const d = t.decl
        const scope = bind(method.params, actuals, bind(d.params, t.args))
        for (const [i, p] of method.params.entries())
            if (!satisfies(actuals[i], p.constraint)) throw Error(method.name + ' requires ' + p.constraint)
        return {
            declaring: t, method, actuals,
            fields: fields(method.fields, d, scope, true),
            result: memberType(method.result, d, scope, true)
        }
    }

    function bases(t) {
        const d = t.decl
        return d.bases.map(b => {
            const base = memberType(b, d, bind(d.params, t.args), true)
            if (!isResource(base)) throw Error('Expected resource base')
            return base
        })
    }
    function checkInheritance(t, path = new Set()) {
        charge()
        if (!t.decl) return
        if (path.has(t.decl)) throw Error('Cyclic inheritance')
        for (const base of bases(t)) checkInheritance(base, new Set(path).add(t.decl))
    }

    for (const file of files) {
        for (const imp of file.imports) if (!modules.has(imp)) throw Error('Missing import ' + imp)
        for (const d of file.declarations) {
            if (d.kind === 'alias') {
                resolve(d.type, d.module, new Map())
                continue
            }
            const t = construct(d, d.params, true)
            if (d.kind === 'resource') {
                bind(d.params, d.params)
                checkInheritance(t)
                for (const method of d.members) signature(t, method, method.params)
            } else if (d.kind !== 'enum') {
                layout(t, true)
                if (!finite(t)) throw Error('No finite representation for ' + d.name)
            }
        }
    }

    function type(name) {
        const t = memberType(parseType(name), files[0], new Map(), true)
        encodeTypeId(t)
        return t
    }
    function fromId(raw) {
        if (typeof raw === 'bigint') return raw
        const d = raw.id ? ids.get(raw.id) : builtins.get(raw.name)
        if (!d) throw new UnknownTypeError('Unknown TypeId')
        if (d.kind !== raw.kind || (raw.id && !d.kind)) throw Error('Mismatched TypeId')
        return construct(d, raw.args.map(fromId), true)
    }
    function methods(name) {
        const result = [], visited = new Set()
        function collect(t) {
            if (!isResource(t)) throw Error('Expected resource')
            const id = hex(encodeTypeId(t))
            if (!t.decl || visited.has(id)) return
            visited.add(id)
            for (const method of t.decl.members) result.push({declaring: t, method})
            bases(t).forEach(collect)
        }
        collect(type(name))
        return result
    }
    async function call(resource, name, args = [], declaringId) {
        const matches = methods(resource).filter(m => m.method.name === name &&
            (declaringId === undefined || hex(encodeTypeId(m.declaring)) === declaringId))
        if (matches.length !== 1) throw Error('Unknown or ambiguous method ' + name)
        const {declaring, method} = matches[0]
        const actuals = args.map(a => typeof a === 'string' ? type(a) : integer('u64', a))
        return prefixes(signature(declaring, method, actuals))
    }
    function describe(d) {
        const t = construct(d, d.params, true)
        if (d.kind === 'resource') return {
            bases: bases(t),
            methods: d.members.map(m => signature(t, m, m.params))
        }
        return {members: d.kind === 'enum' ? active(d.members) : layout(t)}
    }
    const api = {type, typeId: name => encodeTypeId(type(name)), fromId, layout, satisfies, methods, call, signature, describe}
    if (Number.isFinite(workLimit)) {
        for (const [name,fn] of Object.entries(api)) api[name] = (...args) => {
            remaining = workLimit
            return fn(...args)
        }
    }
    return {sources,files,...api}
}
export {encode, decode, encodeArguments, decodeArguments} from './values.js'
export {compatibility} from './compatibility.js'
