import {compile,parse} from '../../firefly/src/idl/index.js'

// The signed admission exchange carries only explicitly published modules.
// Each peer gets a separate compilation. Never mutate or re-export imports.
export function checkModules(sources) {
    if (!Array.isArray(sources) || sources.length > 16 ||
        sources.some(source => typeof source !== 'string') ||
        new TextEncoder().encode(JSON.stringify(sources)).length > 49152)
        throw Error('Invalid schema bundle')
}

export function linkSchema(local,sources) {
    checkModules(sources)
    const extra = sources.filter(source => !local.sources.includes(source))
    if (!extra.length) return local
    const modules = extra.map(parse)
    const localNames = new Set(local.files.flatMap(file => file.declarations.map(d => d.name)))
    for (const file of modules) {
        if (file.declarations.some(d => localNames.has(d.name))) throw Error('Conflicting schema declaration')
    }
    const root = ['module glow.linkSchema',...local.files.map(f => 'import '+f.module),
        ...modules.map(file => 'import '+file.module)].join('\n')
    return compile(root,[...local.sources,...extra],{workLimit:100000})
}
