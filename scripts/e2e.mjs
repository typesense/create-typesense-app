#!/usr/bin/env node
/**
 * Proves one template works for a real user: scaffold it with the built CLI,
 * build it, start its dev server, then check in a headless browser that the page
 * opens with results and that a misspelling finds its document.
 *
 *   npm run build && npm run e2e -- nextjs              # local server, books
 *   npm run build && npm run e2e -- nextjs --data       # local JSON, live range filter
 *   npm run build && npm run e2e -- nextjs --existing   # existing server, movies
 *
 * --existing starts its own Typesense, loads test/fixtures/movies.json (no field
 * in common with books) and runs the CLI against it with the admin key, the way
 * a developer with their own server would.
 *
 * Skips (exit 0) when Docker is unavailable. Never prints a key: the CLI's own
 * output names the key variables but not their values.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { chromium } from 'playwright'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const [id, mode] = process.argv.slice(2)
const existing = mode === '--existing'
const importing = mode === '--data'
if (id === undefined) {
  console.error('Usage: npm run e2e -- <template id> [--existing | --data]')
  process.exit(2)
}

const docker = await execa('docker', ['info'], { reject: false })
if (docker.exitCode !== 0) {
  console.log(`Skipped ${id}: Docker is not available.`)
  process.exit(0)
}

const { default: manifest } = await import(path.join(root, 'templates', id, 'template.config.js'))

// Use a free port even when another project is already running on the default.
const { nextFreePort } = await import(path.join(root, 'dist', 'util', 'port.js'))
const devUrl = new URL(manifest.devUrl)
devUrl.port = String(await nextFreePort(Number(devUrl.port)))
const address = devUrl.origin

// What the page must show: the top document of the empty query, and the
// document a misspelling must find instead of it.
const expected = importing
  ? { firstLoad: 'Coffee', query: 'choclate', hit: 'Chocolate' }
  : existing
    ? { firstLoad: 'Oppenheimer', query: 'godfathr', hit: 'The Godfather' }
    : { firstLoad: 'The Hunger Games', query: 'hary potr', hit: 'Harry Potter' }

const workDir = mkdtempSync(path.join(tmpdir(), `e2e-${id}-`))
const appDir = path.join(workDir, 'app')
const run = (file, args, cwd, env = {}) =>
  execa(file, args, { cwd, stdio: 'inherit', env: { CI: '1', ...env } })

const container = `cta-e2e-existing-${process.pid}`
let dev
let existingAdminKey
try {
  const cli = [path.join(root, 'dist', 'index.js'), 'app', '--yes', '-t', id]
  if (existing) {
    console.log('\n▸ Starting a Typesense that already holds a movies collection')
    // A free port: a fixed one may belong to another Typesense on this machine.
    const url = `http://localhost:${await nextFreePort(8307)}`
    existingAdminKey = await startExistingServer(url)
    console.log(`\n▸ Scaffolding ${id} against ${url}`)
    await run('node', [...cli, '--server-url', url, '--collections', 'movies'], workDir, {
      TYPESENSE_API_KEY: existingAdminKey,
    })
  } else {
    console.log(`\n▸ Scaffolding ${id} in ${appDir}`)
    if (importing) {
      // Put the three fixture products on the first page and force a second page.
      const products = JSON.parse(
        readFileSync(path.join(root, 'test', 'fixtures', 'products.json'), 'utf8'),
      )
      const extra = Array.from({ length: 18 }, (_, i) => ({
        id: i + 4,
        name: `Item ${i}`,
        price: 5,
        brand: 'Lake',
      }))
      const rows = [...extra, ...products].map(({ name, ...rest }) => ({
        'product.name': name,
        ...rest,
        score: rest.id === 1 ? 0.1234567 : rest.id === 3 ? 0.9562391 : 0.5,
        year: 2000 + rest.id,
      }))
      const file = path.join(workDir, 'products.json')
      writeFileSync(file, JSON.stringify(rows))
      cli.push('--data', file)
    }
    await run('node', cli, workDir)
    if (importing) {
      const file = path.join(appDir, 'typesense.config.json')
      const config = JSON.parse(readFileSync(file, 'utf8'))
      const search = config.collections[0].search
      // Verify the documented legacy format against the actual schema.
      search.ranges = search.ranges.map((r) => r.field)
      writeFileSync(file, JSON.stringify(config, null, 2))
    }
  }

  console.log('\n▸ Building the generated project')
  await run('npm', ['run', 'build'], appDir)

  const secret = existing
    ? existingAdminKey
    : (
        await execa('docker', ['compose', 'exec', '-T', 'typesense', 'cat', '/run/typesense/key'], {
          cwd: appDir,
        })
      ).stdout.trim()
  const leaks = filesContaining(appDir, secret)
  if (leaks.length > 0) {
    throw new Error(`The admin key is in files the build produced: ${leaks.join(', ')}`)
  }
  console.log('  the admin key is in no file')

  console.log(`\n▸ Starting ${manifest.devCommand}`)
  const [command, ...args] = manifest.devCommand.split(' ')
  // Its own process group, so the dev server's children die with it.
  dev = spawn(command, [...args, '--', '--port', devUrl.port], {
    cwd: appDir,
    stdio: 'ignore',
    detached: true,
  })
  await waitForHttp(address)
  console.log(`  ${address} answers 200`)

  console.log('\n▸ Searching in a headless browser')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(address)
    const text = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 30_000 })

    await text((first) => document.body.innerText.includes(first), expected.firstLoad)
    console.log('  opens with results')
    // Check the visible palette, including an override across a reload.
    const picker = page.getByRole('radiogroup', { name: 'Theme' })
    const mode = (name) => picker.getByRole('radio', { name })
    const checkTheme = async (choice, dark) => {
      await text(
        ([name, color]) => {
          const selected = document.querySelector('nav input[type=radio]:checked')
          const header = document.querySelector('header')
          return (
            selected?.getAttribute('aria-label') === name &&
            header &&
            getComputedStyle(header).getPropertyValue('--ts-page').trim() === color
          )
        },
        [choice, dark ? '#16171d' : '#fefefe'],
      )
    }
    await checkTheme('System', false)
    await page.emulateMedia({ colorScheme: 'dark' })
    await checkTheme('System', true)
    await mode('Light').check()
    await checkTheme('Light', false)
    await page.reload()
    await checkTheme('Light', false)
    await page.emulateMedia({ colorScheme: 'light' })
    await mode('Light').press('ArrowRight')
    await checkTheme('Dark', true)
    await mode('System').check()
    await checkTheme('System', false)
    await text((first) => document.body.innerText.includes(first), expected.firstLoad)
    console.log('  system theme, remembered override and keyboard selection work')

    if (!existing && !importing) {
      const year = page.getByRole('slider', { name: /Minimum publication year/i })
      await text(
        () =>
          document.querySelector('aside input[type=range]')?.getAttribute('aria-valuetext') ===
          '1750 BCE',
      )
      await year.press('ArrowRight')
      await text(() => document.body.innerText.includes('9,978 of 9,979'))
      const from = page.getByRole('spinbutton', { name: /Minimum publication year value/i })
      await from.fill('1950')
      await from.press('Enter')
      await text(() => document.body.innerText.includes('9,134 of 9,979'))
      await page.getByRole('button', { name: /Reset publication year/i }).click()
      await text(() => document.body.innerText.includes('9,979 of 9,979'))
      const authors = page.locator('aside li')
      const christie = authors.filter({ hasText: 'Agatha Christie' })
      await christie.waitFor()
      const order = () => authors.evaluateAll((rows) => rows.map((row) => row.textContent))
      const before = await order()
      await christie.locator('input').check()
      await text(() => !document.body.innerText.includes('The Hunger Games'))
      if (JSON.stringify(before) !== JSON.stringify(await order()))
        throw new Error('Selecting an author reordered the facet list')
      const rating = page.getByRole('button', { name: '4 stars & Up' })
      const filtered = page.waitForRequest(
        (request) =>
          request.url().includes('multi_search') &&
          !!request.postData()?.includes('average_rating:>=4'),
      )
      await rating.click()
      await filtered
      await text(() => document.querySelector('aside [aria-pressed="true"]') !== null)
      await christie.locator('input:checked').waitFor()
      if (/ratings count/i.test(await page.locator('body').innerText()))
        throw new Error('Ratings count should only drive popularity sorting')
      await rating.click()
      await text(() => document.querySelector('aside [aria-pressed="false"]') !== null)
      await christie.locator('input').uncheck()
      await text((first) => document.body.innerText.includes(first), expected.firstLoad)
      await page
        .getByRole('combobox', { name: /Sort (results )?by/i })
        .selectOption({ label: 'Popularity' })
      await page
        .getByRole('combobox', { name: /Sort (results )?by/i })
        .selectOption({ label: 'Relevance' })
      console.log('  author order, rating toggle and popularity sort work')
    }
    if (importing) {
      const titles = page
        .locator('li h2, article h2')
        .filter({ hasText: /Coffee|Chocolate|Tea|Item / })
      if ((await titles.count()) !== 20) throw new Error('Expected 20 titles on the first page')
      if (id === 'solid' || id === 'angular') {
        const pages = page.locator('.ais-Pagination-link')
        if (!(await pages.first().isDisabled())) throw new Error('Previous page is enabled')
        await pages.filter({ hasText: /^2$/ }).click()
        await text(() => !document.body.innerText.includes('Coffee'))
        if (!(await pages.last().isDisabled())) throw new Error('Next page is enabled')
        await pages.filter({ hasText: /^1$/ }).click()
        await text(() => document.body.innerText.includes('Coffee'))
      }
      const sliders = page.locator('input[type=range]')
      const bounds = await sliders.evaluateAll((inputs) =>
        inputs.map((el) => [el.min, el.max, el.step]),
      )
      if (
        !bounds.some(([min, max]) => min === '0.1234567' && max === '0.9562391') ||
        !bounds.some(([min, max, step]) => min === '2001' && max === '2021' && step === '1')
      )
        throw new Error(`Incorrect range limits: ${JSON.stringify(bounds)}`)
      const minimum = sliders.first()
      const maximum = sliders.nth(1)
      const left = await minimum.boundingBox()
      const right = await maximum.boundingBox()
      if (!left || !right || left.y !== right.y || left.x >= right.x)
        throw new Error('Range handles must share one track')
      // Drag the low handle into the interval, then reset it with the keyboard.
      const y = left.y + left.height / 2
      await page.mouse.move(left.x + (right.x - left.x) / 2, y)
      await page.mouse.down()
      await page.mouse.move(left.x + left.width / 3, y, { steps: 8 })
      await page.mouse.up()
      await text(
        () =>
          !document.body.innerText.includes('Coffee') && document.body.innerText.includes('Tea'),
      )
      await minimum.press('Home')
      await text(() => document.body.innerText.includes('Coffee'))
      const exact = page.getByRole('spinbutton', { name: /Maximum price value/i })
      await exact.fill('3')
      await exact.press('Enter')
      await text(
        () =>
          document.body.innerText.includes('Coffee') && !document.body.innerText.includes('Tea'),
      )
      await exact.fill('')
      await exact.press('Enter')
      await text(() => document.body.innerText.includes('Tea'))
      await maximum.press('Home')
      await text(
        () =>
          document.body.innerText.includes('Coffee') && !document.body.innerText.includes('Tea'),
      )
      await maximum.press('End')
      await text(() => document.body.innerText.includes('Tea'))
      const slider = page.locator('input[type=range]').first()
      await slider.press('End')
      await text(
        () =>
          !document.body.innerText.includes('Coffee') &&
          document.body.innerText.includes('Chocolate'),
      )
      await slider.press('Home')
      await text(() => document.body.innerText.includes('Coffee'))
      console.log('  price slider filters and clears')
    }

    await page.locator('input[type=search]').first().fill(expected.query)
    // The first-load results are gone and the typo found its document.
    await text(
      ({ firstLoad, hit }) =>
        !document.body.innerText.includes(firstLoad) && document.body.innerText.includes(hit),
      expected,
    )
    // Text only: Next.js adds an empty role=alert element as its route announcer.
    const error = page.locator('[role=alert]').filter({ hasText: /\S/ })
    if ((await error.count()) > 0) {
      throw new Error(`The page shows a search error: ${await error.first().textContent()}`)
    }
    console.log(`  "${expected.query}" finds ${expected.hit}`)
  } finally {
    await browser.close()
  }
  console.log(`\n✔ ${id}${existing ? ' --existing' : ''} works`)
} catch (error) {
  console.error(
    `\n✖ ${id}${existing ? ' --existing' : ''} failed: ${error instanceof Error ? error.message : error}`,
  )
  process.exitCode = 1
} finally {
  if (dev?.pid !== undefined) {
    try {
      process.kill(-dev.pid)
    } catch {}
    await stopLeftoverServer(devUrl.port, workDir)
  }
  if (existing) await execa('docker', ['rm', '--force', container], { reject: false })
  else await execa('docker', ['compose', 'down', '--volumes'], { cwd: appDir, reject: false })
}

/**
 * Test setup, not the CLI: this server is ours to write to. Returns its admin
 * key, which the CLI uses to create the browser's search-only key.
 */
async function startExistingServer(url) {
  const { TYPESENSE_IMAGE } = await import(path.join(root, 'dist', 'constants.js'))
  const adminKey = randomBytes(24).toString('hex')
  await execa('docker', [
    'run',
    '--detach',
    '--rm',
    '--name',
    container,
    '--publish',
    `${new URL(url).port}:8108`,
    TYPESENSE_IMAGE,
    '--data-dir=/tmp',
    `--api-key=${adminKey}`,
    '--enable-cors',
  ])
  await waitForHttp(`${url}/health`)

  const admin = (method, endpoint, body) =>
    fetch(`${url}${endpoint}`, {
      method,
      headers: { 'X-TYPESENSE-API-KEY': adminKey, 'Content-Type': 'application/json' },
      body,
    }).then(async (response) => {
      if (!response.ok)
        throw new Error(`Fixture setup: ${method} ${endpoint} replied ${response.status}`)
      return response.text()
    })

  const fixture = JSON.parse(
    readFileSync(path.join(root, 'test', 'fixtures', 'movies.json'), 'utf8'),
  )
  await admin('POST', '/collections', JSON.stringify(fixture.schema))
  // The import replies with one JSON object per line: a 200 does not mean success.
  const imported = await admin(
    'POST',
    '/collections/movies/documents/import',
    fixture.documents.map((document) => JSON.stringify(document)).join('\n'),
  )
  if (imported.includes('"success":false')) throw new Error(`Fixture import failed: ${imported}`)
  return adminKey
}

/**
 * Every file under `dir` that contains `secret`, so a leak shows in the built
 * output whatever the framework calls its build directory. Skips installed
 * packages and Git metadata. Include environment files.
 */
function filesContaining(dir, secret, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      return ['node_modules', '.git'].includes(entry.name)
        ? []
        : filesContaining(full, secret, root)
    }
    if (!entry.isFile()) return []
    return readFileSync(full).includes(secret) ? [path.relative(root, full)] : []
  })
}

/**
 * Stops a dev server that left the process group, so killing the group missed it:
 * Astro's does. The port was free before the check started, so a listener whose
 * command runs from this check's work directory is ours. Nothing else is touched.
 */
async function stopLeftoverServer(port, dir) {
  const { stdout } = await execa('lsof', [`-tiTCP:${port}`, '-sTCP:LISTEN'], { reject: false })
  for (const pid of stdout.split('\n').filter(Boolean)) {
    const { stdout: command } = await execa('ps', ['-o', 'command=', '-p', pid], { reject: false })
    if (command.includes(dir)) {
      try {
        process.kill(Number(pid))
      } catch {}
    }
  }
}

async function waitForHttp(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const status = await fetch(url).then(
      (response) => response.status,
      () => 0,
    )
    if (status === 200) return
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new Error(`${url} did not answer 200 within ${timeoutMs / 1_000}s`)
}
