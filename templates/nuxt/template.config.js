/**
 * Nuxt + vue-instantsearch. The search renders in the browser only.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'nuxt',
  name: 'Nuxt + vue-instantsearch',

  scaffold:
    'npm create nuxt@4.1.1 {{dir}} -- --template minimal --packageManager {{pm}} --no-install --gitInit=false --no-modules',

  // create-nuxt downloads the starter from GitHub, with no way to pin it, and the
  // starter asks for `nuxt@^4`. `nuxt` is listed so the install takes the version
  // this template is tested with. The overlay replaces the starter's app.vue and
  // nuxt.config.ts, so only its package.json and tsconfig.json come from GitHub.
  // Two peer dependencies that npm, pnpm and Bun install on their own, and Yarn
  // does not, so the template lists them. typesense and
  // typesense-instantsearch-adapter import @babel/runtime. instantsearch.js takes
  // its search parameter types from algoliasearch. The page never imports
  // algoliasearch, so it is not in the bundle.
  deps: [
    '@babel/runtime@7.29.15',
    'algoliasearch@5.65.0',
    'nuxt@4.7.1',
    'typesense@3.3.0',
    'typesense-instantsearch-adapter@3.0.4',
    'vue-instantsearch@4.33.1',
    'instantsearch.js@4.123.1',
  ],
  // Nothing extra: the seed script is plain JS, so Node runs it directly.
  devDeps: [],

  env: {
    file: '.env',
    /**
     * Nuxt fills `runtimeConfig.public` from NUXT_PUBLIC_ variables. Only keys
     * declared in nuxt.config.ts reach the browser, and the admin key is not one.
     */
    publicPrefix: 'NUXT_PUBLIC_',
  },

  seedCommand: 'node scripts/seed.js',

  files: 'files/',
  // nuxt.config.ts now points the page at the overlay's favicon.png.
  remove: ['public/favicon.ico'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:3000',
}
