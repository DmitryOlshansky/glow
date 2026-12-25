import {addressBytes,addressText} from '../../firefly/src/rpc/index.js'

export function namespace(address) {
    const bytes = addressBytes(address)
    bytes.fill(0, 8)
    return addressText(bytes) + '/64'
}

export function address(prefix, host) {
    const bytes = addressBytes(prefix.slice(0,-3))
    if (namespace(addressText(bytes)) !== prefix || !Number.isSafeInteger(host) || host < 0)
        throw Error('Expected canonical /64 and unsigned host')
    new DataView(bytes.buffer).setBigUint64(8, BigInt(host))
    return addressText(bytes)
}

