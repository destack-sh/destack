# @platform/site

Read about Destack on its website at destack.sh.

## Overview

`@platform/site` is destack.sh: the home page with its demo, the essay and the legal pages, prerendered with islands that hydrate.

1. **Demo**: `src/view/demo/` has the small apps, the scenes and the comments on them.
2. **Content**: `content/` has the essay, the legal pages and the setup text that destack.me serves to agents.
3. **Builds**: `build/` prerenders the pages from `src/`.

For example, this is how you prerender the site into `.output`.

```sh
bun run build
```

## Reference

### Demo

The scenes and forms are in `src/view/demo/scene.ts`, and the comments on each place are in `src/view/demo/comment.ts`.
The page's address ends with a scene and a form, such as `destack.sh/#building/phone`.

```sh
open https://destack.sh/#building/phone
```

### Content

Each post and page is a Markdown file below `content/`, and the reader in `src/view/reader/` shows it.

```sh
ls content
```

### Builds

`build` prerenders the site into `.output`.

```sh
bun run build
```
