import { createRequire } from 'node:module'

// Native feature packages receive the host's CommonJS resolver.
const requireModule = typeof require === 'function' ? require : createRequire(import.meta.url)
let parser: typeof import('cheerio').load

/** HTML parsing is needed only for document or web content. */
export const load: typeof import('cheerio').load = (...args) => {
  parser ??= (requireModule('cheerio') as typeof import('cheerio')).load
  return parser(...args)
}
