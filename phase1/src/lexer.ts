export type Token = {
  kind: 'identifier' | 'integer' | 'symbol' | 'eof'
  text: string
  line: number
  column: number
}

export class SchemaError extends SyntaxError {
  line: number
  column: number
  constructor(message: string, token: Pick<Token, 'line' | 'column'>) {
    super(`${token.line}:${token.column}: ${message}`)
    this.line = token.line
    this.column = token.column
  }
}

export function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  const lexeme = /\/\/[^\r\n]*|\r\n|[\r\n]|[^\S\r\n]+|[A-Za-z_]\w*|[0-9]+|[=:{},()[\]@]/y
  let offset = 0, line = 1, column = 1
  while (offset < source.length) {
    lexeme.lastIndex = offset
    const match = lexeme.exec(source)
    if (!match) throw new SchemaError('Unexpected character ' + JSON.stringify(source[offset]), {line, column})
    const text = match[0]
    offset += text.length
    if (text.startsWith('\r') || text.startsWith('\n')) {
      line++
      column = 1
      continue
    }
    if (!/^\s/.test(text) && !text.startsWith('//')) {
      const kind = /^[A-Za-z_]/.test(text) ? 'identifier' : /^\d/.test(text) ? 'integer' : 'symbol'
      tokens.push({kind, text, line, column})
    }
    column += text.length
  }
  tokens.push({kind:'eof', text:'', line, column})
  return tokens
}
