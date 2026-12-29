/**
 * Vue 3 + vue-instantsearch, bundled by Vite.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'vue',
  name: 'Vue + vue-instantsearch',

  // create-vite does not install dependencies, so there is no flag to skip:
  // the dependency step is the only install.
  scaffold: 'npm create vite@9.3.4 {{dir}} -- --template vue-ts',

  // vue-instantsearch brings instantsearch.js itself; it is listed because
  // src/App.vue imports its types, which should not rely on hoisting.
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
    'vue-instantsearch@4.33.1',
    'instantsearch.js@4.123.1',
  ],
  // Nothing extra: the seed script is plain JS, so Node runs it directly.
  devDeps: [],

  env: {
    file: '.env',
    /**
     * Vite refuses to expose any variable without this prefix to client code, so
     * the admin key cannot reach the browser even by mistake.
     */
    publicPrefix: 'VITE_',
  },

  seedCommand: 'node scripts/seed.js',

  files: 'files/',
  // The Vue starter is a landing page. Our App replaces it, which would otherwise
  // leave its demo component and artwork behind as unreferenced files.
  // public/favicon.svg goes because the overlay's public/favicon.png is the Typesense favicon.
  remove: ['src/components/HelloWorld.vue', 'src/assets', 'public/icons.svg', 'public/favicon.svg'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:5173',
}
