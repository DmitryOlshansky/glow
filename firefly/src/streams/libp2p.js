import {concat, varUInt} from '../idl/wire.js'
import {createSession} from './session.js'
import {StreamError} from './endpoint.js'

export const protocol = '/firefly/stream/1.0.0'

// Adapt an already admitted libp2p duplex stream. Incoming chunks can split
// either the VarUInt prefix or its payload, or contain several records.
export function bindLibp2p(stream, options) {
    if (stream.protocol !== protocol || typeof stream.send !== 'function' ||
        typeof stream.onDrain !== 'function' || typeof stream[Symbol.asyncIterator] !== 'function')
        throw new StreamError('Expected negotiated libp2p stream')
    let tail = Promise.resolve()
    const session = createSession({...options, send(frame) {
        tail = tail.then(async () => {
            if (session.closed) return
            if (!stream.send(concat(varUInt(BigInt(frame.length)), frame)))
                await stream.onDrain({signal:AbortSignal.timeout(options.idle ?? 120000)})
        })
        return tail.catch(error => {
            session.disconnect()
            stream.abort(error)
        })
    }})

    async function pump() {
        let length = 0, shift = 0, offset = 0, frame
        try {
            for await (const chunk of stream) {
                const bytes = chunk instanceof Uint8Array ? chunk : chunk.subarray()
                let pos = 0
                while (pos < bytes.length) {
                    if (!frame) {
                        const byte = bytes[pos++]
                        length += (byte & 127) * 2 ** shift
                        if (length > session.maxFrame || shift > 21 || (shift && byte === 0))
                            throw new StreamError('Invalid frame length')
                        if (byte & 128) {
                            shift += 7
                            continue
                        }
                        if (length < 17) throw new StreamError('Short frame')
                        frame = new Uint8Array(length)
                    }
                    const n = Math.min(length - offset, bytes.length - pos)
                    frame.set(bytes.subarray(pos, pos + n), offset)
                    pos += n
                    offset += n
                    if (offset === length) {
                        session.receive(frame)
                        if (session.closed) throw new StreamError('Session failed')
                        length = shift = offset = 0
                        frame = undefined
                    }
                }
            }
            if (frame || shift) throw new StreamError('Truncated stream frame')
        } catch (error) {
            stream.abort(error)
        } finally { session.disconnect() }
    }
    const done = pump()
    return {session, done}
}
