# @destack/code

Parse, compare, patch and merge source code in the browser, in Bun and in workers.

## Overview

`@destack/code` is source code as data, like Lezer with git's diffs, patches and merges, all in memory.
You index, compare, patch and merge sources, and `@destack/ui` draws them in the token colors of `@destack/theme`.

1. **Sources**: index the lines of a text as a `Source`, and change the text with `Edit`s.
2. **Languages**: find a file's `Language`, load the `Grammar`, and read the `Tokens` of the `Syntax`.
3. **Differences**: compare two sources by line and by word with `Difference`.
4. **Patches**: read, apply and invert git's patches with `Patch` and `FilePatch`.
5. **Merges**: merge two changes of one base, and resolve the conflicts, with `Merge`.

For example, this is how you parse a file, edit the file, then write and merge the change.

```ts
import { FilePatch, Language, Merge, Source } from "@destack/code";

// parse a file, and read the tokens of the first line
const before = Source.of("const port = 1;\n");
const grammar = await Language.of("typescript").load();
const syntax = grammar.parse(before);
const tokens = syntax.tokens(before.range(0)); // keyword "const", plain " ", variable "port", …

// change the port, and parse again only what the edit touches
const change = { from: 13, to: 14, insert: "3000" };
const after = before.edit(change);
const edited = syntax.edit(change);

// write the change as a patch, and merge the change with another one
const patch = FilePatch.between("port.ts", before, after).toString();
const merged = Merge.of(before, after, Source.of('const port = 1;\nconst host = "";\n')).toString();
```

## Reference

### Sources

A `Source` is a text with an index of where each line starts, and every class of the package takes one.
`Source.edit` updates the index **without reading the text again**.

```ts excerpt src/source/source.ts
export class Source {
    /** Read a text. */
    static of(text: string): Source;
    /** The text. */
    readonly text: string;
    /** The count of lines, none for what follows a closing line break. */
    get lines(): number;
    /** Read a line without its line break. */
    line(line: number): string;
    /** Find the offsets of a line, its line break left out. */
    range(line: number): Range;
    /** Read some lines with their line breaks. */
    slice({ start, end }: LineRange): string;
    /** Find the line an offset is on. */
    lineAt(offset: number): number;
    /** Replace one or more ranges, each by its offsets before the edit. */
    edit(edits: Edit | readonly Edit[]): Source;
}
```

Each `Edit` replaces `from` to `to` with `insert`, and `Source.edit` takes several at once, each by its offsets before the edit.

```ts
import { Source } from "@destack/code";

const source = Source.of("one\ntwo\n");
const second = source.line(1); // "two"
const inserted = source.edit({ from: 4, to: 4, insert: "one and a half\n" });
```

### Languages

To color code, you need the `Language` of the code and the `Grammar` of that language.
`Language.ofFile` or `Language.ofTag` finds the `Language`, and `Language.load` loads the `Grammar` (one chunk per grammar).

```ts
import { Language, Source } from "@destack/code";

declare const tag: string;

// read the tokens of the first line of a Markdown code block, undefined for an unknown tag
const grammar = await Language.ofTag(tag)?.load();
const source = Source.of("let x = 1;\n");
const tokens = grammar?.parse(source).tokens(source.range(0));
```

`Grammar.parse` returns a `Syntax`, and `Syntax.edit` parses again only the lines an edit changes.
`Syntax.tokens` returns the `Tokens` of a range as typed arrays of kinds and ends.

```ts excerpt src/grammar/grammar.ts
export interface Syntax {
    /** The source. */
    readonly source: Source;
    /** The offset it is parsed up to, the text's end once it is whole. */
    readonly parsed: number;
    /** Read the tokens of a range (plain tokens past `parsed`). */
    readonly tokens: (range?: Range) => Tokens;
    /** Parse on up to an offset, the text's end by default, afresh after edits. */
    readonly parse: (to?: number) => Syntax;
    /** Replace some text, parsing again only what that changes. */
    readonly edit: (edits: Edit | readonly Edit[]) => Syntax;
}
```

### Differences

A diff view and `FilePatch.between` both start from a `Difference` of two sources.
`Difference.of` compares the sources by line, and `Difference.words` compares the lines of one change by word.

```ts excerpt src/difference/difference.ts
export class Difference {
    /** Compare two sources. */
    static of(
        before: Source,
        after: Source,
        { whitespace = "exact" }: DifferenceOptions = {},
    ): Difference;
    /** The lines of the new source in place of lines of the old one, in order. */
    readonly changes: readonly Change[];
    /** The count of lines added. */
    get added(): number;
    /** The count of lines removed. */
    get removed(): number;
    /** Write the changes as replacements that make the new text of the old one. */
    edits(): Edit[];
    /** Group the changes into hunks, with `context` unchanged lines around each hunk. */
    hunks(context: number = CONTEXT_LINES): Hunk[];
    /** Compare the lines of a change by word, or return none when the lines are not alike. */
    words(change: Change): WordChange[];
}
```

`Difference.hunks` groups the changes the way `git diff` shows them.

```ts
import { Difference, Source } from "@destack/code";

// find the changed line, the changed words, and the hunk with one line of context
const difference = Difference.of(Source.of("a\nport = 1\nc\n"), Source.of("a\nport = 3000\nc\n"));
const [change] = difference.changes; // line 1 in place of line 1
const words = change === undefined ? [] : difference.words(change); // "1" became "3000"
const hunks = difference.hunks(1);
```

### Patches

A patch is a git patch, or the output of `FilePatch.between`.
`Patch.read` reads a git patch into one `FilePatch` per file, and each `FilePatch` applies, inverts or leaves out hunks.

```ts excerpt src/patch/file.ts
export class FilePatch {
    /** Write the changes between two sources of a file (`undefined` for no file). */
    static between(
        path: string,
        before: Source | undefined,
        after: Source | undefined,
        options: DifferenceOptions = {},
    ): FilePatch;
    /** What happens to the file. */
    readonly status: FileStatus;
    /** The changed lines. */
    readonly hunks: readonly Hunk[];
    /** Apply the hunks to a source, each hunk at the nearest place where its lines match. */
    apply(source: Source): PatchResult;
    /** Leave a hunk out. */
    without(hunk: Hunk): FilePatch;
    /** Invert the changes, so the patch takes them back. */
    invert(): FilePatch;
    /** Write the changes in git's format. */
    toString(): string;
}
```

`FilePatch.apply` applies every hunk that fits and returns the rest as `rejected`, like `git apply --reject`.

```ts
import { Patch, Source } from "@destack/code";

declare const written: string;
declare const text: string;

// apply a patch to a file, and leave the first hunk out
const [file] = Patch.read(written).files;
const [hunk] = file?.hunks ?? [];
const rest = hunk === undefined ? file : file?.without(hunk);
const { source, rejected } = rest?.apply(Source.of(text)) ?? {
    source: Source.of(text),
    rejected: [],
};
```

### Merges

You merge when two sides change the same file, such as a fork and an upgrade of a package.
`Merge.of` merges the two sources against their base with the diff3 algorithm, into `"same"`, `"ours"`, `"theirs"` and `"conflict"` chunks.

```ts excerpt src/merge/merge.ts
export class Merge {
    /** Merge two sources changed from a base with diff3. */
    static of(base: Source, ours: Source, theirs: Source): Merge;
    /** Read a source with the conflict marks git leaves in files. */
    static read(source: Source): Merge;
    /** The chunks, in order. */
    readonly chunks: readonly Chunk[];
    /** The chunks both sides changed differently. */
    get conflicts(): readonly Chunk[];
    /** Resolve a conflict to a side, or to a text. */
    resolve(conflict: Chunk, resolution: Resolution): Merge;
    /** Write the text, with conflicts between git's conflict marks. */
    toString(labels: MergeLabels = {}): string;
}
```

`Merge.resolve` resolves each conflict with `"base"`, `"ours"`, `"theirs"`, `"both"` or `{ text }`.

```ts
import { Merge, Source } from "@destack/code";

declare const released: string;
declare const forked: string;
declare const upgraded: string;

// merge a fork and an upgrade of one file, and take the fork where both changed the file
let merge = Merge.of(Source.of(released), Source.of(forked), Source.of(upgraded));
for (const conflict of merge.conflicts) {
    merge = merge.resolve(conflict, "ours");
}
const text = merge.toString();
```

## Comparison

### git

Patches and merges read and write git's formats, but run on a `Source` in memory, without a repository.

| git                    | `@destack/code`                      | Difference                                           |
| ---------------------- | ------------------------------------ | ---------------------------------------------------- |
| `git diff`             | `Difference.of`, `FilePatch.between` |                                                      |
| `git diff --word-diff` | `Difference.words`                   |                                                      |
| `git apply --reject`   | `FilePatch.apply`                    | returns the `rejected` hunks instead of `.rej` files |
| `git merge-file`       | `Merge.of`, `Merge.resolve`          | `Merge.toString` writes the conflict markers         |
