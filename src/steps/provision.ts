import path from 'node:path'
import { execa } from 'execa'
import type { LocalProjectConfig, ServerConfig } from '../config.js'
import { writeComposeFile } from './compose.js'
import {
  composeUp,
  describeStartFailure,
  waitForHealth,
  type WaitForHealthOptions,
} from './server.js'
import { composePull, missingImages } from '../util/docker.js'
import { createPullTracker } from '../util/pullProgress.js'
import { createTypesenseClient, TypesenseError } from '../util/typesense.js'

export interface ProvisionOptions {
  /** Progress callback, so the CLI can render a step per stage. */
  onStep?: (message: string) => void
  /** Health-poll tuning. Defaults to a 60s budget. */
  health?: WaitForHealthOptions
}

export interface ProvisionedServer {
  adminKey: string
  baseUrl: string
  envFile: string
  composeFile: string
}

/**
 * 127.0.0.1 rather than localhost: on some setups localhost resolves to ::1 first
 * while the published port is bound to IPv4, which looks exactly like a server
 * that never came up.
 */
export function serverBaseUrl(server: ServerConfig): string {
  return server.kind === 'docker' ? `http://127.0.0.1:${server.port}` : server.url
}

/**
 * /health answers without a key, so it passes for any Typesense on the port.
 * Only a request with this project's admin key proves it is the right server.
 */
async function assertAcceptsAdminKey(
  baseUrl: string,
  adminKey: string,
  port: number,
): Promise<void> {
  try {
    await createTypesenseClient(baseUrl, adminKey).listKeys()
  } catch (error) {
    if (!(error instanceof TypesenseError) || error.status !== 401) throw error
    throw new Error(
      `A Typesense server answers on port ${port}, but it is not the one this project ` +
        `started: it rejected this project's admin key. Stop it, or re-run with --port ${port + 1}.`,
      { cause: error },
    )
  }
}

export async function localKey(cwd: string, url: string) {
  const read = async (...args: string[]) =>
    (await execa('docker', ['compose', ...args], { cwd })).stdout.trim()
  const address = await read('port', 'typesense', '8108')
  if (url !== `http://${address}` || !address.startsWith('127.0.0.1:'))
    throw new Error('The configured address does not match the local Docker server.')
  const key = await read('exec', '-T', 'typesense', 'cat', '/run/typesense/key')
  if (!key) throw new Error('Start the local Typesense service before continuing.')
  return key
}

export async function provisionServer(
  config: LocalProjectConfig,
  { onStep = () => {}, health }: ProvisionOptions = {},
): Promise<ProvisionedServer> {
  const { server, template, targetDir } = config
  const envFile = path.join(targetDir, template.env.file)
  const baseUrl = serverBaseUrl(server)

  const composeFile = await writeComposeFile(targetDir, {
    projectName: config.projectName,
    targetDir,
    port: server.port,
  })
  onStep('Wrote docker-compose.yml (CORS enabled)')

  // Pull as its own reported step. `compose up` would pull silently, leaving the
  // spinner on a stale message for however long the download takes — which on a
  // cold cache looks exactly like a hang.
  const missing = await missingImages(targetDir)
  if (missing.length > 0) {
    const tracker = createPullTracker()
    // "(first run)" explains why this particular run is the slow one.
    const label = `${missing.join(', ')} (first run)`
    onStep(tracker.describe(label))
    await composePull(targetDir, (line) => {
      if (tracker.ingest(line)) onStep(tracker.describe(label))
    })
  }

  try {
    await composeUp(targetDir)
  } catch (error) {
    throw new Error(
      describeStartFailure(error instanceof Error ? error.message : String(error), server.port),
      { cause: error },
    )
  }
  onStep(`Started Typesense on :${server.port}`)

  onStep('Waiting for /health')
  await waitForHealth(baseUrl, health)
  const adminKey = await localKey(targetDir, baseUrl)
  await assertAcceptsAdminKey(baseUrl, adminKey, server.port)
  onStep('Server is healthy')

  return { adminKey, baseUrl, envFile, composeFile }
}
