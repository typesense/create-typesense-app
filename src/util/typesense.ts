export interface TypesenseClient {
  collectionExists(name: string): Promise<boolean>
  getDocument(name: string, id: string): Promise<Record<string, unknown>>
  getCollection(name: string): Promise<StoredCollection>
  listCollections(): Promise<StoredCollection[]>
  listAliases(): Promise<StoredAlias[]>
  createCollection(schema: object): Promise<void>
  deleteCollection(name: string): Promise<void>
  importDocuments(name: string, jsonl: string, action?: 'create' | 'upsert'): Promise<string>
  createKey(spec: KeySpec): Promise<CreatedKey>
  listKeys(): Promise<StoredKey[]>
  /** `undefined` when the server has no key with this id. */
  getKey(id: number): Promise<StoredKey | undefined>
  deleteKey(id: number): Promise<void>
  search(name: string, params: Record<string, string>): Promise<SearchResponse>
}

export interface KeySpec {
  description: string
  actions: string[]
  collections: string[]
}

export interface CreatedKey {
  id: number
  /** Returned in full only at creation time — Typesense never shows it again. */
  value: string
}

export interface StoredCollection {
  metadata?: Record<string, unknown>
  name: string
  num_documents: number
  fields: import('../steps/collection.js').CollectionSchema['fields']
  default_sorting_field?: string
}

export interface StoredAlias {
  name: string
  collection_name: string
}

export interface StoredKey {
  id: number
  description: string
  actions?: string[]
  collections?: string[]
}

export interface SearchResponse {
  found: number
  hits: { document: Record<string, unknown> }[]
  facet_counts?: {
    field_name: string
    stats?: { min?: number; max?: number }
    counts: { value: string; count: number }[]
  }[]
}

export class TypesenseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'TypesenseError'
  }
}

const REQUEST_TIMEOUT_MS = 60_000

/**
 * A deliberately small client over `fetch`.
 *
 * The generated project uses the official `typesense` package; the CLI needs only
 * six calls, so adding a runtime dependency to install and keep in step with the
 * server version buys nothing here.
 */
export function createTypesenseClient(baseUrl: string, apiKey: string): TypesenseClient {
  const root = baseUrl.replace(/\/+$/, '')
  // fetch quotes a header value it refuses in its error, and the CLI prints errors.
  const redact = (message: string) =>
    apiKey === '' ? message : message.split(apiKey).join('<api key>')

  async function request(
    method: string,
    path: string,
    options: { body?: string; contentType?: string; allow404?: boolean } = {},
  ): Promise<{ status: number; text: string }> {
    let response: Response
    try {
      response = await fetch(`${root}${path}`, {
        method,
        headers: {
          'X-TYPESENSE-API-KEY': apiKey,
          ...(options.contentType === undefined ? {} : { 'Content-Type': options.contentType }),
        },
        body: options.body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // A redirect to another host would carry the key header with it: fetch
        // strips only Authorization. Typesense never redirects, so refuse them.
        redirect: 'error',
      })
    } catch (error) {
      throw new TypesenseError(
        redact(
          `Could not reach Typesense at ${root}${path}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
        0,
      )
    }

    const text = await response.text()
    if (!response.ok && !(options.allow404 === true && response.status === 404)) {
      throw new TypesenseError(
        redact(`Typesense replied ${response.status} to ${method} ${path}: ${text.slice(0, 300)}`),
        response.status,
      )
    }
    return { status: response.status, text }
  }

  async function requestJson<T>(
    method: string,
    path: string,
    options?: { body?: string; contentType?: string },
  ): Promise<T> {
    const { text } = await request(method, path, options)
    return JSON.parse(text) as T
  }

  return {
    async collectionExists(name) {
      const { status } = await request('GET', `/collections/${encodeURIComponent(name)}`, {
        allow404: true,
      })
      return status === 200
    },

    async getDocument(name, id) {
      return requestJson<Record<string, unknown>>(
        'GET',
        `/collections/${encodeURIComponent(name)}/documents/${encodeURIComponent(id)}`,
      )
    },

    async getCollection(name) {
      return requestJson<StoredCollection>('GET', `/collections/${encodeURIComponent(name)}`)
    },

    async listCollections() {
      return requestJson<StoredCollection[]>('GET', '/collections')
    },

    async listAliases() {
      const { aliases } = await requestJson<{ aliases?: StoredAlias[] }>('GET', '/aliases')
      return aliases ?? []
    },

    async createCollection(schema) {
      await request('POST', '/collections', {
        body: JSON.stringify(schema),
        contentType: 'application/json',
      })
    },

    async deleteCollection(name) {
      await request('DELETE', `/collections/${encodeURIComponent(name)}`, { allow404: true })
    },

    async importDocuments(name, jsonl, action = 'upsert') {
      // action=upsert makes a re-import over existing documents safe.
      const { text } = await request(
        'POST',
        `/collections/${encodeURIComponent(name)}/documents/import?action=${action}`,
        { body: jsonl, contentType: 'text/plain' },
      )
      return text
    },

    async createKey(spec) {
      return requestJson<CreatedKey>('POST', '/keys', {
        body: JSON.stringify(spec),
        contentType: 'application/json',
      })
    },

    async listKeys() {
      const { keys } = await requestJson<{ keys: StoredKey[] }>('GET', '/keys')
      return keys ?? []
    },

    async getKey(id) {
      const { status, text } = await request('GET', `/keys/${id}`, { allow404: true })
      return status === 404 ? undefined : (JSON.parse(text) as StoredKey)
    },

    async deleteKey(id) {
      await request('DELETE', `/keys/${id}`, { allow404: true })
    },

    async search(name, params) {
      const query = new URLSearchParams(params).toString()
      if (query.length > 3500) {
        const { results } = await requestJson<{
          results: (SearchResponse & { code?: number; error?: string })[]
        }>('POST', '/multi_search', {
          contentType: 'application/json',
          body: JSON.stringify({
            searches: [{ collection: name, ...params, per_page: Number(params.per_page ?? 10) }],
          }),
        })
        const result = results[0]
        if (!result) throw new Error('Missing Typesense search response.')
        if (result.error) throw new TypesenseError(redact(result.error), result.code ?? 500)
        return result
      }
      return requestJson<SearchResponse>(
        'GET',
        `/collections/${encodeURIComponent(name)}/documents/search?${query}`,
      )
    },
  }
}
