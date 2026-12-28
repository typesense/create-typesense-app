import { realpath, readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ProjectConfig } from '../config.js'
import { PUBLIC_ENV_VARS } from '../constants.js'
import { forPackageManager, runScript } from '../packageManager.js'
import { templatesDir } from '../paths.js'
import { sortFields, SEARCH_CONFIG_FILE, type SearchConfigFile } from './searchConfig.js'

function cell(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;')
    .replace(/[\r\n]/g, ' ')
}

function collectionGuide(config: SearchConfigFile) {
  const lines = ['## Typesense collections']
  for (const { name, schema, search } of config.collections) {
    lines.push('', `### ${cell(name)}`, '', '| Field | Type | Usage |', '| --- | --- | --- |')
    const sorted = new Set(search.sort?.flatMap(({ by }) => (by ? [...sortFields(by)] : [])))
    for (const field of schema.fields) {
      const key = field.name
      const range = search.ranges?.find((r) => r.field === key)
      const usage = [
        search.queryBy.includes(key) && 'queryBy',
        search.facets.includes(key) && 'facet',
        range && (range.stars ? '4 stars and up' : 'range'),
        search.title === key && 'title',
        search.image === key && 'image',
        search.display.includes(key) && 'display',
        sorted.has(key) && 'sort',
      ].filter(Boolean)
      const type = cell(field.type) + (field.optional ? ' (optional)' : '')
      lines.push(`| ${cell(key)} | ${type} | ${usage.join(', ')} |`)
    }
  }
  return lines.join('\n')
}

async function optionalFile(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export async function agentFiles(dir: string, config: SearchConfigFile, guide = '') {
  const agents = path.join(dir, 'AGENTS.md')
  const claude = path.join(dir, 'CLAUDE.md')
  const previous = await optionalFile(agents)
  const section = [guide, collectionGuide(config)].filter(Boolean).join('\n\n')
  const files = new Map<string, string>()
  if (!previous.includes(section)) {
    files.set(agents, `${[previous, section].filter(Boolean).join('\n\n')}\n`)
  }
  // Some scaffolders symlink CLAUDE.md to AGENTS.md.
  const paths = await Promise.all([agents, claude].map((file) => realpath(file).catch(() => file)))
  if (paths[0] !== paths[1]) {
    const reference = await optionalFile(claude)
    if (!reference.includes('@AGENTS.md')) {
      files.set(claude, `${[reference, '@AGENTS.md'].filter(Boolean).join('\n')}\n`)
    }
  }
  return files
}

export async function generateGuide({
  targetDir,
  template,
  packageManager,
  server,
}: ProjectConfig) {
  const config = JSON.parse(
    await readFile(path.join(targetDir, SEARCH_CONFIG_FILE), 'utf8'),
  ) as SearchConfigFile
  const files = await readdir(path.join(templatesDir, template.id, template.files), {
    recursive: true,
  })
  const pm = packageManager.name
  const guide = [
    '## Search application',
    template.name +
      ' using ' +
      (server.kind === 'docker'
        ? 'local Docker'
        : server.flavour === 'cloud'
          ? 'Typesense Cloud'
          : 'an existing Typesense server') +
      '.',
    '',
    '### Commands',
    `- Develop with ${forPackageManager(template.devCommand, pm)}`,
    `- Build with ${runScript(pm, 'build')}`,
    '',
    `### Environment (${template.env.file})`,
    ...PUBLIC_ENV_VARS.map((v) => `- ${template.env.publicPrefix}${v}`),
    'Use only the scoped search key in client code. Never save or expose TYPESENSE_API_KEY.',
    '',
    '### Search files',
    '- typesense.config.json controls search, facets, sorting and ranges.',
    ...files
      .filter(
        (f) =>
          /\.(js|jsx|tsx|ts|svelte|vue|html|astro)$/.test(f) &&
          !f.startsWith('scripts/') &&
          !f.endsWith('.d.ts'),
      )
      .sort()
      .map(
        (f) =>
          `- ${f}${/typesense\.(ts|js)$/.test(f) ? ' — search client' : /Search|search|CollectionPage|app\.|App\.|main\./.test(f) ? ' — search UI' : ''}`,
      ),
    '',
    'Use the Typesense InstantSearch adapter. See [Typesense documentation](https://typesense.org/docs/) and [llms.txt](https://typesense.org/llms.txt) for filter_by, facet_by and sort_by.',
  ].join('\n')
  for (const [file, text] of await agentFiles(targetDir, config, guide)) await writeFile(file, text)
}
