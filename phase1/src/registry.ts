// Portable registry rules. The adapter commits each named operation atomically.
export function prefix(input: string) {
  if (typeof input !== 'string' || !/^[\da-f:]+\/64$/i.test(input)) throw Error('Expected IPv6 /64 prefix')
  const raw = input.slice(0,-3)
  const canonical = new URL('http://['+raw+']/').hostname.slice(1,-1)
  const [head, tail] = canonical.split('::')
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : []
  const words = canonical.includes('::') ? [...left,...Array(8-left.length-right.length).fill('0'),...right] : left
  if (words.slice(4).some(x => x !== '0')) throw Error('Prefix has host bits')
  return canonical+'/64'
}
export function address(net: string, id: number) {
  const [head, tail] = net.slice(0,-3).split('::')
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : []
  const network = [...left,...Array(8-left.length-right.length).fill('0'),...right].slice(0,4)
  const host = BigInt(id).toString(16).padStart(16,'0').match(/.{4}/g)!
  return new URL('http://['+[...network,...host].join(':')+']/').hostname.slice(1,-1)
}
export function metadata(input: any) {
  const { type='', tags=[], lifecycle='' } = input
  if ([type,lifecycle].some(x => typeof x !== 'string' || !x.isWellFormed() || x.length > 2048) ||
      !Array.isArray(tags) || tags.length > 64 || tags.some(x => typeof x !== 'string' || !x.isWellFormed() || x.length > 255)) throw Error('Invalid metadata')
  return {type,tags:[...new Set(tags)],lifecycle}
}
export interface RegistryStore {
  snapshot(): {owner:string,revision:number,resources:any[]}
  state(): any
  records(owner?: string): any[]
  events(after: number, limit: number): any[]
  vector(): Record<string,number>
  mutate(action: string, id: number, data: any): any
  apply(owner: string, events: any[]): void
  install(owner: string, revision: number, rows: any[]): void
  claims(): any[]
  observe(owner: string, claim: any): void
}
