#!/usr/bin/env node
/**
 * Writes every template's seed script from one source, scripts/seed/seed.ts.
 *
 *   npm run generate           # write the seed scripts
 *   npm run generate -- --check  # exit 1 if any of them is out of date
 *
 * Each template gets its own env file name and public prefix from its manifest.
 * A template whose seedCommand runs a .js or .mjs file gets the source with its
 * types removed by Node's own type stripping, then formatted by Biome.
 *
 * The generated files are committed, so a template works straight from the
 * repo; a test fails when one of them is out of date.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const templatesDir = path.join(root, 'templates')
const biome = path.join(root, 'node_modules', '.bin', 'biome')

const HEADER =
  '// In the create-typesense-app repo, this file is generated from scripts/seed/seed.ts\n' +
  '// by `npm run generate`. Edit that file instead.\n'

function fill(source, placeholder, value) {
  const quoted = `'${placeholder}'`
  if (source.split(quoted).length !== 2) {
    throw new Error(`scripts/seed/seed.ts must contain ${quoted} exactly once.`)
  }
  return source.replace(quoted, `'${value}'`)
}

/** The seed script for one template, as it should be on disk. */
export function seedFor(manifest) {
  const source = readFileSync(path.join(root, 'scripts', 'seed', 'seed.ts'), 'utf8')
  const script = manifest.seedCommand.split(' ').at(-1)
  let code = fill(source, '__ENV_FILE__', manifest.env.file)
  for (const helper of ['jsonLines', 'fits', 'trimBookAuthors']) {
    const implementation = readFileSync(path.join(root, 'src/util', `${helper}.ts`), 'utf8')
    code = code.replace(`import { ${helper} } from '../../src/util/${helper}.js'`, () =>
      implementation.replace('export ', ''),
    )
  }
  code = fill(code, '__PUBLIC_PREFIX__', manifest.env.publicPrefix)
  if (!script.endsWith('.ts')) code = stripTypeScriptTypes(code, { mode: 'strip' })
  const formatted = execFileSync(biome, ['format', `--stdin-file-path=${script}`], {
    cwd: root,
    input: HEADER + code,
    encoding: 'utf8',
  })
  return { file: path.join(templatesDir, manifest.id, manifest.files, script), contents: formatted }
}

/** Every template's seed script; with `write`, also writes the stale ones. */
export async function generateSeeds({ write }) {
  const ids = readdirSync(templatesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const results = []
  for (const id of ids) {
    const config = path.join(templatesDir, id, 'template.config.js')
    const { default: manifest } = await import(pathToFileURL(config).href)
    const { file, contents } = seedFor(manifest)
    const current = (() => {
      try {
        return readFileSync(file, 'utf8')
      } catch {
        return undefined
      }
    })()
    const upToDate = current === contents
    if (write && !upToDate) {
      // A new template has no scripts directory yet.
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, contents)
    }
    results.push({ file: path.relative(root, file), upToDate })
  }
  // Every search client uses float stats. Five DOM templates also share the slider.
  for (const id of ids) {
    const typed = !['astro', 'vanilla', 'qwik', 'solid'].includes(id)
    const folder = { nextjs: 'lib', nuxt: 'app', sveltekit: 'src/lib' }[id] ?? 'src'
    const helpers = ['floatStats', 'facetOrder', 'slider', 'theme']
    if (['astro', 'vanilla', 'qwik', 'sveltekit', 'angular'].includes(id)) helpers.push('range')
    for (const helper of helpers) {
      const source = readFileSync(path.join(root, 'scripts', `${helper}.ts`), 'utf8')
      const file = path.join(templatesDir, id, 'files', folder, helper + (typed ? '.ts' : '.js'))
      // Next.js resolves local TypeScript imports without a .js suffix.
      const code = typed
        ? source.replaceAll("from './floatStats.js'", "from './floatStats'")
        : stripTypeScriptTypes(source, { mode: 'strip' })
      const contents = execFileSync(biome, ['format', `--stdin-file-path=${file}`], {
        input: `// Generated from scripts/${helper}.ts by npm run generate.\n${code}`,
        encoding: 'utf8',
      })
      const upToDate = existsSync(file) && readFileSync(file, 'utf8') === contents
      if (write && !upToDate) writeFileSync(file, contents)
      results.push({ file: path.relative(root, file), upToDate })
    }
  }
  return results
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const results = await generateSeeds({ write: !check })
  const stale = results.filter((result) => !result.upToDate)
  if (check && stale.length > 0) {
    console.error(
      `Out of date, run npm run generate:\n${stale.map((r) => `  ${r.file}`).join('\n')}`,
    )
    process.exit(1)
  }
  for (const result of results) {
    console.log(
      `${result.upToDate ? '  unchanged' : check ? '  stale    ' : '  wrote    '} ${result.file}`,
    )
  }
}
