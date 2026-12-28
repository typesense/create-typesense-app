import { isDeepStrictEqual } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HOST_VAR, PORT_VAR, PROTOCOL_VAR } from '../constants.js'
import { validateServerUrl } from '../cli.js'
import { TypesenseError, createTypesenseClient } from '../util/typesense.js'
import { agentFiles } from './agents.js'
import { readEnvFile } from './env.js'
import { inspectCollection, type InspectedCollection } from './existingServer.js'
import { COMPOSE_FILE } from './compose.js'
import { localKey } from './provision.js'
import {
  SEARCH_CONFIG_FILE,
  type SearchConfigFile,
  type RangeOption,
  type SearchField,
  sortFields,
  SPECIAL_SORTS,
  fieldLabel,
  isRangeField,
  usableField,
  isVector,
} from './searchConfig.js'

type Entry = SearchConfigFile['collections'][number]

function sortable(field: SearchField) {
  return field.sort ?? ['int32', 'int64', 'float', 'bool', 'geopoint'].includes(field.type)
}

// Normalize server defaults omitted by hand-written schemas, but compare all
// other field options so a rebuilt collection keeps its indexing behavior.
function fieldOptions(field: SearchField) {
  return {
    facet: false,
    optional: false,
    index: true,
    sort: sortable(field),
    infix: false,
    locale: '',
    stem: false,
    store: true,
    range_index: false,
    truncate_len: 100,
    stem_dictionary: '',
    symbols_to_index: [],
    token_separators: [],
    ...field,
  }
}

function family(type: string) {
  if (['int32', 'int64', 'float'].includes(type)) return 'number'
  if (type === 'string[]') return 'string'
  return type
}

export function mergeCollection(
  old: Entry,
  current: InspectedCollection,
  report: (line: string) => void,
) {
  const { name, search: custom } = old
  const before = new Map(old.schema.fields.map((f) => [f.name, f]))
  // Dropping a schema field can leave its old value in stored documents.
  // Samples alone must never resurrect a removed field on the next sync.
  const schemaFields = current.schema.fields
  const fields = new Map(schemaFields.map((f) => [f.name, f]))
  const available = (key: string) => fields.has(key) || !before.has(key)
  const fresh = current.search
  const added = [...fields.keys()].filter((key) => !before.has(key))
  const removed = [...before.keys()].filter((k) => !fields.has(k))
  const changed = [...fields.values()]
    .filter((f) => {
      const prev = before.get(f.name)
      return prev && !isDeepStrictEqual(fieldOptions(prev), fieldOptions(f))
    })
    .map((f) => f.name)
  // A field becoming optional shouldn't undo a deliberate exclusion.
  const discover = (k: string) => {
    const prev = before.get(k),
      now = fields.get(k)
    return (
      !prev ||
      (now &&
        (family(prev.type) !== family(now.type) || (prev.index === false && now.index !== false)))
    )
  }
  report(
    name +
      ' — ' +
      [
        ...added.map((k) => `+ ${k}`),
        ...removed.map((k) => `- ${k}`),
        ...changed.map((k) => `~ ${k}`),
        `${fields.size - added.length - changed.length} unchanged`,
      ].join(', '),
  )
  const merge = (
    list: string[],
    candidates: string[],
    eligible = candidates,
    include = discover,
  ) => [...new Set([...list.filter((k) => eligible.includes(k)), ...candidates.filter(include)])]
  const searchable = current.fields.filter(
    (f) =>
      f.index !== false &&
      (['string', 'string[]'].includes(f.type) || !!f.embed) &&
      f.name !== '.*',
  )
  const eligible = searchable.map((f) => f.name)
  const covers = (pattern: string, key: string) =>
    pattern.endsWith('*') ? key.startsWith(pattern.slice(0, -1)) : key.startsWith(`${pattern}.`)
  const patterns = custom.queryBy.filter((pattern) => eligible.some((key) => covers(pattern, key)))
  const queryBy = merge(
    custom.queryBy,
    fresh.queryBy,
    [...eligible, ...patterns],
    (key) => discover(key) && !patterns.some((pattern) => covers(pattern, key)),
  )
  if (!queryBy.length) queryBy.push(...fresh.queryBy)
  const title = available(custom.title) ? custom.title : fresh.title
  if (title !== custom.title) report(`Title field removed. Using ${title}`)
  const image =
    custom.image === null ||
    (available(custom.image) &&
      (!fields.has(custom.image) || fields.get(custom.image)?.type === 'string'))
      ? custom.image
      : fresh.image && available(fresh.image)
        ? fresh.image
        : null
  const newFacet = (k: string) => discover(k) || !before.get(k)?.facet
  const ranges: RangeOption[] = []
  for (const option of (custom.ranges ?? []) as (RangeOption | string)[]) {
    // Preserve explicit settings even for constant values and excluded timestamp names.
    const name = typeof option === 'string' ? option : option.field
    const field = fields.get(name)
    if (
      !field?.facet ||
      field.index === false ||
      !usableField(name) ||
      family(field.type.replace(/\[\]$/, '')) !== 'number' ||
      isVector(field)
    )
      continue
    ranges.push(
      typeof option === 'string'
        ? { field: name, label: fieldLabel(name), type: field.type }
        : { ...option, type: field.type },
    )
  }
  const waiting = (key: string) => newFacet(key) || old.pendingRanges?.includes(key)
  for (const r of fresh.ranges)
    if ((!custom.ranges || waiting(r.field)) && !ranges.some((x) => x.field === r.field))
      ranges.push(r)
  const pendingRanges = schemaFields
    .filter(
      (f) =>
        waiting(f.name) &&
        f.facet &&
        f.index !== false &&
        family(f.type) === 'number' &&
        usableField(f.name) &&
        isRangeField(f.name) &&
        !ranges.some((r) => r.field === f.name),
    )
    .map((f) => f.name)
  const sort = (custom.sort ?? fresh.sort).filter(
    (s) =>
      s.by === null ||
      [...sortFields(s.by)].every((key) => {
        if (!key) return false
        if (key.startsWith('$') || SPECIAL_SORTS.has(key)) return true
        const field = fields.get(key)
        return field && field.index !== false && field.sort !== false
      }),
  )
  for (const option of fresh.sort)
    if (
      option.by &&
      (discover(option.by.split(':')[0] ?? '') ||
        before.get(option.by.split(':')[0] ?? '')?.sort === false) &&
      !sort.some((s) => s.by === option.by)
    )
      sort.push(option)
  const display = custom.display.filter(available)
  for (const k of added)
    if (
      !isVector(fields.get(k)) &&
      !display.includes(k) &&
      k !== title &&
      k !== image &&
      k !== 'ratings_count' &&
      k !== '.*'
    )
      display.push(k)
  return {
    ...old,
    pendingRanges: pendingRanges.length ? pendingRanges : undefined,
    schema:
      !added.length &&
      !removed.length &&
      !changed.length &&
      (old.schema.default_sorting_field ?? '') === (current.schema.default_sorting_field ?? '')
        ? old.schema
        : {
            ...old.schema,
            name,
            fields: current.schema.fields,
            default_sorting_field: current.schema.default_sorting_field,
          },
    search: {
      ...custom,
      queryBy,
      title,
      image,
      display,
      facets: merge(
        custom.facets,
        fresh.facets,
        schemaFields.filter((f) => f.facet && f.index !== false).map((f) => f.name),
        newFacet,
      ),
      ranges,
      sort,
      perPage: custom.perPage ?? 20,
    },
  }
}

async function connection(dir: string) {
  for (const file of ['.env.local', '.env']) {
    const env = await readEnvFile(path.join(dir, file))
    const host = Object.keys(env).find((k) => k.endsWith(HOST_VAR))
    if (!host) continue
    const prefix = host.slice(0, -HOST_VAR.length)
    const url = `${env[prefix + PROTOCOL_VAR]}://${env[host]}:${env[prefix + PORT_VAR]}`
    if (validateServerUrl(url)) throw new Error(`Invalid Typesense connection in ${file}`)
    return url
  }
  throw new Error('Missing Typesense host, port or protocol in .env or .env.local.')
}

export async function syncProject(
  dir: string,
  key: string | undefined,
  dryRun = false,
  report: (line: string) => void = console.log,
  preferDocker = false,
) {
  const file = path.join(dir, SEARCH_CONFIG_FILE)
  const config = JSON.parse(await readFile(file, 'utf8')) as SearchConfigFile
  if ((config.version ?? 1) > 2 || !config.collections?.length)
    throw new Error('Unsupported or empty search configuration.')
  const url = await connection(dir)
  if ((preferDocker || !key) && url.startsWith('http://127.0.0.1:')) {
    const compose = await readFile(path.join(dir, COMPOSE_FILE), 'utf8').catch(() => '')
    if (
      compose.startsWith('# Generated by create-typesense-app.') &&
      compose.includes('/run/typesense/key')
    )
      key = await localKey(dir, url)
  }
  if (!key) throw new Error('Set TYPESENSE_API_KEY or pipe a read key with --api-key-stdin.')
  const client = createTypesenseClient(url, key)
  const collections = []
  for (const entry of config.collections) {
    const current = await inspectCollection(client, url, entry.name)
    const merged = mergeCollection(entry, current, report)
    // Let Typesense validate nested filter expressions instead of parsing its query language.
    for (const option of merged.search.sort) {
      if (!option.by || (!option.by.includes('_eval(') && !option.by.includes('$'))) continue
      try {
        await client.search(entry.name, { q: '*', per_page: '0', sort_by: option.by })
      } catch (error) {
        if (!(error instanceof TypesenseError && [400, 404].includes(error.status))) throw error
        report(`Removing invalid sort: ${option.label}`)
        merged.search.sort = merged.search.sort.filter((s) => s !== option)
      }
    }
    collections.push(merged)
  }
  const updated = { ...config, version: 2, collections }
  const files = await agentFiles(dir, updated)
  files.set(file, `${JSON.stringify(updated, null, 2)}\n`)
  for (const [target, contents] of files) {
    const previous = await readFile(target, 'utf8').catch(() => undefined)
    if (previous === contents) continue
    report((dryRun ? 'Would update ' : 'Updating ') + path.basename(target))
    if (!dryRun) await writeFile(target, contents)
  }
}
