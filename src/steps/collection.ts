import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { COLLECTION_NAME } from '../constants.js'
import { dataDir } from '../paths.js'
import { type TypesenseClient, TypesenseError } from '../util/typesense.js'

export const SCHEMA_FILE = 'books.schema.json'
export const DATASET_FILE = 'books.jsonl'

export interface CollectionSchema {
  name: string
  fields: {
    name: string
    type: string
    facet?: boolean
    optional?: boolean
    index?: boolean
    sort?: boolean
    infix?: boolean
    locale?: string
    num_dim?: number
    embed?: { from?: string[] }
  }[]
  default_sorting_field?: string
}

/**
 * Reads the bundled schema, forcing the collection name to the CLI's constant so
 * the file and the code cannot drift apart.
 *
 * The schema stays bundled even though the data is fetched: it is ours, and it
 * is tiny. It reaches the project inside the search config file.
 */
export async function loadBooksSchema(): Promise<CollectionSchema> {
  const raw = await readFile(path.join(dataDir, SCHEMA_FILE), 'utf8')
  const parsed = JSON.parse(raw) as CollectionSchema

  if (!Array.isArray(parsed.fields) || parsed.fields.length === 0) {
    throw new Error(`${SCHEMA_FILE} declares no fields.`)
  }

  return { ...parsed, name: COLLECTION_NAME }
}

// Check ownership before writing even the demo config on an interrupted import.
export async function demoCollectionExists(client: TypesenseClient, name: string) {
  const current = await client.getCollection(name).catch((error: unknown) => {
    if (error instanceof TypesenseError && error.status === 404) return undefined
    throw error
  })
  if (!current) return false
  if (current.name !== name || current.metadata?.['create-typesense-app'] !== 'books-demo') {
    throw new Error(
      'Refusing to overwrite an existing books collection. Resume with --data or use a new project.',
    )
  }
  return true
}
