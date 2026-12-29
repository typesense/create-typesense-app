# create-typesense-app website

A static, one-page site for [create-typesense-app](https://www.npmjs.com/package/create-typesense-app).
There is no build step and no dependency.

| File | What it holds |
|---|---|
| `index.html` | The page and all its copy. |
| `styles.css` | Light and dark themes, from `prefers-color-scheme`. |
| `main.js` | The framework data, the animated demo, the config diagram, and the copy buttons. |
| `assets/` | A copy of `docs/output.png` (the demo cuts the book covers from it), the Typesense logos and the favicon, both from typesense.org. |

## Preview

From the repository root:

```bash
npx serve website
```

You can also open `website/index.html` in a browser directly.

## Publish

`.github/workflows/pages.yml` publishes this folder to GitHub Pages at
https://typesense.github.io/create-typesense-app/ when a push to `master`
changes it. The Pages source in the repository settings must be "GitHub Actions".

## Keep it in step with the CLI

The page describes version 0.3.0. At a release, update:

- `TEMPLATES` in `main.js`, from each `templates/<id>/template.config.js`.
- `HITS` and `FACETS` in `main.js`, when the sample data changes.
- The version in the footer of `index.html`.
- `assets/output.png`, when the search page changes. Update the cover positions in `cover()` to match the screenshot.
- `assets/products.json`, a copy of `test/fixtures/products.json` used in the import demo.

