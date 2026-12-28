import { withFloatStats } from './floatStats'
import TypesenseInstantSearchAdapter from 'typesense-instantsearch-adapter'
import config from '../typesense.config.json'

/**
 * Connects the browser to Typesense.
 *
 * Every value here is read from a NEXT_PUBLIC_ variable, which means it ships to
 * the browser. That is fine — and deliberate — because the only key in this file
 * is the search-only key: it can search the collections in typesense.config.json
 * and nothing else. It cannot add documents, drop a collection, or create keys.
 *
 * Docker generates its admin key in memory. Only the scoped key belongs here.
 */
function required(name: string, value: string | undefined): string {
  if (value === undefined || value === '') {
    throw new Error(
      `Missing ${name}. It should be in .env.local — re-run create-typesense-app if the file is gone.`,
    )
  }
  return value
}

/** What the UI searches, facets and shows. Written by create-typesense-app; edit freely. */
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

const adapter = new TypesenseInstantSearchAdapter({
  server: {
    apiKey: required(
      'NEXT_PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY',
      process.env.NEXT_PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY,
    ),
    nodes: [
      {
        host: required('NEXT_PUBLIC_TYPESENSE_HOST', process.env.NEXT_PUBLIC_TYPESENSE_HOST),
        port: Number(
          required('NEXT_PUBLIC_TYPESENSE_PORT', process.env.NEXT_PUBLIC_TYPESENSE_PORT),
        ),
        protocol: required(
          'NEXT_PUBLIC_TYPESENSE_PROTOCOL',
          process.env.NEXT_PUBLIC_TYPESENSE_PROTOCOL,
        ),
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

export const searchClient = withFloatStats(adapter.searchClient, collections)
