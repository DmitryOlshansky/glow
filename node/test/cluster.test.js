import {it} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,writeFileSync,rmSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {serverIdentity,start} from '../src/server.js'

async function waitFor(check) {
    for (let i=0;i<150;i++) {
        if (await check()) return
        await delay(40)
    }
    assert.fail('Registry convergence timed out')
}

async function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(),'glow-mesh-'))
    const children = new Set()
    t.after(async () => {
        await Promise.all([...children].map(stop))
        rmSync(dir,{recursive:true,force:true})
    })
    async function stop(child) {
        if (!children.has(child)) return
        const ended = once(child,'exit')
        child.kill('SIGKILL')
        await ended
    }
    const nodes = await Promise.all([1,2,3].map(async n => {
        const key = join(dir,'key'+n)
        const id = (await serverIdentity(key)).id
        return {key,id,prefix:'fd00:'+n+'::/64'}
    }))
    async function launch(n) {
        const self = nodes[n]
        const peers = nodes.filter(p => p !== self).map(p => ({
            id:p.id,prefix:p.prefix,origin:p.origin
        }))
        const config = self.key+'.json'
        writeFileSync(config,JSON.stringify({prefix:self.prefix,interval:100,retention:2,peers,browser:false}))
        const child = spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',GLOW_KEY:self.key,
            GLOW_CONFIG:config,GLOW_ADMIN_TOKEN:'test-only'},stdio:['ignore','pipe','pipe']})
        children.add(child)
        child.once('exit',() => children.delete(child))
        let diagnostics = ''
        child.stderr.on('data',bytes => diagnostics += bytes)
        self.origin = await new Promise((resolve,reject) => {
            child.stdout.on('data',data => {
                const url = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/)
                if (url) resolve(url[0])
            })
            child.once('exit',() => reject(Error(diagnostics)))
        })
        self.stop = () => stop(child)
        self.api = async (path='registry',method='GET',name) => {
            const response = await fetch(self.origin+'/admin/'+path,{method,headers:{authorization:'Bearer test-only'},
                body:name === undefined ? undefined : JSON.stringify({name})})
            const result = await response.json()
            assert.ok(response.ok,JSON.stringify(result))
            return result
        }
        return self
    }
    return {nodes,launch}
}

async function converged(nodes) {
    const states = await Promise.all(nodes.map(n => n.api()))
    return states.every(replica => states.every(authority => {
        const copy = replica.origins.find(o => o.owner === authority.id)
        const expected = authority.origins.find(o => o.owner === authority.id)
        return copy?.version === expected.version && JSON.stringify(copy.records) === JSON.stringify(expected.records)
    }))
}

it('three processes converge across concurrent writes, isolation, compaction and abrupt restart',{timeout:25000},async t => {
    const {nodes,launch} = await fixture(t)
    const a = await launch(0), b = await launch(1), c = await launch(2)
    assert.equal((await fetch(a.origin+'/admin/registry')).status,403)
    await waitFor(() => converged(nodes))
    await Promise.all(nodes.map((n,i) => n.api('resources','POST','log'+i)))
    await waitFor(() => converged(nodes))
    await c.api('peers/'+a.id,'DELETE')
    await a.api('resources/2','PATCH','new title')
    await waitFor(async () => (await c.api()).origins.some(o =>
        o.owner === a.id && o.state === 'waiting for origin' && o.lag === 1 && o.version === 2))
    await c.api('peers/'+a.id,'POST')
    await waitFor(() => converged(nodes))
    await c.stop()
    c.origin = undefined
    await a.api('resources/2','DELETE')
    await a.api('resources','POST','replacement')
    await a.api('resources/3','PATCH','latest title')
    await b.api('resources/2','DELETE')
    await b.api('resources/1','DELETE')
    await b.api('resources','POST','temporary')
    await b.api('resources/3','DELETE')
    await launch(2)
    await waitFor(() => converged(nodes))
    const view = (await c.api()).origins
    assert.deepEqual(view.find(o => o.owner === b.id).records,[])
    assert.deepEqual(view.find(o => o.owner === a.id).records.map(r => r.host),[1,3])
    assert.equal((await c.api('resources','POST','after crash')).host,3)
    await waitFor(() => converged(nodes))
})

it('refuses to start with a missing authority database',async t => {
    const {nodes} = await fixture(t)
    const keyFile = nodes[0].key
    const app = await start({keyFile})
    await app.close()
    renameSync(keyFile+'.sqlite',keyFile+'.backup')
    await assert.rejects(start({keyFile}),/Missing registry/)
})

it('serializes concurrent admin creates and rejects an older copy of the authority',async t => {
    const {nodes} = await fixture(t)
    const keyFile = nodes[0].key
    const db = keyFile+'.sqlite'
    const {copyFileSync} = await import('node:fs')
    const options = {keyFile,token:'admin'}
    const first = await start(options)
    await first.close()
    copyFileSync(db,db+'.old')
    const second = await start(options)
    try {
        const created = await Promise.all(Array.from({length:10},async (_,i) => {
            const response = await fetch(second.origin+'/admin/resources',{
                method:'POST',headers:{authorization:'Bearer admin'},body:JSON.stringify({name:'New '+i})})
            assert.equal(response.status,201)
            return response.json()
        }))
        assert.equal(new Set(created.map(row => row.host)).size,10)
        assert.equal(second.node.revision,11)
    } finally { await second.close() }
    copyFileSync(db+'.old',db)
    await assert.rejects(start(options),/rollback/)
})

it('retains the first browser claim and assigns a different prefix after changing profile',async t => {
    const {nodes} = await fixture(t)
    const keyFile = nodes[0].key
    const app = await start({keyFile})
    const first = {id:nodes[1].id,prefix:'fd00:2::/64'}
    app.node.install(first,()=>{})()
    await app.close()
    const second = await start({keyFile})
    t.after(second.close)
    async function prefix(id) {
        const result = await fetch(second.origin+'/admit',{method:'POST',
            headers:{origin:second.origin,'glow-node':id}})
        return (await result.json()).prefix
    }
    assert.equal(await prefix(first.id),first.prefix)
    assert.notEqual(await prefix(nodes[2].id),first.prefix)
})
