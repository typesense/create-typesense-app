import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Root of the installed package.
 *
 * Both the published `dist/*.js` and the `src/*.ts` used under vitest sit
 * exactly one directory below the package root, so one expression covers both
 * and there is no dev/prod branch to get wrong.
 */
export const packageRoot = fileURLToPath(new URL('../', import.meta.url))

export const templatesDir = path.join(packageRoot, 'templates')
export const dataDir = path.join(packageRoot, 'data')

// A JSON import emits an experimental warning on early Node 22 releases.
const metadata = createRequire(import.meta.url)('../package.json') as {
  version: string
  engines: { node: string }
}
export const packageVersion = metadata.version
export const nodeRange = metadata.engines.node
