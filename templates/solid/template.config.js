/**
 * SolidJS + instantsearch.js connectors, bundled by Vite.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'solid',
  name: 'SolidJS + instantsearch.js',

  // create-vite does not install dependencies, so there is no flag to skip:
  // the dependency step is the only install.
  scaffold: 'npm create vite@9.3.4 {{dir}} -- --template solid',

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
    /**
     * Vite refuses to expose any variable without this prefix to client code, so
     * the admin key cannot reach the browser even by mistake.
     */
    publicPrefix: 'VITE_',
  },

  seedCommand: 'node scripts/seed.js',

  files: 'files/',
  // The Solid starter is a landing page. Our App replaces it, which would
  // otherwise leave its artwork behind as unreferenced files. favicon.svg goes
  // because index.html points at the overlay's Typesense favicon.png.
  remove: ['src/assets', 'public/icons.svg', 'public/favicon.svg'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:5173',
}
