import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SEARCH_KEY_VAR } from '../src/constants.js'
import type { LocalProjectConfig } from '../src/config.js'
import { readEnvFile } from '../src/steps/env.js'
import { type ProvisionedServer, provisionServer } from '../src/steps/provision.js'
import { setUpSearch } from '../src/steps/searchSetup.js'
import { composeDown } from '../src/steps/server.js'
import { loadTemplate } from '../src/templates.js'
import { checkDocker } from '../src/util/docker.js'
import { nextFreePort } from '../src/util/port.js'
import { createTypesenseClient, TypesenseError } from '../src/util/typesense.js'

/**
 * Against a real Typesense in Docker: the key that the CLI gives the browser can
 * search, and can do nothing else. Only a real server can prove the second part.
 *
 * Skipped when Docker is not running. The project gets a small copy of the books
 * data, so the test downloads nothing.
 */
const docker = await checkDocker()

const BOOKS = [
  {
    title: "Harry Potter and the Philosopher's Stone",
    authors: [' J.K. Rowling  '],
    ratings_count: 4602479,
  },
  { title: 'The Hobbit', authors: ['J.R.R. Tolkien'], ratings_count: 2071616 },
  { title: 'The Hunger Games', authors: ['Suzanne Collins'], ratings_count: 4780653 },
].map((book) => ({
  ...book,
  publication_year: 2000,
  average_rating: 4.3,
  image_url: 'https://example.com/cover.jpg',
}))

let config: LocalProjectConfig
let server: ProvisionedServer

beforeAll(async () => {
  if (!docker.available) return
  const targetDir = path.join(await mkdtemp(path.join(tmpdir(), 'cta-typesense-')), 'app')
  await mkdir(path.join(targetDir, 'data'), { recursive: true })
  await writeFile(
    path.join(targetDir, 'data', 'books.jsonl'),
    BOOKS.map((book) => JSON.stringify(book)).join('\n'),
  )
  config = {
    projectName: 'app',
    targetDir,
    template: await loadTemplate('nextjs'),
    server: { kind: 'docker', port: await nextFreePort(8390) },
    packageManager: { name: 'npm' },
  }
  server = await provisionServer(config)
  await setUpSearch(config, server)
}, 300_000)

afterAll(async () => {
  if (docker.available && config !== undefined) {
    await composeDown(config.targetDir).catch(() => undefined)
  }
}, 120_000)

describe.skipIf(!docker.available)('the search key in the env file, on a real Typesense', () => {
  async function browserClient() {
    const env = await readEnvFile(path.join(config.targetDir, config.template.env.file))
    const key = env[`${config.template.env.publicPrefix}${SEARCH_KEY_VAR}`] ?? ''
    expect(key).not.toBe('')
    return createTypesenseClient(server.baseUrl, key)
  }

  it('trims the author facet when indexing a cached books sample', async () => {
    const result = await (await browserClient()).search('books', {
      q: '*',
      facet_by: 'authors',
      facet_query: 'authors:Rowling',
    })
    expect(result.facet_counts?.[0]?.counts.map(({ value }) => value)).toEqual(['J.K. Rowling'])
  })

  it('reports an untouched demo as unchanged and refuses unmarked collections', async () => {
    const { generateGuide } = await import('../src/steps/agents.js')
    const { syncProject } = await import('../src/steps/sync.js')
    const { demoCollectionExists, loadBooksSchema } = await import('../src/steps/collection.js')
    const admin = createTypesenseClient(server.baseUrl, server.adminKey)
    await generateGuide(config)
    const lines: string[] = []
    await syncProject(config.targetDir, server.adminKey, true, (line) => lines.push(line))
    expect(lines).toEqual(['books — 6 unchanged'])
    const books = await loadBooksSchema()
    expect(await demoCollectionExists(admin, books.name)).toBe(true)
    const custom = { ...books, name: 'custom_books' }
    await admin.createCollection(custom)
    await admin.importDocuments(custom.name, JSON.stringify({ ...BOOKS[0], id: 'original' }))
    await expect(demoCollectionExists(admin, custom.name)).rejects.toThrow(/Refusing/)
    expect((await admin.search(custom.name, { q: '*' })).hits[0]?.document.id).toBe('original')
  })

  it('finds Harry Potter for the misspelled "hary potr"', async () => {
    const result = await (await browserClient()).search('books', {
      q: 'hary potr',
      query_by: 'title,authors',
    })
    expect(String(result.hits[0]?.document['title'])).toBe(
      "Harry Potter and the Philosopher's Stone",
    )
  })

  it('cannot write documents, delete the collection, use the key API, or search another collection', async () => {
    const browser = await browserClient()
    const admin = createTypesenseClient(server.baseUrl, server.adminKey)
    await admin.createCollection({ name: 'private', fields: [{ name: 'body', type: 'string' }] })

    await expect(browser.importDocuments('books', '{"title":"Injected"}')).rejects.toThrow(
      TypesenseError,
    )
    await expect(browser.deleteCollection('books')).rejects.toThrow(TypesenseError)
    await expect(browser.listKeys()).rejects.toThrow(TypesenseError)
    await expect(
      browser.createKey({ description: 'escalated', actions: ['*'], collections: ['*'] }),
    ).rejects.toThrow(TypesenseError)
    await expect(browser.search('private', { q: '*', query_by: 'body' })).rejects.toThrow(
      TypesenseError,
    )

    // Nothing changed: the admin key still sees all the books.
    expect((await admin.getCollection('books')).num_documents).toBe(BOOKS.length)
  })
})

it.skipIf(!docker.available)(
  'imports a real file, filters by price and syncs server edits without changing developer notes',
  async () => {
    const { readFile, appendFile } = await import('node:fs/promises')
    const { prepareDataset, importDataset } = await import('../src/steps/importData.js')
    const { inspectCollection, setUpExistingServer } = await import(
      '../src/steps/existingServer.js'
    )
    const { generateGuide } = await import('../src/steps/agents.js')
    const { syncProject } = await import('../src/steps/sync.js')
    const dir = await mkdtemp(path.join(tmpdir(), 'cta-sync-'))
    const file = path.join(dir, 'products.json')
    await writeFile(
      file,
      JSON.stringify([
        { name: 'Milk', brand: 'A', price: 1.5, year: 1990 },
        { name: 'Tea', brand: 'B', price: 3, year: 1991 },
      ]),
    )
    const admin = createTypesenseClient(server.baseUrl, server.adminKey)
    const data = await prepareDataset(file)
    expect(await importDataset(admin, data, false)).toEqual({ imported: 2, failed: 0 })
    const inspected = await inspectCollection(admin, server.baseUrl, 'products')
    const project = {
      ...config,
      targetDir: dir,
      server: {
        kind: 'byo' as const,
        flavour: 'existing' as const,
        adminKey: server.adminKey,
        url: server.baseUrl,
        collections: ['products'],
      },
    }
    await setUpExistingServer(project, [inspected])
    await generateGuide(project)
    const env = await readEnvFile(path.join(dir, config.template.env.file))
    expect(env.TYPESENSE_API_KEY).toBeUndefined()
    const browser = createTypesenseClient(
      server.baseUrl,
      env.NEXT_PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY!,
    )
    expect((await browser.search('products', { q: '*', filter_by: 'price:=[2..4]' })).found).toBe(1)
    const configPath = path.join(dir, 'typesense.config.json'),
      agents = path.join(dir, 'AGENTS.md')
    const original = JSON.parse(await readFile(configPath, 'utf8'))
    const search = original.collections[0].search
    search.sort.push({ label: 'Recent', by: '_eval(year:>1990):desc' })
    search.display = ['price', 'year', 'name']
    search.title = 'brand'
    search.ranges[0].label = 'Price in USD'
    await writeFile(configPath, JSON.stringify(original))
    await appendFile(agents, '\nKeep these notes.\n')
    const previous = await readFile(agents, 'utf8')
    const response = await fetch(`${server.baseUrl}/collections/products`, {
      method: 'PATCH',
      headers: { 'X-TYPESENSE-API-KEY': server.adminKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: [
          { name: 'year', drop: true },
          { name: 'category', type: 'string', facet: true, optional: true },
        ],
      }),
    })
    expect(response.ok).toBe(true)
    const messages: string[] = []
    await syncProject(dir, server.adminKey, true, (line) => messages.push(line))
    expect(await readFile(agents, 'utf8')).toBe(previous)
    expect(await readFile(configPath, 'utf8')).toBe(JSON.stringify(original))
    expect(messages.join(' ')).toContain('- year')
    await syncProject(dir, server.adminKey, false, () => {})
    const synced = JSON.parse(await readFile(configPath, 'utf8')).collections[0]
    expect(synced.search).toMatchObject({
      title: 'brand',
      facets: ['category'],
      display: ['price', 'name', 'category'],
      ranges: [{ field: 'price', label: 'Price in USD' }],
    })
    expect(synced.search.sort).not.toContainEqual({ label: 'Recent', by: '_eval(year:>1990):desc' })
    const guide = await readFile(agents, 'utf8')
    expect(guide).toContain('Keep these notes.')
    expect(guide).toContain('| category |')
    expect(guide).not.toContain('| year |')
    expect(guide).not.toContain(server.adminKey)
    const second: string[] = []
    await syncProject(dir, server.adminKey, true, (line) => second.push(line))
    expect(second).toEqual(['products — 4 unchanged'])
  },
  30000,
)

it.skipIf(!docker.available)(
  'counts duplicate IDs and keeps only accepted rows for reseeding',
  async () => {
    const { readFile } = await import('node:fs/promises')
    const { prepareDataset, importDataset } = await import('../src/steps/importData.js')
    const dir = await mkdtemp(path.join(tmpdir(), 'cta-dupes-'))
    const file = path.join(dir, 'dupes.json')
    const rows = [
      { id: '1', name: 'Tea' },
      { id: 1, name: 'Replacement' },
      { id: '2', name: 'Coffee' },
    ]
    await writeFile(file, JSON.stringify(rows))
    const admin = createTypesenseClient(server.baseUrl, server.adminKey)
    const data = await prepareDataset(file)
    expect(await importDataset(admin, data, false, dir)).toEqual({ imported: 2, failed: 1 })
    const copy = await readFile(path.join(dir, 'data', 'documents.jsonl'), 'utf8')
    expect(
      copy
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([rows[0], rows[2]])
    expect(await importDataset(admin, data, true)).toEqual({ imported: 3, failed: 0 })
  },
)

it.skipIf(!docker.available)(
  'uses collection-wide rating bounds beyond the ten preview hits',
  async () => {
    const { inspectCollection } = await import('../src/steps/existingServer.js')
    const admin = createTypesenseClient(server.baseUrl, server.adminKey)
    const name = 'review_scales'
    const fields = ['customerRating', 'ratings', 'avg_rating', 'user_rating', 'ratingCount'].map(
      (name) => ({ name, type: 'float', facet: true }),
    )
    await admin.createCollection({ name, fields: [{ name: 'title', type: 'string' }, ...fields] })
    const rows = Array.from({ length: 12 }, (_, i) => ({
      title: `Product ${i}`,
      customerRating: i % 2 ? 4.5 : 3,
      ratings: i === 0 ? 10 : 4,
      avg_rating: i === 0 ? 100 : 3,
      user_rating: i === 0 ? -1 : 5,
      ratingCount: i % 5,
    }))
    await admin.importDocuments(name, rows.map((row) => JSON.stringify(row)).join('\n'))
    const { search } = await inspectCollection(admin, server.baseUrl, name)
    expect(search.ranges.filter((r) => r.stars).map((r) => r.field)).toEqual(['customerRating'])
    expect(
      search.ranges
        .filter((r) => !r.stars)
        .map((r) => r.field)
        .sort(),
    ).toEqual(['avg_rating', 'ratingCount', 'ratings', 'user_rating'])
    expect((await admin.search(name, { q: '*', filter_by: 'customerRating:>=4' })).found).toBe(6)
  },
)

for (const format of ['json', 'jsonl']) {
  it.skipIf(!docker.available)(
    `normalizes author facets on .${format} upserts and in the seed copy`,
    async () => {
      const { readFile } = await import('node:fs/promises')
      const { prepareDataset, importDataset } = await import('../src/steps/importData.js')
      const dir = await mkdtemp(path.join(tmpdir(), 'cta-authors-'))
      const name = `books_${format}`
      const file = path.join(dir, `${name}.${format}`)
      const rows = [
        { id: '1', title: 'One', authors: ['J.K. Rowling'] },
        { id: '2', title: 'Two', authors: ['Co-author', ' J.K. Rowling '] },
      ]
      const lines = rows.map((row) => JSON.stringify(row)).join('\n')
      await writeFile(file, format === 'json' ? JSON.stringify(rows) : lines)
      const admin = createTypesenseClient(server.baseUrl, server.adminKey)
      const data = await prepareDataset(file)
      await admin.createCollection(data.schema)
      await admin.importDocuments(name, lines, 'create')
      expect(await importDataset(admin, data, true, dir)).toEqual({ imported: 2, failed: 0 })
      const result = await admin.search(name, { q: '*', facet_by: 'authors' })
      expect(result.facet_counts?.[0]?.counts).toMatchObject([
        { value: 'J.K. Rowling', count: 2 },
        { value: 'Co-author', count: 1 },
      ])
      const copy = await readFile(path.join(dir, 'data', 'documents.jsonl'), 'utf8')
      expect(JSON.parse(copy.trim().split('\n')[1]!).authors).toEqual(['Co-author', 'J.K. Rowling'])
    },
  )
}
