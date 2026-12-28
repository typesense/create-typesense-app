# create-typesense-app <a href="https://npmjs.com/package/create-typesense-app"><img src="https://img.shields.io/npm/v/create-typesense-app" alt="npm package"></a>

Build a search UI for your own JSON or JSONL file, a sample books dataset, or
collections on a running Typesense server.

```bash
npx create-typesense-app@latest
```

Choose a framework and server, then choose what to search. The CLI previews
the search settings before you import a file. It starts the app when setup
finishes.

![Importing products.json into a local Typesense server and starting a React app](https://raw.githubusercontent.com/typesense/create-typesense-app/master/docs/demo.gif)

Want to try it without a file? With Docker running, use
`npx create-typesense-app@latest my-search-app --yes`, then
`cd my-search-app && npm run dev`. Search for `hary potr` to try typo tolerance.

![The Next.js books demo finds 17 results for hary potr, with author filters, a two-handle publication year slider, a four-star filter and a sort menu](https://raw.githubusercontent.com/typesense/create-typesense-app/master/docs/output.png)

You need Node.js 22 or later. Docker is optional. Without Docker, you point the
CLI at a Typesense server that you already run, self-hosted or on Typesense
Cloud.

The CLI supports Next.js, Nuxt, Astro, React, Vue, SvelteKit, Angular, SolidJS,
Qwik, and plain JavaScript. To see every flag, run `npx create-typesense-app@latest --help`.

## Search a local file

Choose **Import a JSON or JSONL file** after selecting your server. Enter the
local file path, then accept the suggested collection name or enter your own.
Review the inferred search settings and confirm the import. This also works on
an empty server, including Typesense Cloud.

To specify the file directly, use `--data`.

```bash
npx create-typesense-app@latest my-store -t nextjs --data ./products.json
```

Use a JSON array of flat objects up to 50 MiB, or a streaming `.jsonl` file
with one object per line. Include at least one searchable string or string
array. Flatten nested objects first. For example, save this as `products.json`.

```json
[
  { "id": 1, "name": "Coffee", "price": 2.55, "brand": "Hill" },
  { "id": 2, "name": "Tea", "price": 6.50, "brand": "Hill" },
  { "id": 3, "name": "Chocolate", "price": 8.99, "brand": "Lake" }
]
```

The CLI samples up to 500 documents and imports in batches of 500. By default,
only the first row for each ID contributes to the sample. With `--upsert`,
replacement rows also contribute. The CLI previews the inferred search settings.
Add `--yes` to skip prompts. Missing or null values make a field optional.
For records with a string `title` and an `authors` array, imports, upserts and
reseeds trim whitespace around each author name. Existing documents only
change when you reimport them with matching IDs.

Numeric IDs become strings. Documents without an ID get a generated ID that stays
the same when you resume an interrupted import. Quote integers outside
JavaScript's safe integer range. Typesense indexes decimals as 32-bit floats.
If a column mixes decimals and integers that would lose precision, the CLI
rejects the sample. Split the column or quote every value in it.
After sampling, the CLI counts out-of-range integers as failed
records and continues importing valid ones. By default, the first accepted row
for each ID wins and later duplicates count as failures. With `--upsert`,
later rows replace earlier ones and the count includes each successful write.

Flat keys such as `product.name` work as literal field names. Rename fields
containing commas, colons, parentheses, line breaks or asterisks before importing.
Trim surrounding whitespace and avoid filter operators such as `&&` and `||`,
leading `$`, `&` or `|`, and reserved sort names such as `_eval`. Unsupported
field names in the sample stop setup. Later rows with unsupported names count
as failures and stay out of the local copy. For existing
collections, the CLI skips unsupported names when suggesting search controls.

The collection name defaults to the filename without the extension. Use
`--collection catalog` to choose another name. Local Docker projects keep a
normalized, gitignored copy of accepted rows in `data/documents.jsonl`.
Run `npm run seed` to upsert it again. The script waits for Typesense to be
ready, checks integer bounds and refuses to write through a collection alias.
Give each row you add manually a unique, nonempty string `id`. Seed skips
rows without one and reports them as failures. Removing a line from the file
leaves the indexed document in place.

If setup stops partway through, repeat the original command with the same
file contents. The CLI checks the input and collection before resuming and
counts already imported rows only when their contents still match. Choose
a fresh directory to switch between Docker and an existing server or to
switch from the books demo to `--data`.

### Import into an existing server

Set `TYPESENSE_API_KEY` in your shell or supply the key through
`--api-key-stdin`. In a terminal you can also enter the key at the
hidden prompt. The CLI uses it to check the schema, create the collection if
needed, import documents and issue a search-only key for the browser.

```bash
npx create-typesense-app@latest my-store -t nextjs --data ./products.jsonl \
  --server-url https://xyz.a1.typesense.net --collection catalog
```

If the collection exists, the CLI checks schema compatibility and asks whether
to upsert. Press Enter to decline. With `--yes`, you must explicitly pass
`--upsert` to write to an existing collection.

Upserting replaces entire documents with matching IDs. Fields omitted from
the file disappear from those documents. Other documents stay unchanged. Use stable IDs to
avoid duplicates on repeat imports. The CLI never drops an imported collection.
The generated project uses a search-only browser key. Anyone with access to
the UI can search the indexed data, so exclude private fields before importing.

## Refresh a generated project

After changing the schema on the server, run these commands in the app directory.

```bash
npx create-typesense-app sync --dry-run
npx create-typesense-app sync
```

The preview reports added, removed, changed and unchanged fields without
writing files. Sync updates `typesense.config.json` and the collection table in
`AGENTS.md`. It keeps valid title and image choices, display order, range labels
and excluded fields. If you add a numeric facet before filling it with data,
sync again after loading the values to enable its slider. Sync leaves UI code
and server data alone. `CLAUDE.md` references `AGENTS.md`. Keep personal notes outside the `typesense:sync` markers.

Start the local service with `npm run typesense:up` first. Docker generates a
fresh admin key in memory on startup for new projects. Sync uses that key
even when `TYPESENSE_API_KEY` is set. An explicit `--api-key-stdin` takes
precedence. For Docker projects generated by 0.2.0 or a separate server,
supply a key with collection read and document search access through
`TYPESENSE_API_KEY` or `--api-key-stdin`.
The CLI reads the address from the project's environment file.

## Run it from an AI agent

The prompts need an interactive terminal, so an agent runs the CLI with `--yes`
and flags.

To start a local demo, make sure that Docker runs, then run:

```bash
npx create-typesense-app@latest my-search-app --yes -t nextjs
```

Typesense starts in a container and indexes about 10,000 books.

To search the user's own server, the server's admin key must already be in the
`TYPESENSE_API_KEY` environment variable. Then run:

```bash
npx create-typesense-app@latest my-search-app --yes -t nextjs \
  --server-url https://xyz.a1.typesense.net --collections products
```

- Never put the key on the command line. To pipe it in, add `--api-key-stdin`.
- Never ask the user to paste the key into the chat. Ask them to set
  `TYPESENSE_API_KEY` in their own shell.
- `-t` takes a template id: `nextjs`, `angular`, `astro`, `nuxt`, `qwik`,
  `react`, `solid`, `sveltekit`, `vanilla`, or `vue`.
- Without `--collections`, the CLI uses every collection and alias on the server.
- The CLI uses the admin key for this run only, to create a search-only key for the
  browser. It writes only that search-only key to the project.

With `--yes`, the CLI does not start the dev server. When it finishes, run
`cd my-search-app && npm run dev`.

## Try Typesense with sample data

The local demo runs Typesense in Docker and indexes about 10,000 books, so you
can see typo tolerance on real titles.

1. Start the CLI:

   ```bash
   npm create typesense-app@latest
   ```

2. Enter a directory name and choose a framework.
3. At **Typesense server?**, choose **Spin one up locally with Docker**.
4. Choose **Use the sample books dataset**.
5. When the CLI finishes, it starts the dev server and opens the page in your
   browser. Type `hary potr`.
6. To stop the dev server, press Ctrl+C. To start it again later, run
   `cd my-search-app && npm run dev`.

The page opens with the most-rated books. The misspelled query finds Harry
Potter.

To skip the prompts, pass a directory and `--yes`. With `npm create`, put `--`
before the flags:

```bash
npm create typesense-app@latest my-search-app -- --yes
```

If port 8108 is in use, the CLI tells you before it downloads or writes
anything. It offers the next free port, or the Typesense server that already
runs there.

The project gets three scripts. The table shows them with npm:

| Script | What it does |
|---|---|
| `npm run seed` | Recreates the collection from `typesense.config.json`, imports `data/books.jsonl` again, and makes a new search key if the old one is gone. |
| `npm run typesense:up` | Starts the Typesense container. |
| `npm run typesense:down` | Stops the container. The indexed data stays. To delete it too, run `docker compose down --volumes`. |

## Use pnpm, Yarn or Bun

The CLI installs the dependencies with the package manager that started it:

```bash
pnpm create typesense-app
yarn create typesense-app
bun create typesense-app
```

To choose a different one, pass `--package-manager` with `npm`, `pnpm`, `yarn`
or `bun`. The next steps that the CLI prints use the same package manager, for
example `pnpm run dev`.

- **Yarn:** the CLI needs Yarn 4 or later, and refuses Yarn 1. It sets
  `packageManager` in package.json, and writes a `.yarnrc.yml` with
  `nodeLinker: node-modules`, because some frameworks do not work with Yarn's
  Plug'n'Play install.
- **pnpm 11 and later:** pnpm runs a dependency's build script only if the
  project approves it. The CLI denies each one, and pnpm saves this under
  `allowBuilds` in `pnpm-workspace.yaml`. The templates work without these
  scripts. To allow one, set it to `true` there, then run `pnpm rebuild`.
- The CLI runs each framework's own generator, such as create-vite, with `npx`.
  So you need npm too, which comes with Node.js.

## Search your own Typesense server

The CLI builds the same UI over the collections on a server that you already
run, self-hosted or Typesense Cloud. It does not need Docker.

When you choose **Search existing collections**, the CLI asks for the server's
admin key. It uses that key for this run to read the schemas and create one
search-only key for the browser, scoped to
the collections that you choose. The admin key is not saved anywhere. The CLI
changes nothing else on the server. A second run in the same directory replaces
its own search-only key, and leaves every other key alone.

1. Start the CLI:

   ```bash
   npx create-typesense-app@latest my-search-app
   ```

2. At **Typesense server?**, choose **I already have one running** or
   **Typesense Cloud**.
3. Enter the server URL, choose **Search existing collections**, then paste
   the admin key. The key prompt hides what you type. If Typesense refuses the key, the CLI says so and asks again. To stop,
   press Ctrl+C.
4. Select the collections and aliases to search. Each one shows its document
   count.
5. Review the search config for each collection, or change it. The config says
   which fields the page searches, facets, and shows.
6. The CLI starts the dev server and opens the page in your browser.

To skip the key prompt, set `TYPESENSE_API_KEY` to the admin key, or pass
`--api-key-stdin`.

Typesense reads a collection name in a key as a pattern, so a name with a
character such as `.` or `*` would let the browser key match other collections.
The CLI does not offer such a collection. To search it, create an alias with
only letters, digits, `-` and `_`, and choose the alias.

With one collection, the home page searches that collection, with its facets.
With several, one query goes to all of them. Each collection gets a section with
its top 5 hits and a **Show all in &lt;collection&gt;** link to its own page.

## Change what the page searches and shows

Edit `typesense.config.json` in the project root. Each collection has a `search`
entry:

```json
"search": {
  "queryBy": ["name", "director"],
  "facets": ["genres"],
  "title": "name",
  "image": null,
  "display": ["director", "genres", "year"],
  "sort": [
    { "label": "Relevance", "by": null },
    { "label": "Year (high to low)", "by": "year:desc" }
  ],
  "ranges": [{ "field": "year", "label": "Year", "type": "int32" }],
  "perPage": 20
}
```

| Field | Description |
|---|---|
| `queryBy` | Fields that a query searches. |
| `facets` | Fields that get a filter list on the left. |
| `title` | The field that titles each hit, with the matches highlighted. |
| `image` | The field that holds an image URL, or `null` for no image. |
| `display` | Fields shown under the title, as `Label: value`. |
| `sort` | The sort menu. `by` is a Typesense `sort_by` value, and `null` is relevance. With one entry, the page shows no menu. |
| `ranges` | One slider per numeric field. Drag either handle or edit the values above the track. Each must have `facet: true` in the schema. |
| `perPage` | Hits per page. The page shows page numbers under the hits. |

Restart the dev server to see the change. If a field name is wrong, the page
shows the error from Typesense instead of an empty list.

The CLI writes the file only if the project has none, so your edits survive a
second run. It fills in `search` from the schema and from 10 sample documents:

- `queryBy` gets every indexed `string` and `string[]` field, except the image.
- `facets` gets the `queryBy` fields that have `facet: true`. A number field
  uses a range filter instead of a list.
- `title` gets the first `queryBy` field whose name contains `title` or `name`.
- `image` gets the first `string` field whose name contains `image`,
  `thumbnail`, or `photo`.
- `display` skips the title, image, vectors and `ratings_count`. The sort menu
  uses `ratings_count` for **Popularity**.
- `sort` gets relevance, then every indexed number field, highest first. The
  schema's `default_sorting_field` comes first.
- `ranges` gets faceted numeric fields. The CLI skips identifiers, timestamps
  and constant values when inspecting the collection. The UI reads current
  bounds from facet statistics. Legacy arrays of field names still work.
  Integer year fields such as `publication_year` use one stop per distinct year
  when there are fewer than 512 years. Negative years appear as BCE. You can
  still type a year between stops, or choose **Reset** to clear just that range.
  Common names such as `rating`, `ratings`, `avg_rating`, `customerRating`,
  `average_rating` and `stars` get a four-stars-and-up toggle when observed
  values fit the 0–5 scale. Values outside that scale keep the slider.
  Set `"stars": true` on a range to enable the toggle manually or remove
  the setting to use a slider.
- `perPage` is 20.

Drag either end of a range to filter results, or focus a handle and use the
arrow keys. For an exact limit, click the number above the slider, type a
value and press Enter. Clear the number to remove that limit.

The page follows the system's light or dark mode.

For the local demo, the `schema` entry in the same file defines the collection.
To rebuild the collection after you change it, run `npm run seed`.

## The env file

The CLI writes the connection values to the env file that the framework reads,
for example `.env.local` for Next.js. A variable with the framework's public
prefix, for example `NEXT_PUBLIC_`, reaches the browser.

| Variable | Public prefix | Value |
|---|---|---|
| `TYPESENSE_HOST`, `TYPESENSE_PORT`, `TYPESENSE_PROTOCOL` | yes | Where the server is. |
| `TYPESENSE_COLLECTION` | yes | The first collection. |
| `TYPESENSE_SEARCH_ONLY_API_KEY` | yes | The key the browser searches with. The CLI creates it, scoped to `documents:search` on your collections. |
| `TYPESENSE_SEARCH_ONLY_API_KEY_ID` | never | The id of the key the CLI created for an inspected collection, so a re-run revokes exactly that key. |

If the starter's `.gitignore` does not cover the env file, the CLI adds it.

## Add a framework

A template is a manifest and a set of files, so a new framework needs no change
to the CLI. Follow [Add a template](templates/adding-a-template.md).
