#!/usr/bin/env node
import path from 'node:path'
import { createTypesenseClient } from './util/typesense.js'
import { generateGuide } from './steps/agents.js'
import { syncProject } from './steps/sync.js'
import { inferSearchConfig } from './steps/searchConfig.js'
import {
  importRun,
  planImport,
  prepareDataset,
  importDataset,
  LOCAL_DATA,
  type Dataset,
} from './steps/importData.js'
import { intro, log, note, outro, spinner } from '@clack/prompts'
import pc from 'picocolors'
import { USAGE, isInteractive, parseCliArgs, type CliArgs } from './cli.js'
import { checkPackageManager, fromUserAgent, type PackageManager } from './packageManager.js'
import { ADMIN_KEY_VAR } from './constants.js'
import type { ProjectConfig } from './config.js'
import { readPackageVersion, templatesDir } from './paths.js'
import { confirmImport, resolveProject, reviewSearchConfig } from './prompts.js'
import { readFileSync } from 'node:fs'
import { rmdir } from 'node:fs/promises'
import { addPackageScripts, installDependencies, projectScripts } from './steps/deps.js'
import { runDevServer } from './steps/devServer.js'
import { applyOverlay, removeSuperseded } from './steps/overlay.js'
import {
  adminKeyProblem,
  checkAdminKey,
  inspectCollection,
  configureCollections,
  type ExistingServerResult,
  type InspectedCollection,
  existingServerNotice,
  inspectExistingServer,
  setUpExistingServer,
} from './steps/existingServer.js'
import { type ProvisionedServer, provisionServer } from './steps/provision.js'
import { ensureScaffold } from './steps/scaffold.js'
import { type SearchSetupResult, setUpSearch } from './steps/searchSetup.js'
import { assertAdminKeyNeverPublic, nextStepsLines, summaryLines } from './summary.js'
import { loadTemplates } from './templates.js'
import { checkDocker } from './util/docker.js'
import { clearRunState, markRunStarted, readRunState } from './util/state.js'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function logError(error: unknown): void {
  log.error(messageOf(error))
}

async function main(): Promise<number> {
  let cli: CliArgs
  try {
    cli = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${pc.red('✖')} ${messageOf(error)}\n\n${USAGE}`)
    return 1
  }

  if (cli.help) {
    process.stdout.write(USAGE)
    return 0
  }
  if (cli.version) {
    process.stdout.write(`${await readPackageVersion()}\n`)
    return 0
  }

  // Reading stdin in a terminal would wait for typed input and show the key on
  // screen as it is typed. The flag is for a key piped in by a script.
  if (cli.apiKeyStdin && process.stdin.isTTY === true) {
    process.stderr.write(
      `${pc.red('✖')} --api-key-stdin reads the key from a pipe, for example:\n` +
        '  create-typesense-app my-app --yes --server-url <url> --api-key-stdin < key.txt\n' +
        'In a terminal, leave the flag out: the CLI asks for the key and hides what you type.\n',
    )
    return 1
  }

  // Checked before the banner so a non-interactive run fails on one clean line.
  if (!cli.sync && !cli.yes && !isInteractive()) {
    process.stderr.write(
      `${pc.red('✖')} No interactive terminal detected. Re-run with --yes to accept the defaults.\n`,
    )
    return 1
  }

  // An existing server's admin key. Never a flag value: that would land in shell
  // history and CI logs.
  const adminKey = cli.apiKeyStdin
    ? readFileSync(0, 'utf8').trim()
    : process.env[ADMIN_KEY_VAR]?.trim() || undefined
  // Taken out of the environment before the first child process: `docker`, the
  // scaffolder, `npm install` scripts and the dev server would all inherit it,
  // and none of them needs the key.
  delete process.env[ADMIN_KEY_VAR]
  const keyProblem = adminKey === undefined ? undefined : adminKeyProblem(adminKey)
  if (keyProblem !== undefined) {
    process.stderr.write(`${pc.red('✖')} ${keyProblem}\n`)
    return 1
  }

  if (cli.sync) {
    await syncProject(process.cwd(), adminKey, cli.dryRun, console.log, !cli.apiKeyStdin)
    return 0
  }
  const suppliedData = cli.data
    ? await prepareDataset(path.resolve(cli.data), cli.collection, !!cli.upsert)
    : undefined

  // The flag wins. The user agent still gives the version when it names the same
  // package manager, which Yarn under Corepack needs.
  const started = fromUserAgent(process.env.npm_config_user_agent)
  let packageManager: PackageManager
  try {
    packageManager = await checkPackageManager(
      cli.packageManager === undefined || cli.packageManager === started.name
        ? started
        : { name: cli.packageManager },
    )
  } catch (error) {
    process.stderr.write(`${pc.red('✖')} ${messageOf(error)}\n`)
    return 1
  }

  intro(pc.bgCyan(pc.black(' create-typesense-app ')))

  // Detect Docker up front — in parallel with loading manifests,
  // since the daemon probe is the slow one.
  const [templates, docker] = await Promise.all([loadTemplates(), checkDocker()])

  const options = {
    data: suppliedData,
    books: cli.books,
    templates,
    docker,
    cwd: process.cwd(),
    projectName: cli.projectName,
    templateId: cli.templateId,
    port: cli.port,
    serverUrl: cli.serverUrl,
    collections: cli.collections,
    adminKey,
    packageManager,
  }

  let config: ProjectConfig
  let data: Dataset | undefined
  try {
    ;({ config, data } = await resolveProject(options, cli.yes))
  } catch (error) {
    logError(error)
    return 1
  }

  const previous = await readRunState(config.targetDir)
  if (previous?.serverKind && previous.serverKind !== config.server.kind)
    throw new Error(
      'Resume with the original server mode or choose a fresh directory to switch servers.',
    )
  if (previous && !previous.importCollection && data)
    throw new Error(
      'Cannot switch an unfinished project to --data. Choose a new project directory.',
    )
  if (previous?.importCollection && previous.importCollection !== data?.schema.name)
    throw new Error(
      `Resume with --data for collection "${previous.importCollection}", or choose a new project directory.`,
    )

  const run = data ? await importRun(data.file, previous?.importRun) : undefined
  if (data) data.runId = run?.id

  // Belt and braces: the hard rule is asserted before anything can be written.
  assertAdminKeyNeverPublic(config.template.env.publicPrefix)

  note(summaryLines(config, data?.schema.name).join('\n'), 'Plan')

  // Before the scaffold, so a refused key or a missing collection writes nothing.
  // Every request here is a GET: the browser's key is created after the scaffold,
  // so a run that fails or is cancelled before then leaves nothing on the server.
  let inspected: InspectedCollection[] | undefined
  let upsert = !!cli.upsert
  if (data) {
    let overwrite = false
    if (config.server.kind === 'byo') {
      const { url, adminKey } = config.server
      if (cli.yes) await checkAdminKey(url, adminKey)
      const plan = await planImport(createTypesenseClient(url, adminKey), data, upsert, !cli.yes)
      data = plan.data
      upsert = plan.upsert
      overwrite = plan.overwrite
    }
    const { schema, samples } = data
    const search = inferSearchConfig(schema, samples)
    note(
      [
        `Sample: ${samples.length} documents`,
        `Search: ${search.queryBy.join(', ')}`,
        `Filters: ${search.facets.join(', ')}`,
        `Ranges: ${search.ranges.map((r) => r.field).join(', ')}`,
        `Sort: ${search.sort.map((s) => s.label).join(', ')}`,
      ].join('\n'),
      'Inferred schema',
    )
    if (!cli.yes && !(await confirmImport(schema.name, overwrite))) return 130
  } else if (config.server.kind === 'byo') {
    log.info(existingServerNotice(config.server.url))
    const check = spinner()
    check.start(`Checking ${config.server.url}`)
    try {
      inspected = await inspectExistingServer(config.server)
    } catch (error) {
      check.error('Could not use the existing server')
      logError(error)
      return 1
    }
    const names = inspected.map((collection) => `"${collection.name}"`).join(', ')
    check.stop(`Read the schemas of ${names}`)
    for (const collection of inspected) {
      // The interactive picker already warned about these.
      if (cli.yes && collection.documents === 0) {
        log.warn(`"${collection.name}" has no documents, so its section will be empty.`)
      }
      if (!cli.yes) {
        collection.search = await reviewSearchConfig(
          collection.name,
          collection.fields,
          collection.search,
        )
      }
    }
  }

  // Scaffolding has to come first: create-next-app refuses to run in a directory
  // that already holds files, so writing anything before it is a hard error.
  const build = spinner()
  build.start('Scaffolding the project')
  try {
    await ensureScaffold(config, { onStep: (step) => build.message(step) })

    // Only now can the run be marked resumable — before this the directory had to
    // be empty for the framework CLI's sake.
    await markRunStarted(config.targetDir, {
      version: 1,
      template: config.template.id,
      importCollection: data?.schema.name,
      importRun: run,
      serverKind: config.server.kind,
    })

    const written = await applyOverlay(
      path.join(templatesDir, config.template.id, config.template.files),
      config.targetDir,
    )
    build.message(`Wrote ${written.length} template files`)

    // An existing server is never seeded, so its project gets no seed script.
    const seedScript = config.template.seedCommand.split(' ').at(-1) ?? ''
    const removed = await removeSuperseded(config.targetDir, [
      ...config.template.remove,
      ...(config.server.kind === 'byo' ? [seedScript] : []),
    ])
    if (removed.length > 0) {
      build.message(`Removed ${removed.length} superseded scaffold files`)
    }
    if (config.server.kind === 'byo') {
      // Only succeeds when the seed script was alone in its directory.
      await rmdir(path.join(config.targetDir, path.dirname(seedScript))).catch(() => undefined)
    }

    await installDependencies(
      config.targetDir,
      config.template.deps,
      config.template.devDeps,
      config.packageManager,
      { onStep: (step) => build.message(step) },
    )

    if (config.server.kind === 'docker') {
      await addPackageScripts(config.targetDir, projectScripts(config.template))
      build.message('Added the seed and typesense scripts')
    }
  } catch (error) {
    build.error('Could not set up the project')
    logError(error)
    return 1
  }
  build.stop(`Scaffolded ${config.template.name}`)

  if (config.server.kind === 'byo') {
    const server = config.server
    if (data) inspected = [await loadData(data, server.url, server.adminKey, upsert)]
    if (!inspected) throw new Error('The existing server was not inspected.')
    const connect = spinner()
    connect.start(`Reading ${server.url}`)
    let existing: ExistingServerResult[]
    try {
      existing = await setUpExistingServer({ ...config, server }, inspected, {
        onStep: (step) => connect.message(step),
      })
    } catch (error) {
      connect.error('Could not use the existing server')
      throw error
    }
    connect.stop(
      `Wired ${existing.length} collection${existing.length === 1 ? '' : 's'} to the search UI`,
    )
    for (const { collection, found } of existing) {
      if (found > 0)
        log.success(`The new search-only key finds ${found} documents in "${collection}".`)
    }
    return finish(config, cli.yes, !!data)
  }

  const progress = spinner()
  progress.start('Starting Typesense')
  let provisioned: ProvisionedServer
  try {
    provisioned = await provisionServer(
      { ...config, server: config.server },
      {
        onStep: (step) => progress.message(step),
      },
    )
  } catch (error) {
    progress.error('Could not start Typesense')
    logError(error)
    return 1
  }
  progress.stop(`Typesense is healthy at ${provisioned.baseUrl}`)

  if (data) {
    const { baseUrl, adminKey } = provisioned
    const collection = await loadData(data, baseUrl, adminKey, upsert, config.targetDir)
    await configureCollections(config, { url: baseUrl, adminKey }, [collection], {
      dataset: LOCAL_DATA,
    })
    return finish(config, cli.yes, !!data)
  }

  const setup = spinner()
  setup.start('Setting up search')
  let search: SearchSetupResult
  try {
    search = await setUpSearch(config, provisioned, {
      onStep: (step) => setup.message(step),
    })
  } catch (error) {
    setup.error('Could not set up the collection')
    logError(error)
    return 1
  }
  setup.stop(`Indexed ${search.documentsImported} documents into "${search.collection}"`)

  log.success(
    `Typo tolerance works: ${pc.bold(`"${search.verification.query}"`)} → ` +
      `${pc.bold(search.verification.topHit)} (${search.verification.found} hits)`,
  )

  return finish(config, cli.yes, !!data)
}

async function finish(config: ProjectConfig, yes: boolean, imported: boolean) {
  await generateGuide(config)
  // The run completed, so the resume marker goes away: a finished project should
  // be refused next time, not silently scaffolded over.
  await clearRunState(config.targetDir)

  note(nextStepsLines(config, imported).join('\n'), 'Next')

  outro(`Done in ${config.projectName}.`)
  // With --yes, an agent or a script runs the CLI and starts the app itself.
  if (!yes)
    await runDevServer(
      config.projectName,
      config.targetDir,
      config.template,
      config.packageManager.name,
    )
  return 0
}

async function loadData(data: Dataset, url: string, key: string, upsert: boolean, dir?: string) {
  const client = createTypesenseClient(url, key)
  const { imported, failed } = await importDataset(client, data, upsert, dir)
  const message = `${imported} imported, ${failed} failed in ${data.schema.name}`
  if (failed) log.warn(message)
  else log.success(message)
  return inspectCollection(client, url, data.schema.name)
}

process.exitCode = await main().catch((error) => {
  logError(error)
  return 1
})
