import {encode,decode,hex,unhex} from '../../firefly/src/idl/index.js'

// Keys use canonical Firefly bytes so byte arrays compare by content.
// Values use the same representation with or without a durable backing store.
export const collectionType = type => /^(KeyValue|KeySet)\[/.test(type)

export async function publishCollection(node,schema,store,{name,type,host},permitted) {
    const resource = schema.type(type)
    if (resource.decl?.module !== 'glow.keyvalue' || !collectionType(type))
        throw Error('Expected KeyValue[K,V] or KeySet[K]')
    const [keyType,valueType] = resource.args
    const entries = new Map(store && host ? store.entries(host) : [])
    const keyOf = key => hex(encode(schema,keyType,key))
    const record = await node.publish({name,type,host,restore:host !== undefined,disclose:permitted,
        authorize(op,args,ctx) {
            if (!permitted(ctx)) return false
            if (!['Put','Add'].includes(op.method.name)) return true
            const key = keyOf(args.key)
            return key.length <= 8192 && (entries.has(key) || entries.size < 1024) &&
                (!valueType || encode(schema,valueType,args.value).length <= 32768)
        },
        invoke(op,args,ctx) {
            switch (op.method.name) {
                case 'Get': {
                    const bytes = entries.get(keyOf(args.key))
                    return bytes === undefined ? null : {some:decode(schema,valueType,bytes)}
                }
                case 'Contains': return entries.has(keyOf(args.key))
                case 'Add':
                case 'Put': {
                    const key = keyOf(args.key)
                    if (!valueType && entries.has(key)) return false
                    const bytes = valueType ? encode(schema,valueType,args.value) : Uint8Array.of(1)
                    store?.put(record.host,key,bytes)
                    entries.set(key,bytes)
                    return valueType ? undefined : true
                }
                case 'Delete': {
                    const key = keyOf(args.key)
                    store?.erase(record.host,key)
                    return entries.delete(key)
                }
                case 'Count': return BigInt(entries.size)
                case 'Keys': {
                    const {local,transfer} = ctx.streams.offer('Reader['+keyType.name+']')
                    const keys = [...entries.keys()].sort()
                    async function produce() {
                        for (const key of keys) await local.write(decode(schema,keyType,unhex(key)))
                        await local.close()
                    }
                    produce().catch(() => local.reset())
                    return transfer
                }
                default: throw Error('Unknown key-value method')
            }
        }
    })
    return record
}
