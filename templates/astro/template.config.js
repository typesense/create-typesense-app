/**
 * Astro + instantsearch.js, with no island framework.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'astro',
  name: 'Astro + instantsearch.js',

  // create-astro downloads the starter from the Astro repository at `--ref`,
  // which pins the starter. Its ^7.4.14 dependency can install newer Astro 7 releases.
  scaffold:
    'npm create astro@5.3.3 {{dir}} -- --template minimal --ref astro@7.4.14 --no-install --no-git --skip-houston --yes',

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
  // Nothing extra: the seed script is plain JS, so Node runs it directly.
  devDeps: [],

  env: {
    file: '.env',
    /** Astro exposes only PUBLIC_ variables to client code, so the admin key stays out. */
    publicPrefix: 'PUBLIC_',
  },

  seedCommand: 'node scripts/seed.js',

  files: 'files/',
  // src/pages/index.astro now points at the overlay's favicon.png.
  remove: ['public/favicon.svg', 'public/favicon.ico'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:4321',
}
