import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { parseCliArgs } from '../src/cli.js'
import { managedSection, replaceSection } from '../src/steps/agents.js'
import {
  inferSchema,
  prepareDataset,
  importDataset,
  checkDestination,
} from '../src/steps/importData.js'
import { inferSearchConfig } from '../src/steps/searchConfig.js'
import { mergeCollection } from '../src/steps/sync.js'
import type { TypesenseClient } from '../src/util/typesense.js'

it('separates discovery, sync and imports', () => {
  expect(parseCliArgs(['sync', '--dry-run', '--api-key-stdin'])).toMatchObject({
    sync: true,
    dryRun: true,
    apiKeyStdin: true,
  })
  expect(parseCliArgs(['--data', 'p.json', '--collection', 'items', '--upsert'])).toMatchObject({
    data: 'p.json',
    collection: 'items',
    upsert: true,
  })
  for (const args of [
    ['--upsert'],
    ['--dry-run'],
    ['sync', '--data', 'a.json'],
    ['--data', 'p.json', '--collections', 'items'],
  ])
    expect(() => parseCliArgs(args)).toThrow()
})

it('merges optional fields and infers numeric widths, categories and slider candidates', () => {
  const docs = [
    {
      id: 1,
      name: 'A',
      brand: 'a',
      price: 1,
      sku_id: 4,
      year: 2024,
      available: true,
      tags: ['a', 'b'],
      scores: [1, 2],
      numbers: [2],
      notes: null,
    },
    { name: 'B', brand: 'b', price: 2.1, sku_id: 5, year: 2024, scores: [3.2], notes: 'test' },
    { name: 'C', brand: 'a', population: 3000000000, created_at: 123 },
  ]
  const schema = inferSchema('test', docs)
  const fields = Object.fromEntries(schema.fields.map((f) => [f.name, f]))
  expect(fields.id).toBeUndefined()
  expect(fields.price).toMatchObject({ type: 'float', optional: true, facet: true })
  expect(fields.notes).toMatchObject({ optional: true, type: 'string' })
  expect(fields.population?.type).toBe('int64')
  expect(fields.scores?.type).toBe('float[]')
  expect(fields.numbers?.type).toBe('int32[]')
  expect(fields.tags?.type).toBe('string[]')
  expect(fields.available?.type).toBe('bool')
  expect(fields.brand?.facet).toBe(true)
  expect(inferSearchConfig(schema).ranges.map((r) => r.field)).toEqual(['price'])
  expect(() => inferSchema('test', [{ details: { price: 1 } }])).toThrow(/Flatten/)
  expect(() => inferSchema('test', [{ price: 1 }, { price: 'two' }])).toThrow(/price/)
})

it('streams JSONL in bounded batches, normalizes IDs and counts per-record failures', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-import-'))
  const file = path.join(dir, 'My products.jsonl')
  const docs = Array.from({ length: 501 }, (_, id) =>
    JSON.stringify({ id, name: `product ${id}`, price: id }),
  )
  await writeFile(file, ['invalid', ...docs, 'null'].join('\n'))
  const data = await prepareDataset(file)
  expect(data.schema.name).toBe('My_products')
  expect(data.samples).toHaveLength(500)
  const batches: number[] = []
  const client = {
    collectionExists: async () => false,
    createCollection: vi.fn(),
    importDocuments: async (_name: string, payload: string) => {
      const lines = payload.split('\n')
      batches.push(lines.length)
      return lines
        .map((line) => JSON.stringify({ success: JSON.parse(line).id !== '300' }))
        .join('\n')
    },
  } as unknown as TypesenseClient
  expect(await importDataset(client, data, false, dir)).toEqual({ imported: 500, failed: 3 })
  expect(batches).toEqual([500, 1])
  expect(await readFile(path.join(dir, 'data', 'documents.jsonl'), 'utf8')).toContain('"id":"0"')
  expect(await readFile(path.join(dir, '.gitignore'), 'utf8')).toContain('/data')
})

it('requires an explicit compatible upsert and refuses aliases', async () => {
  const schema = inferSchema('items', [{ name: 'Item' }])
  const client = {
    collectionExists: async () => true,
    getCollection: async () => schema,
  } as unknown as TypesenseClient
  await expect(checkDestination(client, schema, false)).rejects.toThrow(/--upsert/)
  expect(await checkDestination(client, schema, true)).toBe(true)
  await expect(checkDestination(client, { ...schema, name: 'alias' }, true)).rejects.toThrow(
    /alias/,
  )
  await expect(
    checkDestination(client, inferSchema('items', [{ name: 42 }]), true),
  ).rejects.toThrow(/Incompatible/)
})

it('merges fields without undoing manual exclusions, order, title or labels', () => {
  const schema = inferSchema('products', [
    { name: 'A', brand: 'B', description: 'C', price: 5, legacy: 'a' },
    { name: 'D', brand: 'E', price: 10 },
  ])
  const search = inferSearchConfig(schema)
  search.queryBy = ['brand']
  search.title = 'brand'
  search.display = ['price', 'name', 'legacy']
  search.ranges[0]!.label = 'USD'
  const fields = [
    ...schema.fields.filter((f) => f.name !== 'legacy'),
    { name: 'color', type: 'string', facet: true },
    { name: 'rating', type: 'float', facet: true },
  ]
  const next = { ...schema, fields, num_documents: 2 }
  const result = mergeCollection(
    { name: 'products', schema, search },
    { name: 'products', fields, schema: next, search: inferSearchConfig(next), documents: 2 },
    vi.fn(),
  )
  expect(result.search).toMatchObject({
    title: 'brand',
    queryBy: ['brand', 'color'],
    facets: ['color'],
    display: ['price', 'name', 'color', 'rating'],
    ranges: [{ label: 'USD' }, { field: 'rating' }],
  })
  const block = managedSection({ collections: [result] })
  expect(block).toContain('| rating | float | 4 stars and up')
  expect(replaceSection(`before\n${block}\nafter`, 'new')).toBe('before\nnew\nafter')
  expect(() => replaceSection('<!-- typesense:sync:start -->', 'new')).toThrow(/markers/)
})

it('rejects oversized arrays before parsing and unsafe collection patterns', async () => {
  const { truncate } = await import('node:fs/promises')
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-size-'))
  const file = path.join(dir, 'large.json')
  await writeFile(file, '[]')
  await truncate(file, 50 * 1024 * 1024 + 1)
  await expect(prepareDataset(file)).rejects.toThrow(/50 MiB/)
  await expect(prepareDataset(file, 'all.*')).rejects.toThrow(/--collection/)
})

it('leaves the local copy intact when a batch fails', async () => {
  const { mkdir } = await import('node:fs/promises')
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-copy-'))
  await mkdir(path.join(dir, 'data'))
  const file = path.join(dir, 'data', 'documents.jsonl')
  const original = '{"name":"Tea"}\n'
  await writeFile(file, original)
  const client = {
    collectionExists: async () => false,
    createCollection: vi.fn(),
    importDocuments: async () => {
      throw new Error('Failed batch')
    },
  } as unknown as TypesenseClient
  await expect(importDataset(client, await prepareDataset(file), false, dir)).rejects.toThrow(
    'Failed batch',
  )
  expect(await readFile(file, 'utf8')).toBe(original)
})

it('rejects field names with filter syntax before importing and accepts literal dots', () => {
  for (const name of [
    'Price (USD)',
    'price:usd',
    'brand,name',
    'Price ',
    ' Price',
    'cost && tax',
    'Q&&A count',
    '|cost',
    '&cost',
    '$price',
    '_eval',
  ]) {
    expect(() => inferSchema('products', [{ [name]: 1 }])).toThrow(/Rename field/)
  }
  expect(inferSearchConfig(inferSchema('products', [{ 'product.name': 'Tea' }])).title).toBe(
    'product.name',
  )
})

it('validates numeric bounds past the sample and preserves Unicode separators and explicit zero IDs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-bounds-'))
  const file = path.join(dir, 'items.jsonl')
  const row = { name: 'One\u2028two\u2029three', count: 1, values: [2], large: 3_000_000_000 }
  const rows = Array.from({ length: 500 }, (_, id) =>
    JSON.stringify({ ...row, id: id === 1 ? undefined : id }),
  )
  rows.push(
    JSON.stringify({ ...row, count: 2147483648 }),
    JSON.stringify({ ...row, values: [-2147483649] }),
    JSON.stringify({ ...row, large: 2 ** 53 }),
    JSON.stringify({ ...row, count: 1.5 }),
  )
  await writeFile(file, `\uFEFF${rows.join('\r\n')}`)
  const sent: string[] = []
  const client = {
    collectionExists: async () => false,
    createCollection: vi.fn(),
    importDocuments: async (_name: string, payload: string) => {
      const lines = payload.split('\n')
      sent.push(...lines)
      return lines.map(() => '{"success":true}').join('\n')
    },
  } as unknown as TypesenseClient
  expect(await importDataset(client, await prepareDataset(file), false)).toEqual({
    imported: 500,
    failed: 4,
  })
  expect(JSON.parse(sent[0]!)).toEqual({ ...row, id: '0' })
  expect(JSON.parse(sent[1]!).id).toEqual(expect.any(String))
  expect(new Set(sent.map((line) => JSON.parse(line).id)).size).toBe(500)
})

it('allows numeric array widening and refuses unsearchable upserts before writing', async () => {
  const schema = inferSchema('items', [{ name: 'Tea', values: [1, 2] }])
  const current = {
    name: 'items',
    fields: [
      { name: 'name', type: 'string', index: true },
      { name: 'values', type: 'float[]' },
    ],
  }
  const client = {
    collectionExists: async () => true,
    getCollection: async () => current,
    importDocuments: vi.fn(),
  } as unknown as TypesenseClient
  expect(await checkDestination(client, schema, true)).toBe(true)
  current.fields[0]!.index = false
  await expect(
    importDataset(client, { schema, file: 'unused', samples: [] }, true),
  ).rejects.toThrow(/no text field/)
  expect(client.importDocuments).not.toHaveBeenCalled()
})

it('preserves compound sorts, explicit facets, stored fields and exclusions across numeric widening', () => {
  const schema = {
    name: 'items',
    fields: [
      { name: 'name', type: 'string' },
      { name: 'size', type: 'int32', facet: true },
      { name: 'in_stock', type: 'bool', facet: true },
      { name: 'loc', type: 'geopoint' },
      { name: 'cost', type: 'int32', facet: true },
      { name: 'old', type: 'int32' },
    ],
  }
  const sort = [
    'size:asc, cost:desc',
    'size(missing_values:last):asc',
    '_eval([(in_stock:true):3,(in_stock:false):2]):desc,size:asc',
    'loc(48.85,2.34):asc',
  ].map((by) => ({ label: by, by }))
  const search = {
    ...inferSearchConfig(schema),
    image: 'photo_url',
    display: ['id', 'blurb', 'old'],
    facets: ['in_stock', 'size'],
    ranges: [],
    sort: [...sort, { label: 'old', by: 'size:desc, old:asc' }],
  }
  const fields = schema.fields
    .filter((f) => f.name !== 'old')
    .map((f) => (f.name === 'cost' ? { ...f, type: 'float' } : f))
  const next = { ...schema, fields, num_documents: 50 }
  const merged = mergeCollection(
    { name: 'items', schema, search },
    { name: 'items', fields, schema: next, search: inferSearchConfig(next), documents: 50 },
    vi.fn(),
  )
  expect(merged.search).toEqual({ ...search, display: ['id', 'blurb'], sort })
})

it('displays unsupported numeric names without requesting invalid expressions', () => {
  const search = inferSearchConfig({
    name: 'items',
    fields: [
      { name: 'name', type: 'string' },
      { name: 'Price (USD)', type: 'float', facet: true },
    ],
  })
  expect(search.display).toEqual(['Price (USD)'])
  expect(search.ranges).toEqual([])
  expect(search.sort.map((s) => s.by)).toEqual([null])
})

it('preserves legacy ranges and drops missing and unindexed sort fields', () => {
  const name = 'products'
  const fields = [
    { name: 'name', type: 'string' },
    { name: 'created_at', type: 'int64', facet: true },
    { name: 'stock', type: 'int32', facet: true },
    { name: 'year', type: 'int32', index: false, sort: true },
  ]
  const schema = { name, fields, num_documents: 2 }
  const search = inferSearchConfig(schema)
  const custom = {
    ...search,
    ranges: ['created_at', 'stock'] as unknown as typeof search.ranges,
    sort: [
      ...search.sort,
      { by: '__v:desc', label: 'Version' },
      { by: 'year:desc', label: 'Year' },
    ],
  }
  const merged = mergeCollection(
    { name, schema, search: custom },
    { name, schema, fields, documents: 2, search: { ...search, ranges: [] } },
    vi.fn(),
  )
  expect(merged.search.sort).toEqual(search.sort)
  expect(merged.search.ranges.map((r) => [r.field, r.type])).toEqual([
    ['created_at', 'int64'],
    ['stock', 'int32'],
  ])
})

it('samples the first 500 distinct normalized IDs on create and accepts a UTF-8 BOM', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-distinct-'))
  const file = path.join(dir, 'stock.json')
  const rows = Array.from({ length: 499 }, (_, id) => ({ id, name: 'Item', stock: id }))
  await writeFile(
    file,
    '\uFEFF' +
      JSON.stringify([
        ...rows,
        { id: '0', name: 'Dupe', stock: 'bad' },
        { id: 499, name: 'Large', stock: 3_000_000_000 },
      ]),
  )
  const { schema, samples } = await prepareDataset(file)
  expect(samples.at(-1)?.name).toBe('Large')
  expect(schema.fields.find((f) => f.name === 'stock')?.type).toBe('int64')
  await expect(prepareDataset(file, undefined, true)).rejects.toThrow(/Incompatible types/)
})

it('checks field names beyond the sample and omits rejected rows from the seed copy', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-late-'))
  const file = path.join(dir, 'late.jsonl')
  await writeFile(file, `${'{"name":"Tea"}\n'.repeat(500)}{"name":"Bad","cost && tax":1}\n`)
  const client = {
    collectionExists: async () => false,
    createCollection: vi.fn(),
    importDocuments: async (_name: string, payload: string) =>
      payload
        .split('\n')
        .map(() => '{"success":true}')
        .join('\n'),
  } as unknown as TypesenseClient
  expect(await importDataset(client, await prepareDataset(file), false, dir)).toEqual({
    imported: 500,
    failed: 1,
  })
  expect(await readFile(path.join(dir, 'data', 'documents.jsonl'), 'utf8')).not.toContain('Bad')
})

it('uses destination types for empty arrays, geopoints and generated embeddings', async () => {
  const samples = [{ name: 'Tea', tags: [], loc: [48.85, 2.35] }]
  const schema = inferSchema('items', samples)
  const fields = [
    { name: 'name', type: 'string' },
    { name: 'tags', type: 'string[]' },
    { name: 'loc', type: 'geopoint' },
    { name: 'embedding', type: 'float[]', embed: { from: ['name'] } },
  ]
  const client = {
    collectionExists: async () => true,
    getCollection: async () => ({ name: 'items', fields }),
  } as unknown as TypesenseClient
  expect(await checkDestination(client, schema, true, samples)).toBe(true)
  await expect(checkDestination(client, schema, true, [{ name: 'Tea' }])).rejects.toThrow(/tags/)
  const { fits } = await import('../src/util/fits.js')
  expect(fits(samples[0]?.loc, 'geopoint')).toBe(true)
  expect(fits([100, 2], 'geopoint')).toBe(false)
  expect(fits([1], 'geopoint')).toBe(false)
})

it('syncs field options, keeps joins and numeric array ranges and respects hybrid search', () => {
  const name = 'shoes'
  const schema = {
    name,
    fields: [
      { name: 'name', type: 'string' },
      { name: 'sizes', type: 'int32[]', facet: true },
    ],
  }
  const fields = [
    { ...schema.fields[0]!, infix: true, locale: 'fr' },
    schema.fields[1]!,
    { name: 'embedding', type: 'float[]', num_dim: 384, embed: { from: ['name'] } },
  ]
  const next = { name, fields, num_documents: 2 }
  const current = { name, fields, schema: next, search: inferSearchConfig(next), documents: 2 }
  expect(current.search.display).not.toContain('embedding')
  const search = inferSearchConfig(schema)
  search.sort.push({ label: 'Brand', by: '$brands(rank:asc)' })
  search.ranges.push({ field: 'sizes', type: 'int32[]', label: 'Size' })
  const report = vi.fn()
  const merged = mergeCollection({ name, schema, search }, current, report)
  expect(merged.search).toEqual(search)
  expect(merged.schema.fields).toEqual(fields)
  expect(report).toHaveBeenCalledWith(expect.stringContaining('~ name'))
  merged.search.queryBy.push('embedding')
  expect(mergeCollection(merged, current, report).search.queryBy).toEqual(['name', 'embedding'])
})

it('removes range connector noise without changing integers or small scores', async () => {
  const { displayBound } = await import('../scripts/floatStats.js')
  for (const v of [590.37, 2499.99, 601.37, 0.1234567, 0.07, 4.14, 8.3]) {
    expect(displayBound(Math.floor(v * 1e18) / 1e18)).toBe(v)
    expect(displayBound(Math.ceil(v * 1e18) / 1e18)).toBe(v)
  }
  expect(displayBound(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER)
})

it('rejects integer precision loss when a field is promoted to float', async () => {
  const { fits } = await import('../src/util/fits.js')
  for (const values of [
    [16777216, 16777217, 0.5],
    [[16777217], [0.5]],
  ]) {
    expect(() =>
      inferSchema(
        'prices',
        values.map((price) => ({ price })),
      ),
    ).toThrow(/lose precision/)
  }
  expect(fits(16777217, 'int32')).toBe(true)
  expect(fits(16777217, 'float')).toBe(false)
  expect(fits([16777217], 'float[]')).toBe(false)
  expect(fits(16777216, 'float')).toBe(true)
})

it('resumes only the same file and collection, preserving IDs and counting duplicate rows once', async () => {
  const { importRun } = await import('../src/steps/importData.js')
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-resume-'))
  const file = path.join(dir, 'items.json')
  const row = { id: 'tea', name: 'Tea' }
  await writeFile(file, JSON.stringify([row, row, { name: 'Coffee' }]))
  const run = await importRun(file)
  const data = { ...(await prepareDataset(file)), runId: run.id }
  const stored = new Map<string, object>()
  let token = ''
  const client = {
    collectionExists: async () => !!token,
    createCollection: async ({ metadata }: { metadata: Record<string, string> }) => {
      token = metadata['cta-import']!
    },
    getCollection: async () => ({
      ...data.schema,
      num_documents: stored.size,
      metadata: { 'cta-import': token },
    }),
    getDocument: async (_name: string, id: string) => stored.get(id),
    importDocuments: async (_name: string, payload: string, action: string) => {
      expect(action).toBe('create')
      return payload
        .split('\n')
        .map((line) => {
          const doc = JSON.parse(line)
          if (stored.has(doc.id)) return '{"success":false,"code":409}'
          stored.set(doc.id, doc)
          return '{"success":true}'
        })
        .join('\n')
    },
  } as unknown as TypesenseClient
  for (let i = 0; i < 2; i++) {
    expect(await importDataset(client, data, false, dir)).toEqual({ imported: 2, failed: 1 })
    expect(stored.size).toBe(2)
    expect(await importRun(file, run)).toEqual(run)
  }
  stored.set('tea', { id: 'tea', name: 'Edited' })
  expect(await importDataset(client, data, false, dir)).toEqual({ imported: 1, failed: 2 })
  expect(stored.get('tea')).toMatchObject({ name: 'Edited' })
  await expect(importDataset(client, { ...data, runId: 'other' }, false)).rejects.toThrow(
    /already exists/,
  )
  await writeFile(file, '[]')
  await expect(importRun(file, run)).rejects.toThrow(/changed/)
})

it('supports auto fields but still checks the concrete type when present', async () => {
  const schema = inferSchema('items', [{ name: 'Tea', price: 1, color: 'green' }])
  const fields = [
    { name: '.*', type: 'auto' },
    { name: 'name', type: 'string' },
    { name: 'price', type: 'auto' },
  ]
  const client = {
    collectionExists: async () => true,
    getCollection: async () => ({ name: 'items', fields }),
  } as unknown as TypesenseClient
  expect(await checkDestination(client, schema, true)).toBe(true)
  fields.push({ name: 'price', type: 'string' })
  await expect(checkDestination(client, schema, true)).rejects.toThrow(/price/)
})

it('preserves wildcard and object queries, indexing options and delayed slider discovery', () => {
  const name = 'books'
  const schema = {
    name,
    fields: [
      { name: 'title_en', type: 'string' },
      { name: 'author.name', type: 'string' },
      { name: 'notes', type: 'string' },
    ],
  }
  const search = { ...inferSearchConfig(schema), queryBy: ['title*', 'author'] }
  const fields = [
    { name: 'title_en', type: 'string', stem: true, symbols_to_index: ['+'] },
    ...schema.fields.slice(1),
    { name: 'rating', type: 'float', facet: true },
  ]
  const next = { name, fields, num_documents: 1 }
  const current = { name, fields, schema: next, documents: 1, search: inferSearchConfig(next) }
  const early = mergeCollection(
    { name, schema, search },
    { ...current, search: { ...current.search, ranges: [] } },
    vi.fn(),
  )
  expect(early.search.queryBy).toEqual(search.queryBy)
  expect(early.schema.fields[0]).toMatchObject({ stem: true, symbols_to_index: ['+'] })
  expect(early.pendingRanges).toEqual(['rating'])
  const ready = mergeCollection(early, current, vi.fn())
  expect(ready.search.ranges.map((r) => r.field)).toEqual(['rating'])
  ready.search.ranges = []
  expect(mergeCollection(ready, current, vi.fn()).search.ranges).toEqual([])
})

it('updates linked agent guides once and reads quoted connection values', async () => {
  const { symlink } = await import('node:fs/promises')
  const { agentFiles } = await import('../src/steps/agents.js')
  const { parseEnvContents } = await import('../src/steps/env.js')
  expect(parseEnvContents('HOST=\'localhost\'\nPORT="8108"')).toEqual({
    HOST: 'localhost',
    PORT: '8108',
  })
  const dir = await mkdtemp(path.join(tmpdir(), 'cta-link-'))
  const file = path.join(dir, 'AGENTS.md')
  await writeFile(file, 'My notes')
  await symlink('AGENTS.md', path.join(dir, 'CLAUDE.md'))
  const files = await agentFiles(dir, { collections: [] })
  expect(files.size).toBe(1)
  expect(files.get(file)).toContain('My notes')
  expect(files.get(file)).toContain('typesense:sync:start')
})

it('keeps active bounds usable across disjunctive range requests without altering cached stats', async () => {
  const { withFloatStats } = await import('../scripts/floatStats.js')
  const bounds = { min: 2.5, max: 2050 }
  const result = { facets_stats: { price: bounds } }
  const client = withFloatStats(
    { search: async (requests: object[]) => ({ results: requests.map(() => result) }) },
    [{ name: 'products', search: { ranges: [{ field: 'price', type: 'float' }] } }],
  )
  const request = { indexName: 'products' }
  await client.search([request])
  bounds.max = 9.15
  const response = await client.search([
    { ...request, params: { numericFilters: ['price<=100'] } },
    request,
  ])
  expect(response.results[1]?.facets_stats.price.max).toBe(2050)
  expect(bounds.max).toBe(9.15)
  expect((await client.search([request])).results[0]?.facets_stats.price.max).toBe(9.15)
})

it('skips common timestamp names while keeping genuine numeric fields', () => {
  const fields = ['publishedAt', 'published_at', 'date', 'modified_time', 'views', 'year'].map(
    (name) => ({ name, type: 'int64', facet: true }),
  )
  const search = inferSearchConfig({
    name: 'articles',
    fields: [{ name: 'name', type: 'string' }, ...fields],
  })
  expect(search.ranges.map((r) => r.field)).toEqual(['views', 'year'])
})

it('combines padded author names before truncation and in facet search without editing cached results', async () => {
  const { authorOrder } = await import('../scripts/facetOrder.js')
  const { withFloatStats } = await import('../scripts/floatStats.js')
  const authors = { 'J.K. Rowling': 20, ' J.K. Rowling': 7 }
  const client = withFloatStats(
    { search: async (_requests: object[]) => ({ results: [{ facets: { authors } }] }) },
    [],
  )
  const response = await client.search([{ indexName: 'books', params: { facets: ['authors'] } }])
  expect(response.results[0]?.facets.authors).toEqual({ 'J.K. Rowling': 27 })
  expect(Object.keys(authors)).toHaveLength(2)
  const hits = Object.entries(authors).map(([label, count]) => ({
    label,
    value: label,
    count,
    isRefined: label.startsWith(' '),
  }))
  expect(authorOrder(hits)).toMatchObject([
    { label: 'J.K. Rowling', value: 'J.K. Rowling', count: 27, isRefined: true },
  ])
})

it('uses all year buckets for a discrete slider and falls back when they may be truncated', async () => {
  const { withFloatStats, yearCounts } = await import('../scripts/floatStats.js')
  const years: Record<string, number> = { '-1750': 1, '1950': 2, '2017': 3 }
  const client = withFloatStats(
    {
      search: async (requests: object[]) => {
        expect(requests[0]).toMatchObject({ params: { maxValuesPerFacet: 512 } })
        return {
          results: [
            {
              facets: { publication_year: years },
              facets_stats: { publication_year: { min: -1750, max: 2017 } },
            },
          ],
        }
      },
    },
    [{ name: 'books', search: { ranges: [{ field: 'publication_year', type: 'int32' }] } }],
  )
  const request = { indexName: 'books', params: { facets: 'publication_year' } }
  await client.search([request])
  expect(yearCounts.get('publication_year')?.get(-1750)).toBe(1)
  for (let i = 0; i < 512; i++) years[i] = 1
  await client.search([request])
  expect(yearCounts.has('publication_year')).toBe(false)
})
