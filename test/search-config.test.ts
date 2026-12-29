import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadBooksSchema } from '../src/steps/collection.js'
import {
  ensureSearchConfigFile,
  fieldsFromDocuments,
  inferSearchConfig,
  mergeFields,
  SEARCH_CONFIG_FILE,
  type SearchConfigFile,
} from '../src/steps/searchConfig.js'

/** How the CLI decides what the page searches, filters and shows. */

describe('the inferred search config', () => {
  it('gives the books demo the search it depends on', async () => {
    expect(inferSearchConfig(await loadBooksSchema())).toEqual({
      queryBy: ['title', 'authors'],
      facets: ['authors'],
      title: 'title',
      image: 'image_url',
      display: ['authors', 'publication_year', 'average_rating'],
      // The default sorting field comes first.
      sort: [
        { label: 'Relevance', by: null },
        { label: 'Popularity', by: 'ratings_count:desc' },
        { label: 'Publication year (high to low)', by: 'publication_year:desc' },
        { label: 'Average rating (high to low)', by: 'average_rating:desc' },
      ],
      ranges: [
        { field: 'publication_year', type: 'int32', label: 'Publication year' },
        { field: 'average_rating', type: 'float', label: 'Average rating', stars: true },
      ],
      perPage: 20,
    })
  })

  it('works for any collection: a name field is the title, and only text facets become filters', () => {
    expect(
      inferSearchConfig({
        name: 'movies',
        fields: [
          { name: 'year', type: 'int32', facet: true },
          { name: 'director', type: 'string', facet: true },
          { name: 'name', type: 'string' },
          { name: 'poster_thumbnail', type: 'string' },
          { name: 'plot', type: 'string', index: false },
        ],
      }),
    ).toEqual({
      queryBy: ['director', 'name'],
      facets: ['director'],
      title: 'name',
      image: 'poster_thumbnail',
      display: ['year', 'director', 'plot'],
      sort: [
        { label: 'Relevance', by: null },
        { label: 'Year (high to low)', by: 'year:desc' },
      ],
      ranges: [{ field: 'year', type: 'int32', label: 'Year' }],
      perPage: 20,
    })
  })

  it('guesses the image only from a whole image word and values that are links', () => {
    const fields = [
      { name: 'photographer', type: 'string' },
      { name: 'cover_letter', type: 'string' },
      { name: 'imageUrl', type: 'string' },
    ]
    const samples = [
      { photographer: 'Ansel Adams', cover_letter: 'Dear editor', imageUrl: 'https://x.test/a' },
    ]
    expect(inferSearchConfig({ name: 'credits', fields }, samples)).toMatchObject({
      title: 'photographer',
      image: 'imageUrl',
    })
    // Never the only text field: the page needs it as the title.
    expect(
      inferSearchConfig({ name: 'pics', fields: [{ name: 'photo', type: 'string' }] }).image,
    ).toBeNull()
  })

  it('refuses a collection with no text field to search', () => {
    expect(() =>
      inferSearchConfig({ name: 'numbers', fields: [{ name: 'n', type: 'int32' }] }),
    ).toThrow(/no text field/)
  })

  it('reads fields off sample documents: searchable under a `.*` field, shown but not searched without one', () => {
    const sampled = fieldsFromDocuments([
      { id: '1', title: 'Alien', tags: ['sci-fi'], meta: { a: 1 } },
      { id: '2', title: 'Heat', year: 1995 },
    ])
    expect(sampled).toEqual([
      { name: 'title', type: 'string' },
      { name: 'tags', type: 'string[]' },
      { name: 'year', type: 'int64' },
    ])

    const auto = mergeFields([{ name: '.*', type: 'auto' }], sampled)
    expect(inferSearchConfig({ name: 'auto', fields: auto }).queryBy).toEqual(['title', 'tags'])

    const stored = mergeFields([{ name: 'title', type: 'string' }], sampled)
    const config = inferSearchConfig({ name: 'stored', fields: stored })
    expect(config.queryBy).toEqual(['title'])
    expect(config.display).toEqual(['tags', 'year'])
  })
})

describe('typesense.config.json', () => {
  it("is written once, so the developer's edits survive a second run", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cta-config-'))
    const books = await loadBooksSchema()
    const initial: SearchConfigFile = {
      version: 2,
      collections: [{ name: 'books', schema: books, search: inferSearchConfig(books) }],
    }

    expect(await ensureSearchConfigFile(dir, initial)).toEqual(initial)

    const file = path.join(dir, SEARCH_CONFIG_FILE)
    const edited = JSON.parse(await readFile(file, 'utf8')) as SearchConfigFile
    edited.collections[0]!.search.facets = []
    await writeFile(file, JSON.stringify(edited))

    expect(await ensureSearchConfigFile(dir, initial)).toEqual(edited)
  })
})

it('orders visible facets by count and label independently of selection', async () => {
  const { facetOrder } = await import('../scripts/facetOrder.js')
  const items = [
    { label: 'Agatha Christie', count: 42, isRefined: true },
    { label: 'Stephen King', count: 80, isRefined: false },
    { label: 'James Patterson', count: 98, isRefined: false },
    { label: 'Nora Roberts', count: 80, isRefined: false },
  ]
  const labels = (list: typeof items) => facetOrder(list).map((item) => item.label)
  expect(labels(items)).toEqual([
    'James Patterson',
    'Nora Roberts',
    'Stephen King',
    'Agatha Christie',
  ])
  expect(labels(items.map((item) => ({ ...item, isRefined: false })))).toEqual(labels(items))
  expect(items[0]?.label).toBe('Agatha Christie')
})

it('recognizes common five-star names without converting counts or unrelated scores', () => {
  const stars = [
    'rating',
    'ratings',
    'avg_rating',
    'averageRating',
    'Customer Rating',
    'user-ratings',
    'review_rating',
    'starRating',
    'stars',
    'rating_avg',
    'overallRating',
    'productRating',
  ]
  const sliders = [
    'ratingCount',
    'total_ratings',
    'numRatings',
    'rating_votes',
    'operating',
    'price',
    'score',
  ]
  const fields = [...stars, ...sliders, 'ratings_count', 'rating_id'].map((name) => ({
    name,
    type: 'float',
    facet: true,
  }))
  const schema = { name: 'reviews', fields: [{ name: 'title', type: 'string' }, ...fields] }
  const { ranges } = inferSearchConfig(schema)
  expect(ranges.filter((r) => r.stars).map((r) => r.field)).toEqual(stars)
  expect(ranges.filter((r) => !r.stars).map((r) => r.field)).toEqual(sliders)
  const preview = inferSearchConfig(schema, [
    { rating: 0, stars: 5 },
    { rating: 5, stars: 10, avg_rating: -1, customerRating: 100 },
  ])
  expect(preview.ranges.find((r) => r.field === 'rating')?.stars).toBe(true)
  expect(preview.ranges.find((r) => r.field === 'stars')?.stars).toBeUndefined()
  expect(preview.ranges.find((r) => r.field === 'avg_rating')?.stars).toBeUndefined()
})
