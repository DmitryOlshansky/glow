import {endpoint} from './packet.js'

// Glow's direct IPv6/UDP profile, without extension headers or fragmentation.
// Authentication and source namespace checks belong to the receiving link.
function groups(part) {
    if (!part) return []
    return part.split(':').map(word => {
        if (!/^[0-9a-f]{1,4}$/i.test(word)) throw TypeError('Invalid IPv6 group')
        return parseInt(word, 16)
    })
}

export function addressBytes(address) {
    const parts = address.split('::')
    const left = groups(parts[0]), right = groups(parts[1])
    const gap = 8 - left.length - right.length
    if (parts.length > 2 || (parts.length === 2 ? gap < 1 : gap !== 0))
        throw TypeError('Invalid IPv6 address')
    const words = left.concat(Array(gap).fill(0), right)
    return Uint8Array.from(words.flatMap(n => [n >> 8, n & 255]))
}

export function addressText(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw TypeError('Invalid address bytes')
    const words = []
    let best = -1, longest = 1, run = 0
    for (let i = 0; i < 8; i++) {
        const word = bytes[2*i] * 256 + bytes[2*i+1]
        words.push(word.toString(16))
        run = word ? 0 : run + 1
        if (run > longest) {
            longest = run
            best = i + 1 - run
        }
    }
    if (best < 0) return words.join(':')
    return words.slice(0,best).join(':') + '::' + words.slice(best + longest).join(':')
}

function checksum(bytes) {
    // IPv6 pseudo-header length and next-header fields, then both addresses
    // followed by the UDP header and data. A final odd octet is padded low.
    let sum = bytes.length - 40 + 17
    for (let i = 8; i < bytes.length; i += 2)
        sum += bytes[i] * 256 + (bytes[i+1] ?? 0)
    while (sum > 65535) sum = (sum & 65535) + (sum >>> 16)
    return 65535 - sum
}

export function encodeDatagram({from, to, bytes}) {
    if (!(bytes instanceof Uint8Array) || bytes.length > 65527) throw RangeError('Invalid UDP payload')
    const packet = new Uint8Array(48 + bytes.length)
    const view = new DataView(packet.buffer)
    packet[0] = 0x60
    view.setUint16(4, bytes.length + 8)
    packet[6] = 17
    packet[7] = 64
    packet.set(addressBytes(endpoint(from).address), 8)
    packet.set(addressBytes(endpoint(to).address), 24)
    view.setUint16(40, from.port)
    view.setUint16(42, to.port)
    view.setUint16(44, bytes.length + 8)
    packet.set(bytes, 48)
    view.setUint16(46, checksum(packet) || 65535)
    return packet
}

export function decodeDatagram(packet) {
    if (!(packet instanceof Uint8Array) || packet.length < 48 ||
        packet[0] >> 4 !== 6 || packet[6] !== 17 || !packet[7]) return
    const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
    if (view.getUint16(4) !== packet.length - 40 || view.getUint16(44) !== packet.length - 40 ||
        !view.getUint16(46) || checksum(packet) !== 0) return
    const from = {address: addressText(packet.subarray(8,24)), port: view.getUint16(40)}
    const to = {address: addressText(packet.subarray(24,40)), port: view.getUint16(42)}
    if (!from.port || !to.port) return
    return {from, to, bytes: packet.subarray(48)}
}
