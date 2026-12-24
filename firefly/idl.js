import {readFileSync} from 'node:fs'
import {compile, freeze, compatibility} from './src/idl/index.js'

const [command, ...paths] = process.argv.slice(2)
const read = path => readFileSync(path, 'utf8')
try {
    if (command === 'compare' && paths.length === 2) {
        const issues = compatibility(...paths.map(path => compile(read(path))))
        if (issues.length) throw Error(issues.join('\n'))
    } else if (paths.length && ['check', 'freeze'].includes(command)) {
        const [source, ...dependencies] = paths.map(read)
        if (command === 'freeze') process.stdout.write(freeze(source, dependencies))
        else compile(source, dependencies)
    } else throw Error('Usage: node idl.js check|freeze file [imports...] or node idl.js compare old new')
} catch (error) {
    console.error(error.message)
    process.exitCode = 1
}
