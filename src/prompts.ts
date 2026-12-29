import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { prepareDataset, validateCollectionName, type Dataset } from './steps/importData.js'
import { inferSearchConfig } from './steps/searchConfig.js'
import {
  cancel,
  confirm,
  isCancel,
  log,
  multiselect,
  note,
  password,
  select,
  text,
} from '@clack/prompts'
import { ADMIN_KEY_VAR, DEFAULT_PORT, DEFAULT_PROJECT_NAME, STATE_FILE } from './constants.js'
import { validateServerUrl } from './cli.js'
import { COMPOSE_FILE } from './steps/compose.js'
import {
  adminKeyNeeds,
  adminKeyProblem,
  checkAdminKey,
  inspectExistingServer,
  KeyRefusedError,
  listCollections,
  patternMessage,
  scopesExactly,
} from './steps/existingServer.js'
import type { SearchConfig, SearchField } from './steps/searchConfig.js'
import { waitForHealth } from './steps/server.js'
import { hasRunState } from './util/state.js'
import type { ProjectConfig, ServerConfig } from './config.js'
import type { PackageManager } from './packageManager.js'
import { resolveTemplateWithoutPrompting, type TemplateManifest } from './templates.js'
import type { DockerStatus } from './util/docker.js'
import { isPortInUse, nextFreePort } from './util/port.js'
import { createTypesenseClient, type StoredAlias, type StoredCollection } from './util/typesense.js'

export interface PromptOptions {
  data?: Dataset
  books?: boolean
  templates: TemplateManifest[]
  docker: DockerStatus
  cwd: string
  /** Pre-filled from a positional argument, skips the name prompt. */
  projectName?: string
  /** Pre-filled from `--template`, skips the framework prompt. */
  templateId?: string
  port: number
  /** From `--server-url`: an existing server, so no Docker. */
  serverUrl?: string
  /** From `--collections`. */
  collections?: string[]
  /** The existing server's admin key, from `--api-key-stdin` or the environment; never from a flag value. */
  adminKey?: string
  /** From `--package-manager`, or the one that started the CLI. */
  packageManager: PackageManager
}

/** Clack returns a symbol when the user hits Ctrl-C. Exit the way a shell expects. */
function unwrap<T>(value: T | symbol): T {
  if (isCancel(value)) {
    cancel('Cancelled. Nothing was written.')
    process.exit(130)
  }
  return value
}

export function validateProjectName(value: string): string | undefined {
  const name = value.trim()
  if (name === '') return 'Project name is required.'
  if (/[/\\]/.test(name)) return 'Use a single directory name, not a path.'
  if (name === '.' || name === '..') return 'Pick a real directory name.'
  if (name.startsWith('.')) return 'Project name cannot start with a dot.'
  if (!/^[a-z0-9._-]+$/.test(name)) {
    return 'Use lowercase letters, numbers, dots, dashes and underscores only (it becomes an npm package name).'
  }
  return undefined
}

/**
 * Files a previous run of this CLI leaves behind. A directory containing only
 * these is a resumed run, not a collision — otherwise every failed
 * run would need a manual `rm -rf` before retrying.
 *
 * Env files are matched by pattern because the name is the template's choice.
 */
function isOurOwnArtifact(entry: string): boolean {
  // 'data' holds the downloaded dataset and the copied schema.
  if (['.git', '.DS_Store', STATE_FILE, COMPOSE_FILE, 'data'].includes(entry)) return true
  return /^\.env(\..+)?$/.test(entry)
}

export function validateTargetDir(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined
  if (!statSync(dir).isDirectory()) return `${dir} already exists and is not a directory.`

  // A run that crashed part-way left its marker: resuming is exactly what should
  // happen, whatever else is in there. This is the precise signal —
  // the filename matching below is only a fallback for a run that failed before
  // the marker could be written.
  if (hasRunState(dir)) return undefined

  const entries = readdirSync(dir).filter((entry) => !isOurOwnArtifact(entry))
  if (entries.length > 0) {
    return `${path.basename(dir)}/ is not empty (${entries.length} ${
      entries.length === 1 ? 'entry' : 'entries'
    }). Pick another name.`
  }
  return undefined
}

async function askProjectName(options: PromptOptions): Promise<string> {
  if (options.projectName !== undefined) {
    const nameError = validateProjectName(options.projectName)
    if (nameError) throw new Error(nameError)
    const dirError = validateTargetDir(path.resolve(options.cwd, options.projectName))
    if (dirError) throw new Error(dirError)
    return options.projectName
  }

  const answer = unwrap(
    await text({
      message: 'Project name',
      placeholder: DEFAULT_PROJECT_NAME,
      defaultValue: DEFAULT_PROJECT_NAME,
      validate: (value) => {
        const name = (value || DEFAULT_PROJECT_NAME).trim()
        return validateProjectName(name) ?? validateTargetDir(path.resolve(options.cwd, name))
      },
    }),
  )
  return answer.trim()
}

async function askTemplate(options: PromptOptions): Promise<TemplateManifest> {
  const settled = resolveTemplateWithoutPrompting(options.templates, options.templateId)
  if (settled !== undefined) return settled

  const id = unwrap(
    await select({
      message: 'Framework?',
      options: options.templates.map((template) => ({
        value: template.id,
        label: template.name,
        hint: template.deps.join(', '),
      })),
    }),
  )
  // `select` returns one of the values we just supplied, so this always matches.
  return options.templates.find((template) => template.id === id) as TemplateManifest
}

type ServerTarget =
  | Extract<ServerConfig, { kind: 'docker' }>
  | { kind: 'byo'; url: string; flavour: 'existing' | 'cloud'; hint?: string }

async function askServer(options: PromptOptions): Promise<ServerTarget> {
  const dockerHint = options.docker.available
    ? 'recommended'
    : `unavailable — ${options.docker.reason}`

  const kind = unwrap(
    await select<'docker' | 'existing' | 'cloud'>({
      message: 'Typesense server?',
      initialValue: options.docker.available ? 'docker' : 'existing',
      options: [
        {
          value: 'docker',
          label: 'Spin one up locally with Docker',
          hint: dockerHint,
        },
        {
          value: 'existing',
          label: 'I already have one running',
          hint: 'bring your own URL and admin key',
        },
        { value: 'cloud', label: 'Typesense Cloud', hint: 'paste your cluster URL and admin key' },
      ],
    }),
  )

  if (kind === 'docker') {
    if (!options.docker.available) {
      // Don't hard-fail; the existing server paths are still open.
      log.warn(
        `Docker is unavailable: ${options.docker.reason}\n` +
          'Pick "I already have one running" or "Typesense Cloud" instead.',
      )
      return askServer(options)
    }
    return { kind: 'docker', port: options.port }
  }

  return askExistingServer(kind)
}

/**
 * The URL of a server the developer already runs.
 *
 * `hint` is printed above the key prompt, for the case where the CLI found the
 * server itself and can say where its key most likely is.
 */
async function askExistingServer(
  kind: 'existing' | 'cloud',
  defaultUrl = `http://localhost:${DEFAULT_PORT}`,
  hint?: string,
): Promise<ServerTarget> {
  const fallback = kind === 'cloud' ? '' : defaultUrl
  const url = unwrap(
    await text({
      message: kind === 'cloud' ? 'Cluster URL' : 'Server URL',
      placeholder: kind === 'cloud' ? 'https://xxx.a1.typesense.net' : defaultUrl,
      defaultValue: fallback,
      validate: (value) => validateServerUrl(value || fallback),
    }),
  )
  const serverUrl = (url || fallback).trim().replace(/\/+$/, '')
  return { kind: 'byo', url: serverUrl, flavour: kind, hint }
}

/**
 * Asks for the admin key until the run can use it, or the developer presses
 * Ctrl+C. The key gets the same checks the run makes. A key from the
 * environment is tried first, and asked for again if it fails.
 */
async function askUntilKeyWorks(
  { url, flavour, hint }: Extract<ServerTarget, { kind: 'byo' }>,
  options: PromptOptions,
  importing: boolean,
): Promise<ServerConfig> {
  let adminKey = options.adminKey
  if (adminKey === undefined) {
    if (hint) log.info(hint)
    log.info(
      importing
        ? 'The CLI uses your admin key to create the collection if needed, import documents and create a search-only key for the browser. It never saves the admin key.'
        : adminKeyNeeds(),
    )
  }

  for (;;) {
    adminKey ??= await askAdminKey()
    const checked = await checkKey(url, flavour, adminKey, options.collections, importing)
    if ('server' in checked) return checked.server
    if ('empty' in checked) {
      // The key works; a new key would not help. Keep it, and check again once
      // the developer has made a collection.
      log.warn(emptyCollectionsMessage(url))
      const next = unwrap(
        await select({
          message: 'When the collection exists:',
          options: [
            { value: 'again', label: 'Check again' },
            { value: 'exit', label: 'Exit' },
          ],
        }),
      )
      if (next === 'exit') {
        cancel('Nothing was written.')
        process.exit(1)
      }
      continue
    }
    log.warn(checked.message)
    adminKey = undefined
  }
}

/**
 * The server config for a key that works, or why it does not. A refused key is
 * an answer, not an error; a server that does not answer still throws.
 */
async function checkKey(
  url: string,
  flavour: 'existing' | 'cloud',
  adminKey: string,
  named: string[] | undefined,
  importing: boolean,
): Promise<{ server: ServerConfig } | { empty: true } | { message: string }> {
  try {
    // Before the picker, so a wrong key does not cost a round of choices.
    await checkAdminKey(url, adminKey)
    if (importing) return { server: { kind: 'byo', flavour, url, adminKey, collections: [] } }
    // With --collections, the run does not need to list collections.
    let collections = named
    if (collections === undefined) {
      const listing = await listCollections(createTypesenseClient(url, adminKey))
      if (listing.collections.length === 0 && listing.aliases.length === 0) return { empty: true }
      collections = await pickCollections(listing.collections, listing.aliases)
    }
    const server: ServerConfig = { kind: 'byo', flavour, url, adminKey, collections }
    await inspectExistingServer(server)
    return { server }
  } catch (error) {
    if (error instanceof KeyRefusedError) return { message: error.message }
    throw error
  }
}

/** The key prompt's check. */
export function validateAdminKey(value: string | undefined): string | undefined {
  return adminKeyProblem((value ?? '').trim())
}

async function askAdminKey(): Promise<string> {
  return unwrap(
    await password({
      message: 'Admin key (used for this run only, not saved)',
      validate: validateAdminKey,
    }),
  ).trim()
}

/** The picker's options: each collection and alias, with its document count. */
export function collectionChoices(
  collections: Pick<StoredCollection, 'name' | 'num_documents'>[],
  aliases: StoredAlias[],
): { value: string; label: string; hint: string }[] {
  const count = new Map(
    collections.map((collection) => [collection.name, collection.num_documents]),
  )
  const documents = (name: string) => `${(count.get(name) ?? 0).toLocaleString()} documents`
  return [
    ...collections.map((collection) => ({
      value: collection.name,
      label: collection.name,
      hint: documents(collection.name),
    })),
    ...aliases.map((alias) => ({
      value: alias.name,
      label: alias.name,
      hint: `alias → ${alias.collection_name}, ${documents(alias.collection_name)}`,
    })),
  ]
}

/** The chosen names whose collection holds no documents. An alias counts its target. */
export function emptySelections(
  chosen: string[],
  collections: Pick<StoredCollection, 'name' | 'num_documents'>[],
  aliases: StoredAlias[],
): string[] {
  const count = new Map(
    collections.map((collection) => [collection.name, collection.num_documents]),
  )
  const target = new Map(aliases.map((alias) => [alias.name, alias.collection_name]))
  return chosen.filter((name) => (count.get(target.get(name) ?? name) ?? 0) === 0)
}

/** Asks which of the listed collections and aliases to search, with document counts. */
async function pickCollections(
  collections: StoredCollection[],
  aliases: StoredAlias[],
): Promise<string[]> {
  // A name Typesense would read as a pattern cannot be the browser key's scope.
  const options = collectionChoices(collections, aliases)
  const unscoped = options.filter(({ value }) => !scopesExactly(value)).map(({ value }) => value)
  if (unscoped.length > 0) log.warn(`Not offered: ${patternMessage(unscoped)}`)
  const offered = options.filter(({ value }) => scopesExactly(value))
  if (offered.length === 0) throw new Error(patternMessage(unscoped))
  const chosen = unwrap(
    await multiselect({ message: 'Collections to search?', options: offered, required: true }),
  )
  for (const name of emptySelections(chosen, collections, aliases)) {
    log.warn(`"${name}" has no documents, so its section will be empty.`)
  }
  return chosen
}

/**
 * Shows the inferred search config and, if the developer wants, lets them change
 * each part. Only offers what Typesense can do: searched and facet fields must be
 * indexed text, and the title must be a searched field so it can be highlighted.
 */
export async function reviewSearchConfig(
  name: string,
  fields: SearchField[],
  search: SearchConfig,
): Promise<SearchConfig> {
  note(
    [
      `Searches  ${search.queryBy.join(', ')}`,
      `Facets    ${search.facets.join(', ') || 'none'}`,
      `Title     ${search.title}`,
      `Image     ${search.image ?? 'none'}`,
    ].join('\n'),
    `Search config for "${name}"`,
  )
  if (unwrap(await confirm({ message: 'Use this search config?' }))) return search

  const choices = searchConfigChoices(fields)
  const option = (name: string) => ({ value: name, label: name })

  const queryBy = unwrap(
    await multiselect({
      message: 'Fields to search',
      options: choices.searchable.map(option),
      initialValues: search.queryBy,
      required: true,
    }),
  )
  const facets =
    choices.facetable.length === 0
      ? []
      : unwrap(
          await multiselect({
            message: 'Facets',
            options: choices.facetable.map(option),
            initialValues: search.facets,
            required: false,
          }),
        )
  const title = unwrap(
    await select({
      message: 'Hit title',
      options: queryBy.map(option),
      initialValue: queryBy.includes(search.title) ? search.title : queryBy[0],
    }),
  )
  const imageChoice = unwrap(
    await select({
      message: 'Image field',
      options: [{ value: '', label: 'none' }, ...choices.images.map(option)],
      initialValue: search.image ?? '',
    }),
  )

  // The review covers what to search and show. Sort, ranges and page size keep
  // their inferred values, and the developer can edit them in the file.
  return {
    ...search,
    ...buildSearchConfig(fields, {
      queryBy,
      facets,
      title,
      image: imageChoice === '' ? null : imageChoice,
    }),
  }
}

/**
 * The fields the review may offer for each part. Only what Typesense can do:
 * searched and facet fields must be indexed text, and the image must be a string.
 */
export function searchConfigChoices(fields: SearchField[]): {
  searchable: string[]
  facetable: string[]
  images: string[]
} {
  const named = fields.filter((field) => field.name !== '.*')
  const text = named.filter(
    (field) => (field.type === 'string' || field.type === 'string[]') && field.index !== false,
  )
  return {
    searchable: text.map((field) => field.name),
    facetable: text.filter((field) => field.facet === true).map((field) => field.name),
    images: named.filter((field) => field.type === 'string').map((field) => field.name),
  }
}

/** The search config from the review's answers. Keep the popularity count out of the hit. */
export function buildSearchConfig(
  fields: SearchField[],
  answers: Pick<SearchConfig, 'queryBy' | 'facets' | 'title' | 'image'>,
): Pick<SearchConfig, 'queryBy' | 'facets' | 'title' | 'image' | 'display'> {
  return {
    ...answers,
    display: fields
      .map((field) => field.name)
      .filter(
        (name) =>
          name !== '.*' &&
          name !== 'ratings_count' &&
          name !== answers.title &&
          name !== answers.image,
      ),
  }
}

export type PortAction = 'keep' | 'next' | 'ask-reuse' | 'ask-next'

/** What to do about the local server's port. Pure, so every branch is testable. */
export function portAction(inUse: boolean, typesense: boolean, interactive: boolean): PortAction {
  if (!inUse) return 'keep'
  if (!interactive) return 'next'
  return typesense ? 'ask-reuse' : 'ask-next'
}

/**
 * Settles the local server's port before anything is pulled or written.
 *
 * A Typesense already on the port can be reused, with its admin key, as an existing
 * server; anything else means moving to the next free port. `--yes` moves
 * without asking.
 */
async function settleLocalServer(port: number, interactive: boolean): Promise<ServerTarget> {
  const inUse = await isPortInUse(port)
  const typesense =
    inUse &&
    (await waitForHealth(`http://127.0.0.1:${port}`, { timeoutMs: 1_500 }).then(
      () => true,
      () => false,
    ))

  const action = portAction(inUse, typesense, interactive)
  if (action === 'keep') return { kind: 'docker', port }

  const next = await nextFreePort(port)
  if (action === 'next') {
    log.info(`Port ${port} is in use, so the local server will use port ${next}.`)
  } else if (action === 'ask-reuse') {
    const choice = unwrap(
      await select({
        message: `Typesense already runs at localhost:${port}.`,
        options: [
          { value: 'reuse', label: 'Use it', hint: 'asks for its admin key' },
          { value: 'new', label: `Start a new local server on port ${next}` },
        ],
      }),
    )
    if (choice === 'reuse') {
      return askExistingServer(
        'existing',
        `http://localhost:${port}`,
        'Use the admin key for the existing server.',
      )
    }
  } else {
    const move = unwrap(
      await confirm({
        message: `Port ${port} is used by another program. Start Typesense on port ${next}?`,
      }),
    )
    if (!move) {
      cancel(`Cancelled. Free port ${port}, or pass another one with --port.`)
      process.exit(130)
    }
  }
  return { kind: 'docker', port: next }
}

export async function confirmImport(name: string, overwrite: boolean): Promise<boolean> {
  if (overwrite) {
    log.warn(
      `Collection "${name}" already exists. Upserting will overwrite documents with matching IDs. Fields missing from the file will be removed from those documents. Other documents stay unchanged. Rows without IDs create new documents.`,
    )
  }
  return unwrap(
    await confirm({
      message: overwrite ? `Upsert documents into "${name}"?` : `Import into ${name}?`,
      initialValue: !overwrite,
    }),
  )
}

async function askData(kind: ServerTarget['kind'], cwd: string): Promise<Dataset | undefined> {
  const source = unwrap(
    await select({
      message: 'What would you like to search?',
      options: [
        {
          value: 'default',
          label: kind === 'docker' ? 'Use the sample books dataset' : 'Search existing collections',
        },
        {
          value: 'file',
          label: 'Import a JSON or JSONL file',
          hint:
            kind === 'docker'
              ? 'creates a new collection'
              : 'create a collection or upsert documents',
        },
      ],
    }),
  )
  if (source !== 'file') return

  for (;;) {
    const input = unwrap(
      await text({
        message: 'Path to your JSON or JSONL file',
        placeholder: './products.json',
        validate: (value) => (value?.trim() ? undefined : 'Enter a file path.'),
      }),
    )
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
    const file = input.startsWith('~/')
      ? path.resolve(homedir(), input.slice(2))
      : path.resolve(cwd, input)
    let data: Dataset
    try {
      if (!statSync(file).isFile()) throw new Error('Choose a file, not a directory.')
      data = await prepareDataset(file)
      inferSearchConfig(data.schema, data.samples)
    } catch (error) {
      log.warn(error instanceof Error ? error.message : String(error))
      continue
    }
    const name = data.schema.name
    data.schema.name =
      unwrap(
        await text({
          message: 'Collection name',
          placeholder: name,
          defaultValue: name,
          validate: (value) => validateCollectionName(value?.trim() || name),
        }),
      ).trim() || name
    return data
  }
}

export async function resolveProject(
  options: PromptOptions,
  yes: boolean,
): Promise<{ config: ProjectConfig; data?: Dataset }> {
  const defaults = yes ? resolveDefaults(options) : undefined
  if (!yes && !options.docker.available) {
    log.warn(`Docker not usable: ${options.docker.reason}`)
    log.info('You can still use a Typesense server that you already run.')
    if (options.data && !options.serverUrl)
      throw new Error('Start Docker or specify --server-url to import your data.')
  }

  const projectName = defaults?.projectName ?? (await askProjectName(options))
  const template = defaults?.template ?? (await askTemplate(options))
  const targetDir = path.resolve(options.cwd, projectName)
  let target: ServerTarget
  if (defaults) target = defaults.server
  else if (options.serverUrl)
    target = { kind: 'byo', url: options.serverUrl, flavour: serverFlavour(options.serverUrl) }
  else if (options.data) target = { kind: 'docker', port: options.port }
  else target = await askServer(options)

  // Resolve reuse first. A running local server has the same choices as a remote one.
  if (target.kind === 'docker' && !hasRunState(targetDir))
    target = await settleLocalServer(target.port, !yes && !options.data)

  const data =
    yes || options.data || options.collections || options.books
      ? options.data
      : await askData(target.kind, options.cwd)
  const server =
    target.kind === 'docker'
      ? target
      : (defaults?.server ?? (await askUntilKeyWorks(target, options, !!data)))
  return {
    config: { projectName, targetDir, template, server, packageManager: options.packageManager },
    data,
  }
}

/** A Typesense Cloud cluster is any host under typesense.net. */
export function serverFlavour(url: string): 'cloud' | 'existing' {
  return /\.typesense\.net$/.test(new URL(url).hostname) ? 'cloud' : 'existing'
}

export function emptyCollectionsMessage(url: string): string {
  const guidance =
    serverFlavour(url) === 'cloud'
      ? 'Use the Typesense Cloud dashboard to create a collection and import documents.'
      : 'Use the Typesense API to create a collection and import documents on this server.'
  return `There are no collections on ${url} yet.\n${guidance}`
}

/** `--server-url` settles the server; the key comes from the environment, stdin or a prompt. */
function existingServerFromFlags(
  options: PromptOptions,
  adminKey: string | undefined,
): ServerConfig {
  if (adminKey === undefined || adminKey === '') {
    throw new Error(
      `--server-url needs the server's admin key: set ${ADMIN_KEY_VAR}, or pipe it in with --api-key-stdin.`,
    )
  }
  return {
    kind: 'byo',
    flavour: serverFlavour(options.serverUrl ?? ''),
    url: options.serverUrl ?? '',
    adminKey,
    collections: options.collections ?? [],
  }
}

/** Non-interactive resolution for `--yes`: first template, local Docker, books. */
export function resolveDefaults(options: PromptOptions): ProjectConfig {
  const projectName = options.projectName ?? DEFAULT_PROJECT_NAME

  const nameError = validateProjectName(projectName)
  if (nameError) throw new Error(nameError)

  const targetDir = path.resolve(options.cwd, projectName)
  const dirError = validateTargetDir(targetDir)
  if (dirError) throw new Error(dirError)

  const template =
    resolveTemplateWithoutPrompting(options.templates, options.templateId) ?? options.templates[0]
  if (template === undefined) {
    throw new Error('No templates are bundled with this package.')
  }

  if (options.serverUrl !== undefined) {
    return {
      projectName,
      targetDir,
      template,
      server: existingServerFromFlags(options, options.adminKey),
      packageManager: options.packageManager,
    }
  }

  if (!options.docker.available) {
    throw new Error(
      `--yes defaults to a local Docker server, but ${options.docker.reason}\n` +
        'Start Docker, or pass --server-url to search an existing server.',
    )
  }

  return {
    projectName,
    targetDir,
    template,
    server: { kind: 'docker', port: options.port },
    packageManager: options.packageManager,
  }
}
