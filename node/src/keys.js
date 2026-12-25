// Physical KeyboardEvent.code values. Never pass arbitrary event names to Blender.
const codes = new Map(Object.entries({
    ShiftLeft:'LEFT_SHIFT',ShiftRight:'RIGHT_SHIFT',ControlLeft:'LEFT_CTRL',ControlRight:'RIGHT_CTRL',
    AltLeft:'LEFT_ALT',AltRight:'RIGHT_ALT',MetaLeft:'OSKEY',MetaRight:'OSKEY',
    Enter:'RET',Escape:'ESC',Space:'SPACE',Tab:'TAB',Backspace:'BACK_SPACE',Delete:'DEL',
    ArrowUp:'UP_ARROW',ArrowDown:'DOWN_ARROW',ArrowLeft:'LEFT_ARROW',ArrowRight:'RIGHT_ARROW',
    PageUp:'PAGE_UP',PageDown:'PAGE_DOWN',Home:'HOME',End:'END',Insert:'INSERT',Pause:'PAUSE',
    Minus:'MINUS',Equal:'EQUAL',Comma:'COMMA',Period:'PERIOD',Slash:'SLASH',Backslash:'BACK_SLASH',
    Semicolon:'SEMI_COLON',Quote:'QUOTE',Backquote:'ACCENT_GRAVE',BracketLeft:'LEFT_BRACKET',
    BracketRight:'RIGHT_BRACKET',NumpadAdd:'NUMPAD_PLUS',NumpadSubtract:'NUMPAD_MINUS',
    NumpadMultiply:'NUMPAD_ASTERIX',NumpadDivide:'NUMPAD_SLASH',NumpadDecimal:'NUMPAD_PERIOD',
    NumpadEnter:'NUMPAD_ENTER'
}))
for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') codes.set('Key'+letter,letter)
for (const [i,name] of 'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE'.split(' ').entries()) {
    codes.set('Digit'+i,name)
    codes.set('Numpad'+i,'NUMPAD_'+i)
}
for (let i=1;i<=24;i++) codes.set('F'+i,'F'+i)
export const blenderKey = code => codes.get(code)
export const modifiers = [['Shift','shiftKey'],['Control','ctrlKey'],['Alt','altKey'],['Meta','metaKey']]

export function modifierFlags(keys) {
    return modifiers.map(([name])=>keys.has(name+'Left') || keys.has(name+'Right'))
}

// Reconcile modifiers already held when the canvas gained focus. Synthetic
// Shift/Ctrl for navigation lasts only through the corresponding drag.
export function keyboard(send) {
    const held = new Set()
    function change(code,down,text='') {
        if (held.has(code) === down) return
        if (down) held.add(code)
        else held.delete(code)
        send(5,{code,down,text})
    }
    function sync(event,synthetic,except) {
        for (const [name,flag] of modifiers) {
            if (name === except) continue
            const left = name+'Left', right = name+'Right'
            if (event[flag] || name === synthetic) {
                if (!held.has(right)) change(left,true)
            } else {
                change(left,false)
                change(right,false)
            }
        }
    }
    function key(event,down,synthetic) {
        const {code,key} = event
        if (!blenderKey(code) || event.isComposing) return
        // Leave browser navigation and an accessible path out of the viewport.
        if (down && ((event.metaKey && ['KeyL','KeyT','KeyW','KeyQ','KeyR'].includes(code)) ||
            (code === 'Tab' && (event.shiftKey || event.ctrlKey || event.metaKey)))) return
        event.preventDefault()
        if (event.repeat) return
        const modifier = modifiers.find(([name])=>code.startsWith(name))?.[0]
        sync(event,synthetic,modifier)
        const text = down && !event.ctrlKey && !event.metaKey && /^[ -~]$/.test(key) ? key : ''
        if (!down && modifier && modifier === synthetic) return
        change(code,down,text)
        // macOS may consume keyup events for Command shortcuts.
        if (modifier === 'Meta' && !down)
            for (const other of held)
                if (!modifiers.some(([name])=>other.startsWith(name))) change(other,false)
    }
    return {key,sync,clear:()=>held.clear()}
}
