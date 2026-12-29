import { withFloatStats } from './floatStats'
import TypesenseInstantSearchAdapter from 'typesense-instantsearch-adapter'
import config from '../typesense.config.json'

/**
 * Connects the browser to Typesense.
 *
 * The values come from Nuxt's public runtime config, which Nuxt fills from the
 * NUXT_PUBLIC_ variables in .env and ships to the browser. That is deliberate:
 * the only key here is the search-only key, which can search the collections in
 * typesense.config.json and nothing else. It cannot add documents, drop a
 * collection, or create further keys.
 *
 * Docker generates its admin key in memory. Only the scoped key belongs here.
 */
function required(env: Record<string, unknown>, key: string): string {
  // Nuxt turns a value that looks like a number into one: the port arrives as 8108.
  const value = env[key]
  if ((typeof value !== 'string' && typeof value !== 'number') || value === '') {
    const name = `NUXT_PUBLIC_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`
    throw new Error(
      `Missing ${name}. It should be in .env — re-run create-typesense-app if the file is gone.`,
    )
  }
  return String(value)
}

export interface SearchConfig {
  queryBy: string[]
  facets: string[]
  title: string
  image: string | null
  display: string[]
  // Optional: a project made before create-typesense-app 0.3.0 has none of these.
  /** The sort menu. `by` is a Typesense sort_by value; `null` is relevance. */
  sort?: { label: string; by: string | null }[]
  /** Number fields that get a min/max filter. */
  ranges?: { field: string; label: string; type: string; stars?: boolean }[]
  perPage?: number
}

export interface Collection {
  /** The collection or alias to search. */
  name: string
  search: SearchConfig
}

function normalize(
  search: Omit<SearchConfig, 'ranges'> & {
    ranges?: (string | { field: string; label: string; type: string; stars?: boolean })[]
  },
  fields: { name: string; type: string }[],
): SearchConfig {
  return {
    ...search,
    ranges: search.ranges?.map((r) =>
      typeof r === 'string'
        ? {
            field: r,
            label: r.replace(/[_-]/g, ' '),
            type: fields.find((f) => f.name === r)?.type ?? 'float',
          }
        : r,
    ),
  }
}
export const collections: Collection[] = config.collections.map(({ name, search, schema }) => ({
  name,
  search: normalize(search, schema.fields),
}))
const [first] = collections
if (first === undefined) {
  throw new Error('typesense.config.json lists no collections. Re-run create-typesense-app.')
}

/** The search client, from `useRuntimeConfig().public`. */
export function createSearchClient(env: Record<string, unknown>) {
  const adapter = new TypesenseInstantSearchAdapter({
    server: {
      apiKey: required(env, 'typesenseSearchOnlyApiKey'),
      nodes: [
        {
          host: required(env, 'typesenseHost'),
          port: Number(required(env, 'typesensePort')),
          protocol: required(env, 'typesenseProtocol'),
        },
      ],
      // Results are cached briefly so typing does not re-fetch the same query.
      cacheSearchResultsForSeconds: 2 * 60,
    },
    /**
     * Which fields a query is matched against, per collection, from
     * typesense.config.json. Ranking ties are broken by each schema's
     * `default_sorting_field`, which is why "hary potr" puts the best-known Harry
     * Potter book first.
     */
    facetableFieldsWithSpecialCharacters: [
      ...new Set(collections.flatMap(({ search }) => search.facets)),
    ],
    additionalSearchParameters: { query_by: first.search.queryBy.join(',') },
    collectionSpecificSearchParameters: Object.fromEntries(
      collections.map(({ name, search }) => [name, { query_by: search.queryBy.join(',') }]),
    ),
  })
  return withFloatStats(adapter.searchClient, collections)
}

export function label(field: string): string {
  const words = field.replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function format(value: unknown): string {
  if (Array.isArray(value)) return value.join(', ')
  // Not toLocaleString: it would print a year as "2,008".
  return value === null || value === undefined ? '' : String(value)
}
