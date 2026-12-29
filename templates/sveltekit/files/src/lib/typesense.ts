import { withFloatStats } from './floatStats'
import {
  PUBLIC_TYPESENSE_HOST,
  PUBLIC_TYPESENSE_PORT,
  PUBLIC_TYPESENSE_PROTOCOL,
  PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY,
} from '$app/env/public'
import TypesenseInstantSearchAdapter from 'typesense-instantsearch-adapter'
import config from '../../typesense.config.json'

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

/**
 * Connects the browser to Typesense.
 *
 * Every value here ships to the browser. That is fine — and deliberate — because
 * the only key is the search-only key. src/env.ts lists what may be public; the
 * admin key is not on that list.
 */
const adapter = new TypesenseInstantSearchAdapter({
  server: {
    apiKey: PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY,
    nodes: [
      {
        host: PUBLIC_TYPESENSE_HOST,
        port: Number(PUBLIC_TYPESENSE_PORT),
        protocol: PUBLIC_TYPESENSE_PROTOCOL,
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
