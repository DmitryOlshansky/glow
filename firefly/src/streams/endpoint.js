import {encode, decode} from '../idl/index.js'

export const Frame = Object.freeze({OPEN: 1, ACCEPT: 2, CREDIT: 3, DATA: 4, FIN: 5, RESET: 6, CANCEL: 7})

export class StreamError extends Error {
    constructor(message) {
        super(message)
        this.name = 'StreamError'
    }
}

// One outstanding read grants exactly one DATA frame, including a zero-byte Unit.
// Keep encoded data at the writer until the reader has requested it.
export function endpoint({schema, item, codec, reader, limit, transmit, release, ttl, idle}) {
    let state = 'created', error, timer, credit = false, writing = false, reading = false
    let read, writable, delivery
    const ready = Promise.withResolvers()
    // Failure can precede the first operation on an offered endpoint.
    ready.promise.catch(() => {})
    const terminal = () => state === 'completed' || state === 'aborted'

    function arm(ms) {
        clearTimeout(timer)
        timer = setTimeout(() => abort('Stream expired', Frame.RESET), ms)
        timer.unref?.()
    }
    function finish(reason) {
        if (terminal()) return
        clearTimeout(timer)
        state = reason ? 'aborted' : 'completed'
        error = reason && new StreamError(reason)
        release()
        if (error) {
            ready.reject(error)
            read?.reject(error)
            writable?.reject(error)
            delivery?.reject(error)
        } else read?.resolve({done: true})
        read = writable = undefined
    }
    function abort(reason, kind) {
        if (terminal()) return
        const send = kind && state !== 'created'
        finish(reason)
        if (send) transmit(kind)
    }
    function activate() {
        if (state !== 'opening' && state !== 'created') throw new StreamError('Invalid attachment')
        state = 'active'
        arm(idle)
        ready.resolve()
    }
    function receive(kind, data) {
        if (terminal()) return
        if (kind === Frame.RESET) return abort('Stream reset')
        if (kind === Frame.CANCEL && !reader) return abort('Stream cancelled')
        if (state === 'opening' && kind === Frame.ACCEPT) return activate()
        if (state !== 'active') return abort('Unexpected frame', Frame.RESET)
        if (kind === Frame.FIN && reader) return finish()
        if (kind === Frame.CREDIT && !reader && !credit) {
            credit = true
            writable?.resolve()
            return
        }
        if (kind === Frame.DATA && reader && read && data.length <= limit) {
            let value
            try {
                value = decode(schema, item, data, {...codec, bounded:true})
            } catch { return abort('Invalid stream item', Frame.RESET) }
            arm(idle)
            read.resolve({done:false, value})
            read = undefined
            return
        }
        abort('Stream protocol violation', Frame.RESET)
    }

    async function next() {
        if (reading) throw new StreamError('Concurrent read')
        reading = true
        try {
            await ready.promise
            if (error) throw error
            if (terminal()) return {done:true}
            const pending = read = Promise.withResolvers()
            transmit(Frame.CREDIT)
            return await pending.promise
        } finally { reading = false }
    }
    async function send(value, end) {
        if (writing) throw new StreamError('Concurrent write')
        writing = true
        try {
            if (terminal()) throw error ?? new StreamError('Stream completed')
            const bytes = end ? undefined : encode(schema, item, value, {...codec, bounded:true})
            if (bytes && bytes.length > limit) throw new StreamError('Item too large')
            await ready.promise
            if (error) throw error
            if (!end && !credit) {
                writable = Promise.withResolvers()
                await writable.promise
                writable = undefined
            }
            if (error) throw error
            credit = false
            const pending = delivery = Promise.withResolvers()
            Promise.resolve(transmit(end ? Frame.FIN : Frame.DATA, bytes)).then(pending.resolve, pending.reject)
            await pending.promise
            if (error) throw error
            if (end) finish()
            else arm(idle)
        } finally { delivery = undefined; writing = false }
    }

    const handle = Object.freeze({
        get state() { return state },
        ready: ready.promise,
        ...(reader ? {
            next,
            cancel: () => abort('Stream cancelled', Frame.CANCEL),
            async return() { this.cancel(); return {done:true} },
            [Symbol.asyncIterator]() { return this }
        } : {
            write: value => send(value, false),
            close: () => send(undefined, true),
            reset: () => abort('Stream reset', Frame.RESET)
        })
    })
    return {
        handle, receive, abort, activate,
        register(opening) {
            if (opening) state = 'opening'
            arm(ttl)
        }
    }
}
