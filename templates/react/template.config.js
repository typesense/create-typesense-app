/**
 * React + react-instantsearch, bundled by Vite.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'react',
  name: 'React + react-instantsearch, bundled by Vite',

  // create-vite does not install dependencies, so there is no flag to skip:
  // the dependency step is the only install.
  scaffold: 'npm create vite@9.3.4 {{dir}} -- --template react-ts',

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
    'react-instantsearch@7.55.1',
    // The search page imports its types. react-instantsearch brings it, but pnpm
    // and Yarn do not hoist a dependency's dependency to the project.
    'instantsearch.js@4.123.1',
  ],
  // Runs scripts/seed.ts. Node's own TypeScript support is too new to rely on
  // across the Node versions this package supports.
  devDeps: ['tsx@4.23.15'],

  env: {
    file: '.env',
    /**
     * Vite refuses to expose any variable without this prefix to client code, so
     * the admin key cannot reach the browser even by mistake.
     */
    publicPrefix: 'VITE_',
  },

  seedCommand: 'tsx scripts/seed.ts',

  files: 'files/',
  // The React starter is a landing page. Our App replaces it, which would
  // otherwise leave its stylesheets and artwork behind as unreferenced files.
  // public/favicon.svg goes because index.html points at the overlay's favicon.png.
  remove: ['src/App.css', 'src/index.css', 'src/assets', 'public/icons.svg', 'public/favicon.svg'],

  devCommand: 'npm run dev',
  devUrl: 'http://localhost:5173',
}
