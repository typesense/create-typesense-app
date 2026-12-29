/**
 * SvelteKit + instantsearch.js.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'sveltekit',
  name: 'SvelteKit + instantsearch.js',

  // The official generator. These four flags are what it needs to skip every
  // prompt; --no-install leaves the dependency step as the only install.
  scaffold:
    'npx --yes sv@1.7.1 create {{dir}} --template minimal --types ts --no-add-ons --no-install',

  // There is no official Svelte binding for InstantSearch, so the widgets run in
  // the browser and own their DOM, as in the qwik template.
  // Two peer dependencies that npm, pnpm and Bun install on their own, and Yarn
  // does not, so the template lists them. typesense and
  // typesense-instantsearch-adapter import @babel/runtime. instantsearch.js takes
  // its search parameter types from algoliasearch. The page never imports
  // algoliasearch, so it is not in the bundle.
  deps: [
    '@babel/runtime@7.29.15',
    'algoliasearch@5.65.0',
    'typesense@3.3.0',
    'typesense-instantsearch-adapter@3.0.4',
    'instantsearch.js@4.123.1',
  ],
  // Runs scripts/seed.ts. Node's own TypeScript support is too new to rely on
  // across the Node versions this package supports.
  devDeps: ['tsx@4.23.15'],

  env: {
    file: '.env',
    /**
     * SvelteKit 3 no longer keys on a prefix: src/env.ts declares which variables
     * the browser gets, and the admin key is not among them. PUBLIC_ is kept as
     * the naming convention SvelteKit's docs and older projects use.
     */
    publicPrefix: 'PUBLIC_',
  },

  seedCommand: 'tsx scripts/seed.ts',

  files: 'files/',
  // The starter's favicon, which the overlay's +layout.svelte replaced with
  // static/favicon.png.
  remove: ['src/lib/assets'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:5173',
}
