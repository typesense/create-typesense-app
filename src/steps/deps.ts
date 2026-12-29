import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execa } from 'execa'
import {
  addArgs,
  type PackageManager,
  type PackageManagerName,
  denyBuildScripts,
  prepareProject,
} from '../packageManager.js'
import { packageName, type TemplateManifest } from '../templates.js'

export interface InstallOptions {
  onStep?: (message: string) => void
}

export interface InstallStep {
  args: string[]
  description: string
}

/**
 * The package manager invocations an install needs, in order.
 *
 * devDeps go first, which is not arbitrary. A starter can pin a version its own
 * framework does not support — create-vite's qwik template pins vite@^8 while
 * @builder.io/qwik declares `peer vite@">=5 <8"`, so even a plain `npm install`
 * on the untouched scaffold fails. A template corrects that through devDeps, and
 * the correction only helps if it lands before anything else is resolved.
 */
export function installPlan(
  deps: string[],
  devDeps: string[],
  pm: PackageManagerName = 'npm',
): InstallStep[] {
  const steps: InstallStep[] = []
  if (devDeps.length > 0) {
    steps.push({
      args: addArgs(pm, devDeps, true),
      description: `Installing ${devDeps.map(packageName).join(', ')}`,
    })
  }
  if (deps.length > 0) {
    steps.push({
      args: addArgs(pm, deps, false),
      description: `Installing ${deps.map(packageName).join(', ')}`,
    })
  }
  return steps
}

/**
 * Installs the template's dependencies.
 *
 * The scaffold step runs the framework CLI with install skipped, so these passes
 * install the framework's own dependencies and the template's together instead of
 * paying for a separate full install.
 */
export async function installDependencies(
  targetDir: string,
  deps: string[],
  devDeps: string[],
  pm: PackageManager,
  { onStep = () => {} }: InstallOptions = {},
): Promise<void> {
  await prepareProject(targetDir, pm)

  async function run(args: string[], description: string): Promise<void> {
    onStep(description)
    try {
      await execa(pm.name, args, { cwd: targetDir, timeout: 900_000, stdin: 'ignore' })
    } catch (error) {
      const stderr =
        typeof error === 'object' && error !== null && 'stderr' in error
          ? String((error as { stderr?: unknown }).stderr ?? '').trim()
          : ''
      throw new Error(
        `\`${pm.name} ${args.join(' ')}\` failed in ${targetDir}${stderr ? `:\n${stderr}` : '.'}`,
        { cause: error },
      )
    }
  }

  for (const step of installPlan(deps, devDeps, pm.name)) {
    await run(step.args, step.description)
  }
  const denied = await denyBuildScripts(targetDir, pm)
  if (denied.length > 0) onStep(`Denied the build scripts of ${denied.join(', ')}`)
}

/** Merges scripts into the project's package.json, leaving the framework's own alone. */
export function mergeScripts(packageJson: string, scripts: Record<string, string>): string {
  const parsed = JSON.parse(packageJson) as Record<string, unknown> & {
    scripts?: Record<string, string>
  }

  parsed.scripts = { ...(parsed.scripts ?? {}), ...scripts }

  // npm writes package.json with two-space indent and a trailing newline.
  return `${JSON.stringify(parsed, null, 2)}\n`
}

export async function addPackageScripts(
  targetDir: string,
  scripts: Record<string, string>,
): Promise<void> {
  const file = path.join(targetDir, 'package.json')
  const contents = await readFile(file, 'utf8').catch(() => undefined)
  if (contents === undefined) {
    throw new Error(`No package.json in ${targetDir} to add scripts to.`)
  }
  await writeFile(file, mergeScripts(contents, scripts), 'utf8')
}

/**
 * Scripts added alongside the framework's own.
 *
 * The two docker commands are framework-agnostic and need no flags, because the
 * generated compose file uses no variable substitution. Only the seed runner is
 * framework-specific, and it comes from the manifest.
 *
 * `typesense:down` deliberately omits `--volumes`. It is the everyday "stop for
 * now" command, and wiping the index on every stop would bring the app back empty
 * until it was reseeded. A deliberate wipe is `docker compose down --volumes`.
 */
export function projectScripts(template: TemplateManifest): Record<string, string> {
  return {
    seed: template.seedCommand,
    'typesense:up': 'docker compose up --detach',
    'typesense:down': 'docker compose down',
  }
}
