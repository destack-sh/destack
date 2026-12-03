# @platform/site

Read about Destack on its website, documentation and blog at destack.sh.

## Overview

`@platform/site` is destack.sh: the landing page, the documentation and the blog, prerendered from `content/` with islands that hydrate.

1. **Content**: write blog posts and documentation as Markdown in `content/`.
2. **Generation**: write the pricing tables and headwords the pages read.
3. **Builds**: prerender the pages from `src/` with the site's own build program in `build/`.

For example, this is how you generate and prerender the site into `.output`.

```sh
bun run build
```

## Reference

### Content

Each post and page is a Markdown file below `content/`, and the reader in `src/` shows it.

```sh
ls content
```

### Generation

`generate` writes the pricing tables and headwords, and `generate-check` refuses generated files that differ from what the generators write.
The generators live in `scripts/`, beside the site's own tests.

```sh
bun run generate
bun run generate-check
```

### Builds

`build` generates, then prerenders the site into `.output`, with islands that hydrate.

```sh
bun run build
bun run check
```

Each script runs from the package's directory.

| Script           | What it does                                                       |
| ---------------- | ------------------------------------------------------------------ |
| `build`          | generates, then prerenders the site into `.output`                 |
| `generate`       | writes the pricing tables and headwords the pages read             |
| `generate-check` | refuses generated files that differ from what the generators write |
| `check`          | checks `build/`, `scripts/` and `content.ts`, tests and builds     |
| `clean`          | removes the generated files and the build outputs                  |
