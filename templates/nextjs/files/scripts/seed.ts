// In the create-typesense-app repo, this file is generated from scripts/seed/seed.ts
// by `npm run generate`. Edit that file instead.
// Run npm run seed to reload the local dataset. Only the books demo is recreated.
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
// Normalize book records before sampling and indexing, including file upserts.
// Keep all other strings (especially document IDs) as supplied.
function trimBookAuthors(book: Record<string, unknown>) {
  if (typeof book.title === 'string' && Array.isArray(book.authors)) {
    book.authors = book.authors.map((name: unknown) =>
      typeof name === 'string' ? name.trim() : name,
    )
  }
  return book
}

// The sample selects a schema. Later rows must still fit that schema, including array items.
function fits(value: unknown, type?: string): boolean {
  if (value === null) return true
  if (type === 'geopoint')
    return (
      Array.isArray(value) &&
      value.length === 2 &&
      value.every(
        (v, i) =>
          typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= (i === 0 ? 90 : 180),
      )
    )
  if (type && type.endsWith('[]') !== Array.isArray(value)) return false
  if (Array.isArray(value))
    return value.every((item) => typeof item !== 'object' && fits(item, type?.replace('[]', '')))
  if (typeof value === 'object') return false
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
  )
    return false
  if (type === 'float' && typeof value === 'number' && Number.isInteger(value))
    return Math.fround(value) === value
  if (type === 'int32' || type === 'int64')
    return (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      (type === 'int64' || (value >= -2147483648 && value <= 2147483647))
    )
  return true
}

// JSON strings can contain U+2028 and U+2029. Only LF separates JSONL records.
async function* jsonLines(input: AsyncIterable<string>) {
  let first = true
  let pending = ''
  for await (const chunk of input) {
    const lines = (first ? chunk.replace(/^\uFEFF/, '') : chunk).split('\n')
    first = false
    lines[0] = pending + lines[0]
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) yield line
  }
  if (pending.trim()) yield pending
}

type Config = {
  dataset?: string
  collections: {
    name: string
    schema: { name: string; fields: { name: string; type: string }[] }
  }[]
}
type StoredKeys = { keys?: { id: number; description: string; value_prefix: string }[] }
type Request = (
  method: string,
  endpoint: string,
  body?: string,
  contentType?: string,
) => Promise<string>

/** The env file the framework reads, and the prefix that makes a variable public. */
const ENV_FILE = '.env.local'
const PUBLIC_PREFIX = 'NEXT_PUBLIC_'

/**
 * Tags the browser-safe key so this script can find its own and avoid piling up a
 * new one on every run. Must match what create-typesense-app uses.
 */
const SEARCH_KEY_DESCRIPTION = 'create-typesense-app search-only key'
const SEARCH_KEY_VAR = `${PUBLIC_PREFIX}TYPESENSE_SEARCH_ONLY_API_KEY`

/**
 * Reads the env file into process.env.
 *
 * Hand-rolled rather than using a library or Node's --env-file so this script
 * runs the same way on every Node version the project might be on.
 */
async function loadEnv(file: string): Promise<void> {
  const contents = await readFile(file, 'utf8').catch(() => '')
  for (const line of contents.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (match === null) continue
    const [, name, rawValue = ''] = match
    if (name !== undefined && process.env[name] === undefined) {
      process.env[name] = rawValue.trim()
    }
  }
}

async function main(): Promise<void> {
  await loadEnv(ENV_FILE)

  const config = JSON.parse(await readFile('typesense.config.json', 'utf8')) as Config
  const collection = config.collections[0]
  if (collection === undefined) {
    throw new Error('typesense.config.json lists no collections. Re-run create-typesense-app.')
  }
  const collectionName = collection.name

  const host = process.env[`${PUBLIC_PREFIX}TYPESENSE_HOST`] ?? 'localhost'
  const port = process.env[`${PUBLIC_PREFIX}TYPESENSE_PORT`] ?? '8108'
  const protocol = process.env[`${PUBLIC_PREFIX}TYPESENSE_PROTOCOL`] ?? 'http'
  const baseUrl = `${protocol}://${host}:${port}`

  const compose = (...args: string[]) =>
    execFileSync('docker', ['compose', ...args], { encoding: 'utf8' }).trim()
  if (host !== '127.0.0.1' || baseUrl !== `http://${compose('port', 'typesense', '8108')}`)
    throw new Error('Start this project’s local Docker server before seeding.')
  // Compose returns as soon as the container starts, before the index is ready.
  const deadline = Date.now() + 60_000
  while (true) {
    const ready = await fetch(`${baseUrl}/health`, {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    }).then(
      (r) => r.ok,
      () => false,
    )
    if (ready) break
    if (Date.now() >= deadline)
      throw new Error('Timed out waiting for local Typesense to become healthy.')
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const adminApiKey = compose('exec', '-T', 'typesense', 'cat', '/run/typesense/key')
  if (!/^[a-zA-Z0-9_-]+$/.test(collectionName)) throw new Error('Invalid collection name.')

  async function typesense(
    method: string,
    endpoint: string,
    body?: string,
    contentType = 'application/json',
  ): Promise<string> {
    const response = await fetch(`${baseUrl}${endpoint}`, {
      method,
      redirect: 'error',
      headers: { 'X-TYPESENSE-API-KEY': adminApiKey, 'Content-Type': contentType },
      body,
    })
    const text = await response.text()
    // 404 is fine: dropping a collection that is not there yet.
    if (!response.ok && !(response.status === 404 && (method === 'DELETE' || method === 'GET'))) {
      throw new Error(`Typesense replied ${response.status} to ${method} ${endpoint}: ${text}`)
    }
    return text
  }

  const datasetPath = path.join('data', config.dataset ? 'documents.jsonl' : 'books.jsonl')
  const input = createReadStream(datasetPath, { encoding: 'utf8' })
  await new Promise<void>((resolve, reject) => {
    input.once('open', () => resolve())
    input.once('error', reject)
  })
  const endpoint = `/collections/${collectionName}`
  if (!config.dataset && collectionName !== 'books')
    throw new Error('Only the bundled books demo can be recreated.')
  const existing = JSON.parse(await typesense('GET', endpoint))
  if (existing.name && existing.name !== collectionName)
    throw new Error('Refusing to seed through a collection alias.')
  if (!config.dataset && existing.name) {
    if (existing.metadata?.['create-typesense-app'] !== 'books-demo')
      throw new Error('Refusing to replace a collection not created by the books demo.')
    await typesense('DELETE', endpoint)
  }
  if (!existing.name || !config.dataset) {
    const schema = config.dataset
      ? collection.schema
      : { ...collection.schema, metadata: { 'create-typesense-app': 'books-demo' } }
    await typesense('POST', '/collections', JSON.stringify(schema))
  }
  const fields: { name: string; type: string }[] =
    existing.name && config.dataset ? existing.fields : collection.schema.fields
  const types = new Map(fields.map((f) => [f.name, f.type]))
  let imported = 0,
    failed = 0
  const batch: string[] = []
  async function flush() {
    if (!batch.length) return
    const result = await typesense(
      'POST',
      `${endpoint}/documents/import?action=upsert`,
      batch.join('\n'),
      'text/plain',
    )
    for (const line of result.trim().split('\n')) {
      if (JSON.parse(line).success) imported++
      else failed++
    }
    batch.length = 0
  }
  for await (const line of jsonLines(input)) {
    let doc: Record<string, unknown>
    try {
      doc = JSON.parse(line)
      if (config.dataset) {
        if (
          !doc ||
          typeof doc.id !== 'string' ||
          !doc.id ||
          typeof doc !== 'object' ||
          Array.isArray(doc) ||
          !Object.entries(doc).every(([key, value]) => fits(value, types.get(key)))
        ) {
          failed++
          continue
        }
      }
    } catch {
      failed++
      continue
    }
    batch.push(JSON.stringify(trimBookAuthors(doc)))
    if (batch.length === 500) await flush()
  }
  await flush()
  console.log(`${imported} imported, ${failed} failed`)
  if (config.dataset && failed)
    console.error(
      'Check that each seed row has a stable, nonempty string id and matches the collection schema.',
    )
  if (!imported) throw new Error('No documents indexed.')
  if (failed) process.exitCode = 1

  await ensureSearchOnlyKey(typesense, collectionName)

  console.log('Done.')
}

/**
 * Makes sure the browser still has a working key, recreating it if it is gone.
 *
 * `docker compose down --volumes` deletes API keys along with the index, and
 * Typesense only ever reveals a key's value at creation time — so a wiped key
 * cannot be recovered, only replaced. Without this the app would come back with a
 * 401 that no amount of reseeding fixed.
 *
 * Note what the key is allowed to do: search documents, in one collection. That is
 * the only key the browser ever receives.
 */
async function ensureSearchOnlyKey(typesense: Request, collectionName: string): Promise<void> {
  const configured = process.env[SEARCH_KEY_VAR] ?? ''

  const { keys = [] } = JSON.parse(await typesense('GET', '/keys')) as StoredKeys
  const ours = keys.filter(
    (key) =>
      key.description === SEARCH_KEY_DESCRIPTION ||
      key.description === `${SEARCH_KEY_DESCRIPTION} for ${path.basename(process.cwd())}`,
  )

  // Typesense exposes only a prefix of an existing key, which is enough to tell
  // whether the one in the env file is still the live one.
  const stillValid =
    configured !== '' && ours.some((key) => configured.startsWith(key.value_prefix))
  if (stillValid) return

  for (const key of ours) {
    await typesense('DELETE', `/keys/${key.id}`)
  }

  const created = JSON.parse(
    await typesense(
      'POST',
      '/keys',
      JSON.stringify({
        description: SEARCH_KEY_DESCRIPTION,
        actions: ['documents:search'],
        collections: [collectionName],
      }),
    ),
  ) as { value?: unknown }

  if (typeof created.value !== 'string' || created.value === '') {
    throw new Error('Typesense created a search-only key but returned no value for it.')
  }

  const contents = await readFile(ENV_FILE, 'utf8').catch(() => '')
  const line = `${SEARCH_KEY_VAR}=${created.value}`
  const lines = contents === '' ? [] : contents.replace(/\n+$/, '').split('\n')
  const index = lines.findIndex((existing) => existing.startsWith(`${SEARCH_KEY_VAR}=`))
  if (index === -1) lines.push(line)
  else lines[index] = line
  await writeFile(ENV_FILE, `${lines.join('\n')}\n`, 'utf8')

  console.log(`  created a new search-only key and updated ${ENV_FILE}`)
  console.log('    (restart the dev server so it picks up the new value)')
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
