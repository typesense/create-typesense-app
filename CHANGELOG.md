# Changelog

All notable changes to create-typesense-app. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/). Before 1.0, a breaking change bumps
the minor version.

## 0.3.0 - 2026-12-28

### Added
- Import a JSON array or streaming JSONL file from the interactive setup or
  with `--data`. Choose Docker, a self-hosted server or Typesense Cloud.
  Use `--collection` to name the destination. For a compatible existing
  collection, confirm an upsert or pass `--upsert` to replace matching IDs.
- Resume interrupted imports with the same file. Docker projects keep a local
  copy of accepted documents for `npm run seed`.
- Generated projects include `AGENTS.md` and a `CLAUDE.md` reference.
- Astro and Nuxt templates, for ten in total.
- All ten templates include sorting, pagination and two-handle numeric
  sliders with editable limits and a reset button. Year sliders skip gaps
  between years when the full list fits in the facet response. Five-point rating fields get a four-stars-and-up
  filter. Configure these controls with `sort`, `ranges` and `perPage` in
  `typesense.config.json`. Older configs still work.
- Light, Dark and System controls in every template. The browser remembers
  your choice and defaults to System.
- pnpm, Yarn 4 and Bun. The CLI installs the dependencies with the package
  manager that started it (`pnpm create typesense-app`), or with the one in
  `--package-manager`. The next steps use its commands. Yarn 1 is refused.
- `context7.json`, so that Context7 indexes this repository for coding agents.

### Changed
- The CLI checks for Node.js 22.x (22.23.4+), 24.x (24.15.0+), or 26+ before
  setup so every template can run on the selected version.
- Local Docker generates a temporary admin key on each startup. The CLI and
  seed scripts read it from the running service. Project files contain no admin key.
- CI pins its GitHub Actions to commit SHAs, audits the runtime dependencies,
  and Dependabot keeps both up to date.
- A version tag creates a GitHub release with that version's notes from this
  file.
- Every template's seed script is generated from one source,
  `scripts/seed/seed.ts`, by `npm run generate`. A test fails when a generated
  copy is out of date.

### Fixed
- Selecting a facet keeps it in place. The books demo, file imports, upserts
  and reseeds trim author names. The UI also groups names with surrounding
  whitespace in existing author filters.
- The CLI gives instructions for the connected host when a server has no collections.
- Every template lists two peer dependencies that Yarn does not install:
  `@babel/runtime`, which `typesense` and `typesense-instantsearch-adapter`
  import, and `algoliasearch`, which gives `instantsearch.js` its types for
  search parameters. Without them, a Yarn project did not build.
- The React and Next.js templates list `instantsearch.js`, whose types their
  search page imports. Before, the project found it only because npm hoists it.

## 0.2.0 - 2026-11-23

### Added
- Every template reads `typesense.config.json`: the schema, and what the page
  searches, filters and shows. The UI works with any collection, not only books.
- Search a Typesense server that you already run, or a Typesense Cloud
  cluster, read-only: `--server-url`, `--collections` and `--api-key-stdin`.
  Several collections and aliases, with one query across all of them.
- React, Vue, SvelteKit and Angular templates, for eight in total, all with the
  Typesense Cloud look.
- In a terminal, the CLI starts the dev server and opens the browser at the end.
- A port check before anything starts, and a container and volume per project.

### Changed
- The CLI refuses a key for an existing server that can manage API keys or
  write, because the browser gets that key. In a terminal, it asks again and
  says why.
- With `--yes` and no `--collections`, more than 20 collections stop the run
  with a `--collections` example, and the CLI sends at most 8 requests at once.
- `--api-key-stdin` in a terminal stops with an example of how to pipe the key.

### Removed
- `--dataset empty`. A local server always loads the books sample.

### Fixed
- The env file is added to `.gitignore` when the starter does not ignore it.
  The Vite and Angular starters did not, so the admin key could be committed.

### Breaking
- The existing-server path needs a search key instead of an admin key, and no
  longer writes the books collection to that server.
- A server URL with a path is refused.

## 0.1.2 - 2026-09-03

### Changed
- README: removed the affiliation text.

## 0.1.1 - 2026-08-05

### Fixed
- The `bin` path, which npm stripped on publish, so `npx create-typesense-app`
  failed to start.

## 0.1.0 - 2026-08-05

### Added
- First release: a Next.js search UI over the Typesense books sample, with a
  local Typesense in Docker, a scoped search-only key and typo-tolerant search.
