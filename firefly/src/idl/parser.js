import {builtins, kinds, hex} from './wire.js'

const keywords = new Set('module import alias open struct variant enum resource reserved true false None'.split(' '))
const constraints = new Set('Message Value Storable Key Resource u64'.split(' '))

class Parser {
    constructor(source, freeze) {
        this.source = source
        this.freeze = freeze
        this.edits = []
        this.tokens = source.matchAll(/\s+|\/\/[^\r\n]*|0x[\da-fA-F]+|\d+|[a-zA-Z_]\w*|->|"(?:[^"\\]|\\.)*"|./gs)
        this.next()
    }
    error(message) {
        const lines = this.source.slice(0, this.pos).split('\n')
        throw SyntaxError(`${lines.length}:${lines.at(-1).length + 1} ${message}, found ${this.token ?? 'EOF'}`)
    }
    next() {
        const last = this.token
        let match
        do {
            match = this.tokens.next().value
        } while (match && /^(?:\s|\/\/)/.test(match[0]))
        this.token = match?.[0]
        this.pos = match?.index ?? this.source.length
        return last
    }
    eat(t) { return this.token === t && !!this.next() }
    need(t) { if (!this.eat(t)) this.error('Expected ' + t) }
    ident(declaration = false) {
        if (!this.token || !/^[a-zA-Z_]\w*$/.test(this.token) || keywords.has(this.token)
            || (declaration && builtins.has(this.token))) this.error('Expected identifier')
        return this.next()
    }
    path() {
        let path = this.ident()
        while (this.eat('.')) path += '.' + this.ident()
        return path
    }
    list(read) {
        const items = [read()]
        while (this.eat(',')) items.push(read())
        return items
    }
    type(depth = 1) {
        if (depth > 32) this.error('Type depth exceeded')
        const name = this.path()
        const args = []
        if (this.eat('[')) {
            args.push(...this.list(() => /^\d+$/.test(this.token) ? BigInt(this.next()) : this.type(depth + 1)))
            this.need(']')
        }
        return {name, args}
    }
    params() {
        if (!this.eat('[')) return []
        const params = this.list(() => {
            const name = this.ident(true)
            const constraint = this.eat(':') ? this.next() : 'Message'
            if (!constraints.has(constraint)) this.error('Invalid constraint')
            return {name, constraint}
        })
        this.need(']')
        if (params.length > 255) this.error('Too many parameters')
        return params
    }
    global() {
        if (!this.eat('@')) {
            if (!this.freeze) this.error('Missing global ID')
            const id = hex(crypto.getRandomValues(new Uint8Array(16)))
            this.edits.push([this.pos, '@id(0x' + id + ') '])
            return id
        }
        this.need('id')
        this.need('(')
        if (!/^0x[\da-fA-F]{32}$/.test(this.token)) this.error('Expected 128-bit ID')
        const id = this.next().slice(2).toLowerCase()
        this.need(')')
        return id
    }
    number() {
        if (!/^\d+$/.test(this.token)) this.error('Expected decimal')
        return Number(this.next())
    }
    field() {
        const type = this.type()
        if (!this.eat('=')) return {type}
        if (this.eat('None')) return {type, default: null}
        if (this.eat('true')) return {type, default: true}
        if (this.eat('false')) return {type, default: false}
        if (this.token?.startsWith('"')) return {type, default: JSON.parse(this.next())}
        const sign = this.eat('-') ? -1n : 1n
        if (!/^\d+$/.test(this.token)) this.error('Invalid default')
        return {type, default: sign * BigInt(this.next())}
    }
    members(kind, end = '}') {
        const items = []
        const enumeration = kind === 'enum'
        while (!this.eat(end)) {
            if (kind === 'resource') {
                const id = this.global()
                const name = this.ident()
                const params = this.params()
                this.need('(')
                const fields = this.members('method', ')')
                const result = this.eat('->') ? this.type() : {name: 'Unit', args: []}
                items.push({id, name, params, fields, result})
                continue
            }
            if (kind !== 'method' && this.eat('reserved')) {
                this.need('@')
                items.push({reserved: true, id: this.number()})
                continue
            }
            const pos = this.pos
            let id = !enumeration && this.eat('@') ? this.number() : undefined
            const name = this.ident()
            const item = {name, id, pos}
            if (enumeration) {
                if (this.eat('=')) item.id = this.number()
            } else if (kind === 'variant') {
                if (this.eat('(')) {
                    item.type = this.type()
                    this.need(')')
                } else if (this.eat('{')) item.fields = this.members('struct')
                else item.type = {name: 'Unit', args: []}
            } else {
                this.need(':')
                Object.assign(item, this.field())
            }
            items.push(item)
            if (kind === 'method' && this.token !== end) {
                this.need(',')
                if (this.token === end) this.error('Expected parameter')
            }
        }
        const names = new Set(), ids = new Set()
        let high = enumeration ? -1 : 0
        for (const item of items) if (typeof item.id === 'number') high = Math.max(high, item.id)
        for (const item of items) {
            if (item.id === undefined) {
                if (!this.freeze) this.error('Missing local ID for ' + item.name)
                item.id = ++high
                this.edits.push(enumeration ? [item.pos + item.name.length, ' = ' + high] : [item.pos, '@' + high + ' '])
            }
            delete item.pos
            if ((typeof item.id === 'number' && item.id > 0xffffffff) || (!enumeration && !item.id) || ids.has(item.id))
                this.error('Invalid or duplicate ID ' + item.id)
            ids.add(item.id)
            if (item.name && names.has(item.name)) this.error('Duplicate member ' + item.name)
            if (item.name) names.add(item.name)
        }
        return items
    }
    file() {
        this.need('module')
        const module = this.path()
        const imports = [], declarations = []
        while (this.eat('import')) imports.push(this.path())
        while (this.token) {
            if (this.eat('alias')) {
                const name = this.ident(true)
                this.need('=')
                declarations.push({module, name, kind: 'alias', type: this.type(), params: []})
                continue
            }
            const id = this.global()
            const open = this.eat('open')
            const kind = this.next()
            if (!kinds.includes(kind) || (open && !['enum','variant'].includes(kind))) this.error('Invalid declaration')
            const name = this.ident(true)
            const params = kind === 'enum' ? [] : this.params()
            const bases = kind === 'resource' && this.eat(':') ? this.list(() => this.type()) : []
            this.need('{')
            declarations.push({module, name, kind, id, open, params, bases, members: this.members(kind)})
        }
        return {module, imports, declarations}
    }
}

export function parse(source) { return new Parser(source, false).file() }
export function parseType(source) {
    const p = new Parser(source, false)
    const type = p.type()
    if (p.token) p.error('Trailing input')
    return type
}
export function assignIds(source) {
    const p = new Parser(source, true)
    p.file()
    for (const [pos, text] of p.edits.sort(([a], [b]) => b - a))
        source = source.slice(0, pos) + text + source.slice(pos)
    return source
}
