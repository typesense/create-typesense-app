import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execa } from 'execa'

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number]

export interface PackageManager {
  name: PackageManagerName
  /** Known from the user agent or from `<name> --version`. Yarn needs it for `packageManager`. */
  version?: string
}

/** Yarn 1 has no `dlx`, and Yarn 2 and 3 are no longer supported upstream. */
const MIN_YARN_MAJOR = 4

export function isPackageManagerName(value: string): value is PackageManagerName {
  return (PACKAGE_MANAGERS as readonly string[]).includes(value)
}

/**
 * The package manager that started the CLI. `pnpm create`, `yarn create` and
 * `bun create` set `npm_config_user_agent` to, for example, `pnpm/10.4.1 npm/? node/v22.12.0`.
 * Anything else, `npx` included, is npm.
 */
export function fromUserAgent(userAgent: string | undefined): PackageManager {
  const [name = '', version] = (userAgent ?? '').split(' ')[0]?.split('/') ?? []
  if (!isPackageManagerName(name)) return { name: 'npm' }
  return version === undefined || version === '' ? { name } : { name, version }
}

/** Why the package manager cannot set up a project, or undefined when it can. */
export function packageManagerProblem(pm: PackageManager): string | undefined {
  if (pm.name !== 'yarn' || pm.version === undefined) return undefined
  const major = Number(pm.version.split('.')[0])
  if (Number.isInteger(major) && major >= MIN_YARN_MAJOR) return undefined
  return (
    `Yarn ${pm.version} is not supported: the CLI needs Yarn ${MIN_YARN_MAJOR} or later.\n` +
    'Enable Corepack (npm install --global corepack && corepack enable), or pass --package-manager npm.'
  )
}

/**
 * Checks that the package manager runs, and fills in its version.
 *
 * A Yarn version from the user agent is kept, not checked again: with Corepack,
 * `yarn --version` outside a project gives Corepack's default, which can be Yarn 1.
 */
export async function checkPackageManager(pm: PackageManager): Promise<PackageManager> {
  let resolved = pm
  if (pm.version === undefined) {
    const version = await execa(pm.name, ['--version'], { stdin: 'ignore', reject: false })
    if (version.exitCode !== 0 || typeof version.stdout !== 'string') {
      throw new Error(
        `${pm.name} is not installed, or it did not start: \`${pm.name} --version\` failed.`,
      )
    }
    resolved = { name: pm.name, version: version.stdout.trim() }
  }
  const problem = packageManagerProblem(resolved)
  if (problem !== undefined) throw new Error(problem)
  return resolved
}

/** The command that runs a package.json script, for example `pnpm run dev`. */
export function runScript(pm: PackageManagerName, script: string): string {
  if (pm === 'npm') return script === 'start' ? 'npm start' : `npm run ${script}`
  return `${pm} run ${script}`
}

/**
 * A manifest's `devCommand` (`npm run <script>` or `npm start`) for this package
 * manager. Any other command stays as it is.
 */
export function forPackageManager(command: string, pm: PackageManagerName): string {
  const match = /^npm (?:run (\S+)|(start))$/.exec(command)
  const script = match?.[1] ?? match?.[2]
  return script === undefined ? command : runScript(pm, script)
}

/**
 * Arguments that add packages to the project, as dependencies or devDependencies.
 *
 * pnpm 11 and later stops an install when a dependency has a build script that
 * the project did not approve. `denyBuildScripts` records a decision for each
 * one after the install, so the install itself must not stop.
 */
export function addArgs(pm: PackageManagerName, packages: string[], dev: boolean): string[] {
  if (pm === 'npm') return ['install', ...(dev ? ['--save-dev'] : []), ...packages]
  const flags = pm === 'pnpm' ? ['--config.strict-dep-builds=false'] : []
  return ['add', ...flags, ...(dev ? ['--dev'] : []), ...packages]
}

/** The package names under "Automatically ignored builds" in `pnpm ignored-builds`. */
export function ignoredBuilds(output: string): string[] {
  const lines = output.split('\n')
  const start = lines.findIndex((line) => line.startsWith('Automatically ignored builds'))
  if (start === -1) return []
  const names: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break
    const name = line.trim()
    if (/^[@\w][\w./@-]*$/.test(name)) names.push(name)
  }
  return names
}

/**
 * Denies every build script that the install skipped, and saves the decision in
 * pnpm-workspace.yaml. Without it, the developer's next `pnpm install` stops
 * with ERR_PNPM_IGNORED_BUILDS.
 *
 * Deny, not approve: the CLI does not choose to run code from a dependency, and
 * the packages that the templates install work without their scripts.
 * create-next-app makes the same choice for sharp. Before pnpm 11, an ignored
 * build is only a warning, so there is nothing to do.
 */
export async function denyBuildScripts(targetDir: string, pm: PackageManager): Promise<string[]> {
  const major = Number(pm.version?.split('.')[0])
  if (pm.name !== 'pnpm' || !(major >= 11)) return []
  const { stdout } = await execa('pnpm', ['ignored-builds'], { cwd: targetDir, stdin: 'ignore' })
  const names = ignoredBuilds(stdout)
  if (names.length > 0) {
    await execa('pnpm', ['approve-builds', ...names.map((name) => `!${name}`)], {
      cwd: targetDir,
      stdin: 'ignore',
    })
  }
  return names
}

/**
 * Makes a scaffolded directory a project of its own for the package manager,
 * before the first install. Only Yarn needs this:
 *
 * - `packageManager` names the Yarn version, so that Corepack does not run its
 *   default version, which can be Yarn 1.
 * - An empty yarn.lock makes the directory a project root, so that Yarn does not
 *   attach it to a project in a parent directory.
 * - `nodeLinker: node-modules`, because several frameworks do not run under
 *   Yarn's default Plug'n'Play install.
 *
 * A file that is already there stays as it is, so a re-run changes nothing.
 */
export async function prepareProject(targetDir: string, pm: PackageManager): Promise<void> {
  if (pm.name !== 'yarn') return
  const file = path.join(targetDir, 'package.json')
  const manifest = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  if (manifest.packageManager === undefined && pm.version !== undefined) {
    manifest.packageManager = `yarn@${pm.version}`
    await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`)
  }
  const keep = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  }
  await writeFile(path.join(targetDir, 'yarn.lock'), '', { flag: 'wx' }).catch(keep)
  await writeFile(path.join(targetDir, '.yarnrc.yml'), 'nodeLinker: node-modules\n', {
    flag: 'wx',
  }).catch(keep)
}
