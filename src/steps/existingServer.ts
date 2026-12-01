import path from 'node:path'
import type { ProjectConfig, ServerConfig } from '../config.js'
import { mapWithLimit } from '../util/limit.js'
import {
  createTypesenseClient,
  TypesenseError,
  type StoredAlias,
  type StoredCollection,
  type TypesenseClient,
} from '../util/typesense.js'
import { SEARCH_KEY_ID_VAR } from '../constants.js'
import { connectionEnvValues, writeEnvFile } from './env.js'
import { SEARCH_KEY_DESCRIPTION, searchOnlyKeySpec } from './keys.js'
import {
  ensureSearchConfigFile,
  fieldsFromDocuments,
  inferSearchConfig,
  mergeFields,
  type SearchConfig,
  type SearchField,
} from './searchConfig.js'
import { waitForHealth } from './server.js'

type ExistingServer = Extract<ServerConfig, { kind: 'byo' }>

/** Requests the CLI sends to an existing server at the same time, at most. */
const PARALLEL_REQUESTS = 8

/** With --yes and no --collections, the most collections the CLI takes on its own. */
const MAX_COLLECTIONS_WITHOUT_NAMES = 20

/** What the CLI does on a server it does not own. Shown before and after the run. */
export function existingServerNotice(url: string): string {
  return (
    `The CLI reads schemas and documents from ${url}, and creates one search-only API key ` +
    'there for the browser. It changes nothing else. It uses the admin key for this run ' +
    'only and does not save it.'
  )
}

/** Shown before the key prompt. */
export function adminKeyNeeds(): string {
  return (
    "Paste the server's admin key. The CLI uses it for this run only: to read the schemas,\n" +
    'and to create a search-only key for the browser, scoped to the collections you choose.\n' +
    'The admin key is not saved anywhere.'
  )
}

/**
 * Why a pasted admin key cannot be one, or `undefined`. A key is one line of
 * printable ASCII: anything else is a paste with more than the key in it, and
 * fetch would quote the whole value, key included, in its error.
 * The message never contains the key.
 */
export function adminKeyProblem(value: string): string | undefined {
  if (value === '') return "Paste the server's admin key."
  if (/[^\x21-\x7e]/.test(value)) {
    return 'The key has a space, a line break or a character that an API key never has. Give the key alone.'
  }
  return undefined
}

/**
 * A key the CLI cannot use, as opposed to a server that does not answer. The
 * prompt shows the message and asks for the key again.
 */
export class KeyRefusedError extends Error {}

const NOT_ADMIN =
  'Typesense refused this key, or it cannot manage API keys. Paste the admin key: the CLI ' +
  'needs it to create the search-only key for the browser.'

/**
 * Typesense reads each collection in a key's scope as a pattern: a key for
 * `prod.books` also searches `prodXbooks`, and escaping the dot does not help.
 * A name with any of these characters cannot be scoped to itself alone.
 */
const PATTERN_CHARACTERS = /[.*+?^${}()|[\]\\]/

export function scopesExactly(name: string): boolean {
  return !PATTERN_CHARACTERS.test(name)
}

export function patternMessage(names: string[]): string {
  return (
    `${names.map((name) => `"${name}"`).join(', ')} contain${names.length === 1 ? 's' : ''} a ` +
    'character that Typesense reads as a pattern in a key, so the browser key would also ' +
    'match other collections. Create an alias with only letters, digits, - and _, and choose ' +
    'that instead.'
  )
}

function refused(error: unknown): boolean {
  return error instanceof TypesenseError && (error.status === 401 || error.status === 403)
}

/** Listing keys needs `keys:*`, which is what creating the browser's key needs too. */
async function canManageKeys(client: TypesenseClient): Promise<boolean> {
  try {
    await client.listKeys()
    return true
  } catch (error) {
    if (refused(error)) return false
    throw error
  }
}

/** Throws KeyRefusedError unless the key can create the browser's key. */
export async function checkAdminKey(url: string, adminKey: string): Promise<void> {
  await waitForHealth(url, { timeoutMs: 10_000 })
  if (!(await canManageKeys(createTypesenseClient(url, adminKey)))) {
    throw new KeyRefusedError(NOT_ADMIN)
  }
}

export interface Listing {
  collections: StoredCollection[]
  aliases: StoredAlias[]
}

/** Every collection and alias on the server. A refused list means the key is not an admin key. */
export async function listCollections(client: TypesenseClient): Promise<Listing> {
  try {
    const [collections, aliases] = await Promise.all([
      client.listCollections(),
      client.listAliases(),
    ])
    return { collections, aliases }
  } catch (error) {
    if (refused(error)) throw new KeyRefusedError(NOT_ADMIN, { cause: error })
    throw error
  }
}

export interface ExistingServerResult {
  collection: string
  /** Documents the empty query finds, with the key the browser will hold. */
  found: number
}

export interface InspectedCollection {
  /** The collection or alias name the UI searches. */
  name: string
  documents: number
  /** The collection's schema. For an alias, its `name` is the collection the alias points to. */
  schema: StoredCollection
  /** The schema's fields plus those read off sample documents. */
  fields: SearchField[]
  search: SearchConfig
}

/**
 * Everything that can refuse the run, before the scaffold writes a file. Every
 * request here is a GET. No collections selected means every collection and
 * alias on the server.
 */
export async function inspectExistingServer(
  server: ExistingServer,
): Promise<InspectedCollection[]> {
  await checkAdminKey(server.url, server.adminKey)
  const client = createTypesenseClient(server.url, server.adminKey)

  // With --collections, the names are given, and listing would only add a failure.
  let names = server.collections
  if (names.length === 0) {
    const listing = await listCollections(client)
    names = [
      ...listing.collections.map((collection) => collection.name),
      ...listing.aliases.map((alias) => alias.name),
    ]
  }
  if (names.length === 0) {
    throw new Error(
      `${server.url} has no collections. Create a collection with documents, then run the CLI again.`,
    )
  }
  // Without --collections, --yes takes every collection, and each one gets a
  // section on the page. Past a handful, that is a page nobody can use.
  if (server.collections.length === 0 && names.length > MAX_COLLECTIONS_WITHOUT_NAMES) {
    throw new Error(
      `${server.url} has ${names.length} collections and aliases. Name the ones to search ` +
        `with --collections, for example --collections ${names.slice(0, 2).join(',')}.`,
    )
  }
  const unscoped = names.filter((name) => !scopesExactly(name))
  if (unscoped.length > 0) {
    throw new Error(
      `${patternMessage(unscoped)}${server.collections.length === 0 ? ' Name the collections to search with --collections.' : ''}`,
    )
  }

  return mapWithLimit(names, PARALLEL_REQUESTS, (name) =>
    inspectCollection(client, server.url, name),
  )
}

async function inspectCollection(
  client: TypesenseClient,
  url: string,
  name: string,
): Promise<InspectedCollection> {
  const schema = await client.getCollection(name).catch((error: unknown) => {
    if (error instanceof TypesenseError && error.status === 404) {
      throw new Error(`${url} has no collection or alias named "${name}".`, { cause: error })
    }
    throw error
  })
  // Inferred here, so a collection with nothing to search is refused before the scaffold.
  const { hits } = await client.search(name, { q: '*', per_page: '10' })
  const fields = mergeFields(schema.fields, fieldsFromDocuments(hits.map((hit) => hit.document)))
  return {
    name,
    documents: schema.num_documents,
    schema,
    fields,
    search: inferSearchConfig({ name, fields }),
  }
}

/** The new key's description. For people reading the key list; the CLI goes by id. */
export function searchKeyDescription(projectName: string): string {
  return `${SEARCH_KEY_DESCRIPTION} for ${projectName}`
}

export interface BrowserKey {
  id: number
  value: string
}

/**
 * Creates the browser's key: `documents:search` on exactly the chosen names. An
 * alias needs no grant on its collection: Typesense checks the name searched.
 * Called before the scaffold, so a key that cannot create keys writes nothing.
 */
export async function createBrowserKey(
  server: ExistingServer,
  names: string[],
  projectName: string,
): Promise<BrowserKey> {
  const admin = createTypesenseClient(server.url, server.adminKey)
  const created = await admin
    .createKey(searchOnlyKeySpec(names, searchKeyDescription(projectName)))
    .catch((error: unknown) => {
      if (!refused(error)) throw error
      throw new KeyRefusedError(NOT_ADMIN, { cause: error })
    })
  if (typeof created.value !== 'string' || created.value === '') {
    throw new Error('Typesense created a key but returned no value for it.')
  }
  return { id: created.id, value: created.value }
}

/**
 * Wires the generated project to the inspected collections with the browser's
 * key, and records the key's id. Only then is `previousKeyId`, the key an
 * earlier run of this project recorded, revoked: never a key it did not create.
 * The admin key never reaches a file.
 */
export async function setUpExistingServer(
  config: ProjectConfig & { server: ExistingServer },
  inspected: InspectedCollection[],
  key: BrowserKey,
  previousKeyId: number | undefined,
  { onStep = () => {} }: { onStep?: (message: string) => void } = {},
): Promise<ExistingServerResult[]> {
  const { server, template, targetDir } = config

  await ensureSearchConfigFile(targetDir, {
    collections: inspected.map(({ name, schema, search }) => ({
      name,
      schema: { name, fields: schema.fields, default_sorting_field: schema.default_sorting_field },
      search,
    })),
  })
  onStep('Wrote typesense.config.json')

  // The collection variable names the first one; the UI reads them all from the config.
  const envFile = path.join(targetDir, template.env.file)
  await writeEnvFile(
    envFile,
    connectionEnvValues(server.url, inspected[0]?.name ?? '', key.value),
    template.env.publicPrefix,
  )
  await writeEnvFile(envFile, { [SEARCH_KEY_ID_VAR]: String(key.id) }, template.env.publicPrefix)
  onStep(`Wrote ${template.env.file}`)

  if (previousKeyId !== undefined && previousKeyId !== key.id) {
    await createTypesenseClient(server.url, server.adminKey).deleteKey(previousKeyId)
    onStep('Revoked the search-only key from the previous run')
  }

  // With the browser's key, so this proves the key the page will use.
  const browser = createTypesenseClient(server.url, key.value)
  return mapWithLimit(inspected, PARALLEL_REQUESTS, async ({ name, search }) => {
    const { found } = await browser.search(name, { q: '*', query_by: search.queryBy.join(',') })
    return { collection: name, found }
  })
}
