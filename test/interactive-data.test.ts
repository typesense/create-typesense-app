import path from 'node:path'
import { confirm, log, select, text } from '@clack/prompts'
import { beforeEach, expect, it, vi } from 'vitest'
import { confirmImport, resolveProject, type PromptOptions } from '../src/prompts.js'
import { checkAdminKey, listCollections } from '../src/steps/existingServer.js'
import type { TypesenseClient } from '../src/util/typesense.js'
import { planImport, prepareDataset } from '../src/steps/importData.js'
import { loadTemplate } from '../src/templates.js'
import { isPortInUse } from '../src/util/port.js'

vi.mock('@clack/prompts', async (original) => ({
  ...(await original<typeof import('@clack/prompts')>()),
  confirm: vi.fn(),
  select: vi.fn(),
  text: vi.fn(),
  log: { warn: vi.fn(), info: vi.fn() },
}))
vi.mock('../src/util/port.js', () => ({ isPortInUse: vi.fn(), nextFreePort: async () => 8109 }))
vi.mock('../src/steps/server.js', () => ({ waitForHealth: async () => {} }))
vi.mock('../src/steps/existingServer.js', async (original) => ({
  ...(await original<typeof import('../src/steps/existingServer.js')>()),
  checkAdminKey: vi.fn(),
  listCollections: vi.fn(),
  inspectExistingServer: vi.fn(),
}))

let options: PromptOptions
beforeEach(async () => {
  vi.resetAllMocks()
  options = {
    cwd: path.resolve('test/fixtures'),
    projectName: 'test-app',
    templateId: 'vanilla',
    templates: [await loadTemplate('vanilla')],
    docker: { available: true, composeVersion: '2', serverVersion: '29' },
    packageManager: { name: 'npm' },
    port: 8108,
    adminKey: 'test',
  }
})

it('offers books or a file after choosing Docker and retries invalid paths', async () => {
  vi.mocked(select).mockResolvedValueOnce('docker').mockResolvedValueOnce('file')
  vi.mocked(text)
    .mockResolvedValueOnce('missing.json')
    .mockResolvedValueOnce('products.json')
    .mockResolvedValueOnce('catalog')
  const { config, data } = await resolveProject(options, false)
  expect(config.server.kind).toBe('docker')
  expect(data?.schema.name).toBe('catalog')
  expect(data?.samples).toHaveLength(3)
  expect(vi.mocked(select).mock.calls[1]?.[0].options[0]?.label).toMatch(/books/)
})

it.each(['existing', 'cloud', 'reuse'])(
  'can import into an empty %s server without listing collections',
  async (kind) => {
    const url = kind === 'cloud' ? 'https://test.a1.typesense.net' : 'http://localhost:8108'
    if (kind === 'reuse') {
      vi.mocked(isPortInUse).mockResolvedValueOnce(true)
      vi.mocked(select).mockResolvedValueOnce('docker')
    }
    vi.mocked(select).mockResolvedValueOnce(kind).mockResolvedValueOnce('file')
    vi.mocked(text)
      .mockResolvedValueOnce(url)
      .mockResolvedValueOnce('products.json')
      .mockResolvedValueOnce('')
    const { config, data } = await resolveProject(options, false)
    expect(config.server).toMatchObject({ kind: 'byo', url })
    expect(checkAdminKey).toHaveBeenCalledWith(url, 'test')
    expect(listCollections).not.toHaveBeenCalled()
    expect(data?.schema.name).toBe('products')
  },
)

it('skips the data prompt for flags and unattended runs', async () => {
  const data = await prepareDataset(path.resolve(options.cwd, 'products.json'))
  expect((await resolveProject({ ...options, data }, false)).data).toBe(data)
  expect((await resolveProject(options, true)).data).toBeUndefined()
  const serverUrl = 'http://localhost:8108'
  const { config } = await resolveProject(
    { ...options, serverUrl, collections: ['existing'] },
    false,
  )
  expect(config.server).toMatchObject({ collections: ['existing'] })
  expect(select).not.toHaveBeenCalled()
  expect(text).not.toHaveBeenCalled()
})

it('offers upsert only for interactive collisions and defaults to declining it', async () => {
  const data = await prepareDataset(path.resolve(options.cwd, 'products.json'))
  const client = {
    collectionExists: async () => true,
    getCollection: async () => data.schema,
  } as unknown as TypesenseClient
  await expect(planImport(client, data, false, false)).rejects.toThrow(/--upsert/)
  const plan = await planImport(client, data, false, true)
  expect(plan).toMatchObject({ upsert: true, overwrite: true })
  vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  expect(await confirmImport(plan.data.schema.name, plan.overwrite)).toBe(false)
  expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/products.*overwrite.*matching IDs/))
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: false }))
  expect(await confirmImport(plan.data.schema.name, plan.overwrite)).toBe(true)
})

it('keeps create mode for new collections and interrupted imports owned by this project', async () => {
  const data = await prepareDataset(path.resolve(options.cwd, 'products.json'))
  data.runId = 'same-run'
  const client = {
    collectionExists: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    getCollection: async () => ({ ...data.schema, metadata: { 'cta-import': data.runId } }),
  } as unknown as TypesenseClient
  for (const interactive of [false, true]) {
    expect(await planImport(client, data, false, interactive)).toMatchObject({
      upsert: false,
      overwrite: false,
    })
  }
})
