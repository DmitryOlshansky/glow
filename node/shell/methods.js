import {inspect,writerItems,argumentsFor,example,format,typeName} from '/node/src/explorer.js'

const el = id => document.getElementById(id)

export function methodExplorer(node,refresh) {
    let schema, resource, current, declaringId, controller
    const output = el('result')
    function stop() {
        controller?.abort()
        controller = undefined
        el('invoke').disabled = false
        el('cancel').hidden = true
    }
    function view(methods) {
        if (!methods && controller) el('cancel').click()
        el('journal').hidden = el('refresh').hidden = methods
        el('explorer').hidden = !methods
        el('methodView').setAttribute('aria-pressed',String(methods))
        el('journalView').setAttribute('aria-pressed',String(!methods))
    }
    el('methodView').onclick = () => view(true)
    el('journalView').onclick = () => { view(false); refresh() }
    el('cancel').onclick = () => {
        stop()
        output.textContent = 'Stopped waiting. The provider may have processed the call.'
    }

    function choose(entry,button) {
        stop()
        current = entry.method
        declaringId = entry.declaringId
        for (const item of el('methods').children) item.setAttribute('aria-pressed',String(item === button))
        el('declaring').textContent = typeName(entry.declaring)+' · '+current.id
        el('params').replaceChildren(...current.params.map(param => {
            const label = document.createElement('label')
            label.textContent = param.name+' · '+param.constraint
            const input = document.createElement('input')
            input.placeholder = param.constraint === 'u64' ? 'Constant' : 'Firefly type, e.g. String'
            label.append(input)
            return label
        }))
        el('writer').hidden = entry.result.name !== 'Writer'
        el('items').value = '[]'
        el('args').value = format(example(schema,{kind:'struct',fields:entry.fields}))
        el('resultType').textContent = typeName(entry.result)
        output.className = ''
        output.textContent = 'Ready to invoke '+current.name
        el('invoke').textContent = 'Invoke '+current.name
    }

    el('invoke').onclick = async () => {
        controller = new AbortController()
        const {signal} = controller
        el('invoke').disabled = true
        el('cancel').hidden = false
        output.className = ''
        output.textContent = 'Calling…'
        try {
            const actuals = current.params.map((p,i) => {
                const text = el('params').children[i].querySelector('input').value.trim()
                if (!text) throw Error('Specify '+p.name)
                return p.constraint === 'u64' ? BigInt(text) : text
            })
            const op = await schema.call(resource.type,current.name,actuals,declaringId)
            if (signal.aborted) return
            el('resultType').textContent = typeName(op.result)
            const args = argumentsFor(schema,op,el('args').value)
            if (op.result.name === 'Writer' && el('writer').hidden) {
                el('writer').hidden = false
                throw Error('Specify writer items before invoking')
            }
            const items = op.result.name === 'Writer' && writerItems(schema,op.result.args[0],el('items').value)
            if (!schema.satisfies(['Reader','Writer'].includes(op.result.name) ? op.result.args[0] : op.result,'NoEndpoints'))
                throw Error('Nested stream endpoints require a custom client')
            const value = await node.call(resource,current.name,args,{actuals,signal,declaringId})
            if (op.result.name === 'Reader') {
                if (signal.aborted) return value.cancel()
                signal.addEventListener('abort',() => value.cancel(),{once:true})
                output.replaceChildren()
                let count = 0, size = 0
                for await (const item of value) {
                    if (signal.aborted) return
                    const line = format(item)
                    size += line.length
                    if (count >= 1024 || size > 1048576) {
                        output.append('Display limit reached.')
                        return
                    }
                    output.append(String(count++)+'  '+line+'\n')
                }
                if (!signal.aborted) output.append('Complete · '+count+' items')
            } else if (op.result.name === 'Writer') {
                if (signal.aborted) return value.reset()
                signal.addEventListener('abort',() => value.reset(),{once:true})
                try {
                    for (const item of items) await value.write(item)
                    await value.close()
                } catch (error) {
                    value.reset()
                    throw error
                }
                if (!signal.aborted) output.textContent = 'Complete · '+items.length+' items written'
            } else if (!signal.aborted) output.textContent = format(value)
        } catch (error) {
            if (signal.aborted) return
            output.className = 'error'
            output.textContent = error.message
        } finally {
            if (!signal.aborted) stop()
        }
    }

    return next => {
        stop()
        resource = next
        if (next) schema = node.schemaFor(next)
        const journal = resource?.type === 'Log[String]'
        el('views').hidden = !journal
        view(!!resource && !journal)
        el('methods').replaceChildren()
        el('invokePanel').hidden = true
        if (!resource) return
        el('owner').textContent = resource.owner
        el('typeId').textContent = resource.typeId
        try {
            const entries = inspect(schema,resource)
            if (!entries.length) throw Error('No methods declared')
            for (const entry of entries) {
                const button = document.createElement('button')
                button.textContent = entry.label
                button.onclick = () => choose(entry,button)
                el('methods').append(button)
            }
            el('invokePanel').hidden = false
            el('methods').firstChild.click()
        } catch (error) {
            el('methods').textContent = 'Inspection unavailable · '+error.message
            el('invokePanel').hidden = true
        }
    }
}
