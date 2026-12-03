# @destack/code

Parse, compare, patch and merge source code in the browser, in Bun and in workers.

## Overview

`@destack/code` is what Destack knows about source code as data, parsed by Lezer and CodeMirror's stream parsers.
`@destack/theme` colors the kinds of tokens, and `@destack/ui` draws code and what changed in it.

1. **Sources**: hold a text and where its lines start as a `Source`, and change it with `Edit`s.
2. **Parsing**: find a file's `Language`, load its `Grammar`, and read the `Tokens` of its `Syntax`.
3. **Differences**: compare two sources by line and by word with `Difference`.
4. **Patches**: read, apply, invert and leave out hunks of git's patches with `Patch`.
5. **Merges**: put two changes of one text together, and resolve their conflicts, with `Merge`.

For example, this is how you parse a file, edit it, and compare, patch and merge the result.

```ts
import { FilePatch, Language, Merge, Source } from "@destack/code";

// parse a file, and read the tokens of its first line
const before = Source.of("const port = 1;\n");
const grammar = await Language.of("typescript").load();
const syntax = grammar.parse(before);
export const tokens = syntax.tokens(before.range(0)); // keyword "const", plain " ", variable "port", …

// change the port, parsing again only what the edit touches
const change = { from: 13, to: 14, insert: "3000" };
const after = before.edit(change);
export const edited = syntax.edit(change);

// write the change as a patch, and merge it with another change
export const patch = FilePatch.between("port.ts", before, after).toString();
export const merged = Merge.of(
    before,
    after,
    Source.of('const port = 1;\nconst host = "";\n'),
).toString();
```

## Reference

### Sources

A `Source` is a text with the start of each line, and `Source.edit` changes it without reading it again.

```ts
import { Source } from "@destack/code";

// read the second line, then insert a line before it
const source = Source.of("one\ntwo\n");
export const second = source.line(1); // "two"
export const inserted = source.edit({ from: 4, to: 4, insert: "one and a half\n" });
```

### Parsing

`Language.ofFile` and `Language.ofTag` find a language, and `Language.load` loads the `Grammar` that parses it.

```ts
import { Language, Source } from "@destack/code";

/** Read the tokens of a Markdown block's first line, absent for an unknown tag. */
export async function highlight(tag: string, text: string) {
    const grammar = await Language.ofTag(tag)?.load();
    const source = Source.of(text);

    return grammar?.parse(source).tokens(source.range(0));
}
```

`Syntax.edit` parses again only the lines an edit changes, and `Tokens` keeps a range's tokens in typed arrays.

```ts
import type { Syntax, Tokens } from "@destack/code";

/** Parse again after typing a letter at the start, and read the first line's tokens. */
export function retype(syntax: Syntax): Tokens {
    return syntax.edit({ from: 0, to: 0, insert: "x" }).tokens({ from: 0, to: 1 });
}
```

### Differences

`Difference.of` compares two sources by line, and `Difference.words` compares a changed line by word.

```ts
import { Difference, Source } from "@destack/code";

// find the changed lines, and the changed words of the first
const difference = Difference.of(Source.of("port = 1\n"), Source.of("port = 3000\n"));
const [change] = difference.changes; // lines 0 to 1 in place of lines 0 to 1
const words = change === undefined ? [] : difference.words(change); // "1" became "3000"
```

`Difference.hunks` groups the changes with the unchanged lines around them.

```ts
import { Difference, Source } from "@destack/code";

// group the changed line with one unchanged line on each side
const difference = Difference.of(Source.of("a\nb\nc\nd\n"), Source.of("a\nb\nC\nd\n"));
export const hunks = difference.hunks(1);
```

### Patches

`Patch.read` reads git's patches of several files, and each `FilePatch` applies, inverts or leaves out a hunk.

```ts
import { Patch, Source } from "@destack/code";

/** Apply a patch to a file, leaving its first hunk out. */
export function applyRest(written: string, text: string): string {
    const [file] = Patch.read(written).files;
    const [hunk] = file?.hunks ?? [];
    const rest = hunk === undefined ? file : file?.without(hunk);

    return rest?.apply(Source.of(text)).source.text ?? text;
}
```

### Merges

`Merge.of` puts two changes of one base together, and `Merge.resolve` picks a side for a conflict.

```ts
import { Merge, Source } from "@destack/code";

/** Put a fork and an upgrade of one file together, the fork winning where both changed it. */
export function upgrade(released: string, forked: string, upgraded: string): string {
    let merge = Merge.of(Source.of(released), Source.of(forked), Source.of(upgraded));
    for (const conflict of merge.conflicts) {
        merge = merge.resolve(conflict, "ours");
    }

    return merge.toString();
}
```
