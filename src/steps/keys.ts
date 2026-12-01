import type { KeySpec, TypesenseClient } from '../util/typesense.js'

/** Marks the keys this CLI owns, so re-runs replace rather than accumulate. */
export const SEARCH_KEY_DESCRIPTION = 'create-typesense-app search-only key'

/**
 * The whole point of the project, in one object.
 *
 * `documents:search` on exactly the given collections. This key can read search
 * results and nothing else: it cannot write documents, drop a collection, or
 * mint further keys. It is the only key that ever reaches the browser.
 */
export function searchOnlyKeySpec(
  collections: string[],
  description = SEARCH_KEY_DESCRIPTION,
): KeySpec {
  return { description, actions: ['documents:search'], collections }
}

/**
 * Creates the browser-safe key, then deletes any key with the same description,
 * which an earlier run made. For a server that one project owns, such as the
 * local one; an existing server's key is replaced by id instead.
 *
 * Typesense returns a key's value only at creation time, so a previous key cannot
 * be recovered and reused — it has to be replaced. The new key comes first, so a
 * failed creation leaves the old key working.
 */
export async function createSearchOnlyKey(
  client: TypesenseClient,
  collections: string[],
  description = SEARCH_KEY_DESCRIPTION,
): Promise<string> {
  const created = await client.createKey(searchOnlyKeySpec(collections, description))
  if (typeof created.value !== 'string' || created.value === '') {
    throw new Error('Typesense created a key but returned no value for it.')
  }
  for (const key of await client.listKeys()) {
    if (key.description === description && key.id !== created.id) {
      await client.deleteKey(key.id)
    }
  }
  return created.value
}
