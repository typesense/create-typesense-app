import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, stat, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { trimBookAuthors } from '../util/trimBookAuthors.js'
import { fits } from '../util/fits.js'
import { jsonLines } from '../util/jsonLines.js'
import type { TypesenseClient } from '../util/typesense.js'
import type { RunState } from '../util/state.js'
import type { CollectionSchema } from './collection.js'
import { ensureGitIgnored } from './env.js'
import { inferSearchConfig, isRangeField, usableField } from './searchConfig.js'
import { parseImportResponse } from './seed.js'

type Doc = Record<string, unknown>
export interface Dataset {
  file: string
  schema: CollectionSchema
  samples: Doc[]
  runId?: string
}

// Bind retry IDs to one input and one unfinished project, without buffering JSONL.
export async function importRun(file: string, previous?: RunState['importRun']) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const digest = hash.digest('hex')
  if (previous && previous.digest !== digest)
    throw new Error(
      'The data file changed. Resume with the original contents or use a fresh directory.',
    )
  return previous ?? { id: randomUUID(), digest }
}

function scalar(value: unknown): string {
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'string') return 'string'
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Flatten nested objects and use primitive values or arrays.')
  if (!Number.isInteger(value)) return 'float'
  if (!Number.isSafeInteger(value))
    throw new Error('Quote integers outside the safe JavaScript range.')
  return value >= -2147483648 && value <= 2147483647 ? 'int32' : 'int64'
}

function combine(types: string[], name: string) {
  const unique = new Set(types)
  if (unique.size === 1) return types[0] as string
  const array = types[0]?.endsWith('[]')
  const numeric = ['int32', 'int64', 'float'].map((t) => (array ? `${t}[]` : t))
  if (types.some((t) => !numeric.includes(t)))
    throw new Error(`Incompatible types in field ${name}: ${[...unique].join(', ')}`)
  return numeric.reverse().find((t) => unique.has(t)) as string
}

export function inferSchema(name: string, docs: Doc[]): CollectionSchema {
  const fields: CollectionSchema['fields'] = []
  for (const key of new Set(docs.flatMap((doc) => Object.keys(doc)))) {
    if (key === 'id') continue
    if (!usableField(key))
      throw new Error(
        `Rename field ${JSON.stringify(key)} before importing. Use a nonempty name without surrounding whitespace, reserved names or search operators.`,
      )
    const values = docs.flatMap((doc) =>
      Object.hasOwn(doc, key) && doc[key] != null ? [doc[key]] : [],
    )
    const types = values.flatMap((v) =>
      Array.isArray(v) ? v.map((x) => `${scalar(x)}[]`) : [scalar(v)],
    )
    if (!types.length) continue
    const type = combine(types, key)
    const flattened = values.flat()
    if ((type === 'float' || type === 'float[]') && flattened.some((v) => !fits(v, 'float')))
      throw new Error(
        `Field "${key}" mixes decimals with integers that lose precision as Typesense floats. Use separate fields or quote all values.`,
      )
    const distinct = new Set(flattened).size
    const number = ['int32', 'int64', 'float'].includes(type)
    const categorical =
      type.startsWith('string') &&
      distinct <= 100 &&
      (distinct < flattened.length || type === 'string[]') &&
      flattened.every((v) => String(v).length <= 80)
    fields.push({
      name: key,
      type,
      optional: values.length < docs.length,
      facet: distinct > 1 && (categorical || (number && isRangeField(key))),
      ...(number ? { sort: true } : {}),
    })
  }
  return { name, fields }
}

async function* records(file: string): AsyncGenerator<unknown> {
  if (/\.json$/i.test(file)) {
    if ((await stat(file)).size > 50 * 1024 * 1024)
      throw new Error('JSON exceeds 50 MiB. Convert to JSONL for streaming.')
    const array: unknown = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (!Array.isArray(array))
      throw new Error('Expected a JSON array. Use .jsonl for one object per line.')
    yield* array
    return
  }
  for await (const line of jsonLines(createReadStream(file, { encoding: 'utf8' }))) {
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      record = null
    }
    yield record
  }
}

function documentOf(record: unknown): Doc | undefined {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return
  const doc = record as Doc
  if (doc.id != null) {
    if (typeof doc.id !== 'string' && !Number.isSafeInteger(doc.id)) return
    doc.id = String(doc.id)
    if (!doc.id) return
  } else delete doc.id
  return trimBookAuthors(doc)
}

export function validateCollectionName(name: string): string | undefined {
  if (!/^[a-zA-Z0-9_-]+$/.test(name))
    return 'Use letters, digits, underscores or dashes for the collection name.'
}

export async function prepareDataset(
  file: string,
  collection?: string,
  upsert = false,
): Promise<Dataset> {
  if (!/\.jsonl?$/i.test(file)) throw new Error('Use a .json or .jsonl file.')
  const name = collection ?? path.parse(file).name.replace(/[^a-zA-Z0-9_-]+/g, '_')
  const problem = validateCollectionName(name)
  if (problem) throw new Error(`--collection: ${problem}`)
  const samples: Doc[] = []
  const sampledIds = new Set<string>()
  for await (const record of records(file)) {
    const doc = documentOf(record)
    if (!doc) continue
    if (!upsert && typeof doc.id === 'string') {
      if (sampledIds.has(doc.id)) continue
      sampledIds.add(doc.id)
    }
    samples.push(doc)
    if (samples.length === 500) break
  }
  if (!samples.length) throw new Error(`No valid documents in ${file}`)
  const schema = inferSchema(name, samples)
  return { file, schema, samples }
}

function compatible(source: string, target: string) {
  if (source === target) return true
  if (target === 'geopoint') return ['int32[]', 'int64[]', 'float[]'].includes(source)
  if (source.endsWith('[]') !== target.endsWith('[]')) return false
  const widths = ['int32', 'int64', 'float']
  const from = widths.indexOf(source.replace('[]', ''))
  return from >= 0 && widths.indexOf(target.replace('[]', '')) > from
}

class CollectionExistsError extends Error {}

async function destinationSchema(
  client: TypesenseClient,
  schema: CollectionSchema,
  upsert: boolean,
  samples: Doc[] = [],
  runId?: string,
) {
  if (!(await client.collectionExists(schema.name))) return undefined
  const current = await client.getCollection(schema.name)
  if (current.name !== schema.name)
    throw new Error('Import into a collection directly, not an alias.')
  if (!upsert && !(runId && current.metadata?.['cta-import'] === runId))
    throw new CollectionExistsError(
      `${schema.name} already exists. Choose another --collection or use --upsert to replace matching documents.`,
    )
  const incompatible = schema.fields.filter((f) => {
    const named = current.fields.filter((other) => other.name === f.name)
    const concrete = named.find((other) => other.type !== 'auto')
    if (concrete) return !compatible(f.type, concrete.type)
    return (
      !named.length && !current.fields.some((other) => other.name === '.*' && other.type === 'auto')
    )
  })
  const missing = current.fields.filter(
    (f) =>
      f.name !== '.*' &&
      !f.optional &&
      !f.embed &&
      !schema.fields.some((other) => other.name === f.name) &&
      !(
        f.type.endsWith('[]') &&
        samples.length &&
        samples.every((doc) => {
          const value = doc[f.name]
          return Array.isArray(value) && value.length === 0
        })
      ),
  )
  if (incompatible.length || missing.length)
    throw new Error(
      'Incompatible collection fields: ' +
        [...incompatible, ...missing].map((f) => f.name).join(', '),
    )
  // An empty auto schema gains its concrete fields on the first import.
  const dynamic = current.fields.some((f) => f.type === 'auto')
  inferSearchConfig(
    dynamic
      ? {
          ...current,
          fields: [
            ...current.fields,
            ...schema.fields.filter(
              (f) =>
                !current.fields.some((other) => other.name === f.name && other.type !== 'auto'),
            ),
          ],
        }
      : current,
  )
  return current
}

export async function checkDestination(
  client: TypesenseClient,
  schema: CollectionSchema,
  upsert: boolean,
  samples: Doc[] = [],
  runId?: string,
) {
  return !!(await destinationSchema(client, schema, upsert, samples, runId))
}

// Read-only preflight. Interactive callers must confirm the proposed mode before writing.
export async function planImport(
  client: TypesenseClient,
  data: Dataset,
  upsert: boolean,
  interactive: boolean,
) {
  try {
    const exists = await checkDestination(client, data.schema, upsert, data.samples, data.runId)
    return { data, upsert, overwrite: exists && upsert }
  } catch (error) {
    if (!interactive || !(error instanceof CollectionExistsError)) throw error
    // Upserts include repeated IDs in schema inference, just like --upsert.
    const candidate = await prepareDataset(data.file, data.schema.name, true)
    candidate.runId = data.runId
    await checkDestination(client, candidate.schema, true, candidate.samples, candidate.runId)
    return { data: candidate, upsert: true, overwrite: true }
  }
}

export const LOCAL_DATA = 'documents.jsonl'
export async function importDataset(
  client: TypesenseClient,
  data: Dataset,
  upsert: boolean,
  dir?: string,
) {
  const { schema, file } = data
  const existing = await destinationSchema(client, schema, upsert, data.samples, data.runId)
  const types = new Map(
    [...schema.fields, ...(existing?.fields ?? []).filter((f) => f.type !== 'auto')].map((f) => [
      f.name,
      f.type,
    ]),
  )
  const replay = existing && !upsert ? new Set<string>() : undefined
  let outstanding = existing?.num_documents ?? 0
  let row = 0
  // Replace the local copy only after importing, even if it is also the input.
  const destination = dir ? path.join(dir, 'data', LOCAL_DATA) : undefined
  const temporary = destination ? `${destination}.${randomUUID()}.tmp` : undefined
  let copy: Awaited<ReturnType<typeof open>> | undefined
  if (dir && temporary) {
    await ensureGitIgnored(path.join(dir, 'data'))
    await mkdir(path.join(dir, 'data'), { recursive: true })
    copy = await open(temporary, 'wx', 0o600)
  }
  let imported = 0,
    failed = 0
  const batch: string[] = []
  async function flush() {
    if (!batch.length) return
    const payload = batch.join('\n')
    const accepted: number[] = []
    const response = await client.importDocuments(
      schema.name,
      payload,
      upsert ? 'upsert' : 'create',
    )
    const result = parseImportResponse(response, accepted)
    if (result.imported + result.failed !== batch.length)
      throw new Error('Incomplete Typesense import response.')
    // A retry still uses create. A conflict counts only once, and only if
    // the stored row matches. Never overwrite edits made since interruption.
    if (replay && outstanding > 0) {
      const lines = response.trim().split('\n')
      for (const [i, line] of lines.entries()) {
        if (!outstanding) break
        const entry = JSON.parse(line)
        if (!entry.success && entry.code !== 409) continue
        const doc = JSON.parse(batch[i] as string)
        if (replay.has(doc.id)) continue
        replay.add(doc.id)
        if (entry.success) continue
        outstanding--
        if (isDeepStrictEqual(await client.getDocument(schema.name, doc.id), doc)) accepted.push(i)
      }
      accepted.sort((a, b) => a - b)
    }
    imported += accepted.length
    failed += batch.length - accepted.length
    if (copy && accepted.length)
      await copy.writeFile(`${accepted.map((i) => batch[i]).join('\n')}\n`)
    batch.length = 0
  }
  try {
    if (!existing)
      await client.createCollection(
        data.runId ? { ...schema, metadata: { 'cta-import': data.runId } } : schema,
      )
    for await (const record of records(file)) {
      row++
      const doc = documentOf(record)
      if (
        !doc ||
        !Object.entries(doc).every(
          ([key, value]) => usableField(key) && fits(value, types.get(key)),
        )
      ) {
        failed++
        continue
      }
      // Typesense's automatic integer IDs can collide with a later explicit ID.
      doc.id ??= data.runId
        ? data.runId.slice(0, 24) + row.toString(16).padStart(12, '0')
        : randomUUID()
      batch.push(JSON.stringify(doc))
      if (batch.length === 500) await flush()
    }
    await flush()
    if (!imported)
      throw new Error(
        `No documents imported. ${failed} failed. Check the input against the collection schema.`,
      )
    if (copy && temporary && destination) {
      await copy.close()
      await rename(temporary, destination)
    }
  } catch (error) {
    await copy?.close()
    if (temporary) await unlink(temporary).catch(() => undefined)
    throw error
  }
  return { imported, failed }
}
