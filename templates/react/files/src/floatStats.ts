// Generated from scripts/floatStats.ts by npm run generate.
// The range connectors use 18 decimal places so their floor/ceil operations
// preserve fractional prices and scores when converting to JavaScript numbers.
// Typesense indexes floats at 32-bit precision. Use the shortest decimal that
// round-trips to that value before InstantSearch floors/ceils the bounds.
export function decimalBound(value: number) {
  const stored = Math.fround(value)
  for (let digits = 1; digits <= 9; digits++) {
    const decimal = Number(stored.toPrecision(digits))
    if (Math.fround(decimal) === stored) return decimal
  }
  return value
}

type Collection = { name: string; search: { ranges?: { field: string; type: string }[] } }

export function isYear(field: string) {
  return /(?:^|[_ .-])year$/i.test(field) || /Year$/.test(field)
}

// Only use a discrete scale when the server returned the complete set of years.
export const yearCounts = new Map<string, Map<number, number>>()
const facetLimit = 512
type Request = {
  indexName: string
  params?: { numericFilters?: string[]; facets?: string | string[]; maxValuesPerFacet?: number }
}

export function withFloatStats<T extends object>(client: T, collections: Collection[]): T {
  if (!('search' in client) || typeof client.search !== 'function') return client
  const search = client.search.bind(client)
  // InstantSearch refuses edits when the opposite limit falls outside live
  // stats. Keep previously observed bounds available while that limit is active.
  const observed = new Map<string, { min: number; max: number }>()
  return {
    ...client,
    async search(requests: Request[]) {
      const response = await search(
        requests.map((request) => {
          const { params } = request
          if (
            !params?.facets ||
            ![params.facets].flat().some((field) => field === 'authors' || isYear(field))
          )
            return request
          return {
            ...request,
            params: {
              ...params,
              maxValuesPerFacet: Math.max(facetLimit, params.maxValuesPerFacet ?? 0),
            },
          }
        }),
      )
      const results = response.results.slice()
      requests.forEach(({ indexName }, i) => {
        const result = response.results[i]
        // Merge older, padded author values before InstantSearch selects its top items.
        if (result?.facets?.authors) {
          const authors: Record<string, number> = Object.create(null)
          for (const [key, count] of Object.entries<number>(result.facets.authors)) {
            const author = key.trim()
            authors[author] = (authors[author] ?? 0) + count
          }
          results[i] = { ...result, facets: { ...result.facets, authors } }
        }
        if (!result?.facets_stats) return
        const stats = { ...result.facets_stats }
        results[i] = { ...results[i], facets_stats: stats }
        const name = indexName.split('/sort/')[0]
        const ranges = collections.find((c) => c.name === name)?.search.ranges
        for (const { field, type } of ranges ?? []) {
          if (result.facets?.[field] && type.startsWith('int') && isYear(field)) {
            const entries = Object.entries<number>(result.facets?.[field] ?? {})
            if (entries.length < facetLimit) {
              yearCounts.set(field, new Map(entries.map(([year, count]) => [Number(year), count])))
            } else yearCounts.delete(field)
          }
          const bounds = stats[field]
          if (!Number.isFinite(bounds?.min) || !Number.isFinite(bounds?.max)) continue
          // Adapter results can be cached. Never widen a cached response.
          const live = { ...bounds }
          if (type === 'float' || type === 'float[]') {
            live.min = decimalBound(live.min)
            live.max = decimalBound(live.max)
          }
          const key = JSON.stringify([name, field])
          const previous = observed.get(key) ?? live
          const extent = {
            min: Math.min(previous.min, live.min),
            max: Math.max(previous.max, live.max),
          }
          observed.set(key, extent)
          // Disjunctive facet requests omit their own numeric refinements.
          for (const request of requests) {
            if (request.indexName !== indexName) continue
            for (const filter of request.params?.numericFilters ?? []) {
              if (typeof filter !== 'string') continue
              const value = Number(filter.slice(field.length + 2))
              if (filter.startsWith(`${field}>=`) && value <= live.min) live.min = extent.min
              if (filter.startsWith(`${field}<=`) && value >= live.max) live.max = extent.max
            }
          }
          stats[field] = live
        }
      })
      return { ...response, results }
    },
  }
}

// InstantSearch scales bounds by 10^precision and divides again. Remove the
// resulting double-precision noise at the UI boundary, leaving integers intact.
export function displayBound(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)
    ? Number(value.toPrecision(15))
    : value
}
