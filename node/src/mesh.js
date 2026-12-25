// Three independent loopback authorities with a stable full-mesh topology.
import {spawn} from 'node:child_process'
import {mkdir,writeFile} from 'node:fs/promises'
import {serverIdentity} from './server.js'

const dir = process.env.GLOW_MESH_DIR ?? '.glow-mesh'
await mkdir(dir,{recursive:true,mode:0o700})
const base = Number(process.env.GLOW_MESH_PORT ?? 8791)
if (!Number.isInteger(base) || base < 1 || base > 65533) throw Error('Invalid mesh port')
const nodes = []
for (const n of [1,2,3]) {
    const key = dir+'/node-'+n
    const id = (await serverIdentity(key)).id
    nodes.push({id,key,prefix:'fd00:'+n+'0::/64',port:base+n-1})
}
const children = []
let stopping = false
function stop() {
    stopping = true
    for (const child of children) child.kill()
}
process.on('SIGINT',stop)
process.on('SIGTERM',stop)
for (const self of nodes) {
    const peers = nodes.filter(other => other !== self).map(({id,prefix,port}) => ({
        id,prefix,browserOrigin:self === nodes[0] ? 'http://127.0.0.1:'+port : undefined,
        origin:port < self.port ? 'http://127.0.0.1:'+port : undefined
    }))
    const path = self.key+'.json'
    const browserOrigins = self === nodes[0] ? [] : ['http://127.0.0.1:'+base]
    const collections = self === nodes[1] ? [{name:'Notes',type:'KeyValue[String,String]'}] :
        self === nodes[2] ? [{name:'Readings',type:'KeyValue[String,u64]'},{name:'Tags',type:'KeySet[String]'}] : []
    await writeFile(path,JSON.stringify({prefix:self.prefix,peers,browserOrigins,collections,
        numericLog:self === nodes[0]},null,2))
    const child = spawn(process.execPath,['src/server.js'],{stdio:'inherit',
        env:{...process.env,GLOW_KEY:self.key,GLOW_CONFIG:path,PORT:String(self.port)}})
    children.push(child)
    child.on('exit',() => {
        if (!stopping) {
            process.exitCode = 1
            stop()
        }
    })
}
