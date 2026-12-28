/**
 * Next.js + react-instantsearch.
 * Every field is documented in ../README.md — the template contract.
 */
export default {
  id: 'nextjs',
  name: 'Next.js + react-instantsearch',
  scaffold:
    'npx --yes create-next-app@16.4.6 {{dir}} --ts --app --eslint --no-tailwind --no-src-dir --no-import-alias --yes --skip-install --use-{{pm}}',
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
    file: '.env.local',
    publicPrefix: 'NEXT_PUBLIC_',
  },
  seedCommand: 'tsx scripts/seed.ts',
  files: 'files/',
  // The starter's demo page styles and artwork. app/favicon.ico goes because the
  // overlay's app/icon.png is the Typesense favicon, and Next.js would serve both.
  remove: [
    'app/favicon.ico',
    'app/page.module.css',
    'public/file.svg',
    'public/globe.svg',
    'public/next.svg',
    'public/vercel.svg',
    'public/window.svg',
  ],
  devCommand: 'npm run dev',
  devUrl: 'http://localhost:3000',
}
