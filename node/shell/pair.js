import {browserIdentity} from './identity.js'
import {hex} from '/firefly/src/idl/index.js'

const el = id=>document.getElementById(id)
el('pairHost').textContent = location.origin
try {
    const {id,keys} = await browserIdentity()
    const options = {redirect:'error',credentials:'omit'}
    const response = await fetch('/pair',options)
    if (!response.ok) throw Error('Pairing expired. Restart pairing on the Mac.')
    const {challenge} = await response.json()
    const message = new TextEncoder().encode(JSON.stringify(['glow.screen.pair.v1',location.origin,challenge,id]))
    const proof = await crypto.subtle.sign('Ed25519',keys.privateKey,message)
    const result = await fetch('/pair',{...options,method:'POST',headers:{
        'Glow-Node':id,'Glow-Proof':hex(new Uint8Array(proof))
    }})
    if (!result.ok) throw Error('Pairing unavailable. Restart pairing on the Mac.')
    const {code,remaining} = await result.json()
    el('instructions').textContent = 'Enter this code in the Mac terminal to approve this browser.'
    el('pairCode').textContent = code.slice(0,4)+' '+code.slice(4)
    el('pairCode').hidden = false
    document.querySelector('a').hidden = false
    setTimeout(()=>{
        el('pairCode').hidden = true
        el('instructions').textContent = 'Code expired. If you already paired, open Screen once the host starts. Otherwise restart pairing on the Mac.'
    },remaining)
} catch (error) {
    el('instructions').textContent = error.message
}
