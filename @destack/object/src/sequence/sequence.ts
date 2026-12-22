import { JsonValue, nth, present } from "@destack/schema";

/** Shared empty list returned by range-filtered run lookups with no matches. */
const EMPTY_RUNS: readonly TextRun[] = [];
import type { TextAnchor } from "./anchor.ts";
import { NODE_CHARACTER, type TextElement, type TextRun, TextNode } from "./element.ts";
import { isPairHalf, type TextEdit, TextChange } from "./edit.ts";
import { ObjectError } from "../error/error.ts";
import { TextBlock, type TextLine } from "./block.ts";
import type { TextMark, TextSpan } from "./mark.ts";
import type { TextExpand, TextSchema } from "./schema.ts";

/** Where a piece of a run starts among all elements, tombstones included. */
interface PieceOrdinal {
    /** The offset of the piece's first element within its run. */
    readonly start: number;
    /** The piece's elements. */
    readonly length: number;
    /** The ordinal of the piece's first element in the sequence. */
    readonly ordinal: number;
}

/** A stretch of a run that is one whole piece in each of two versions. */
interface Segment {
    /** The run and offset of its first element, as a key. */
    readonly key: string;
    /** Its first element. */
    readonly first: TextElement;
    /** Its last element. */
    readonly last: TextElement;
    /** Its length; a tombstone or node counts as one. */
    readonly piece: TextRun;
}

/** A mark with its start and end positions. */
interface PlacedMark {
    /** The mark. */
    readonly mark: TextMark;
    /** The position its range starts after. */
    readonly start: number;
    /** The position its range ends before. */
    readonly end: number;
}

/** A text as ordered pieces of runs, with tombstones and marks. */
export class TextSequence {
    /** The runs in sequence order. */
    readonly runs: readonly TextRun[];
    /** The marks, in the order the store applied them, predicted ones last. */
    readonly marks: readonly TextMark[];
    /** The runs indexed by run name with their offset bounds, built lazily for chunk lookups. */
    #runsByName:
        | Map<string, { readonly runs: TextRun[]; sorted?: TextRun[]; min: number; max: number }>
        | undefined;

    /** The visible elements, a node counting as one. */
    get length(): number {
        let length = 0;
        for (const piece of this.runs) {
            length += TextSequence.isVisible(piece) ? TextSequence.length(piece) : 0;
        }

        return length;
    }

    /** Store runs in sequence order and the marks over them. */
    constructor(runs: readonly TextRun[] = [], marks: readonly TextMark[] = []) {
        this.runs = runs;
        this.marks = marks;
    }

    /** Read the pieces of one run, or only those overlapping an offset range sorted by start. */
    runsOf(name: string, min?: number, max?: number): readonly TextRun[] {
        // index the sequence's runs and offset bounds once on first lookup
        if (this.#runsByName === undefined) {
            const indexed = new Map<
                string,
                { readonly runs: TextRun[]; sorted?: TextRun[]; min: number; max: number }
            >();
            for (const piece of this.runs) {
                const start = piece.start;
                const end = start + TextSequence.length(piece);
                let entry = indexed.get(piece.run);
                if (entry === undefined) {
                    entry = { runs: [piece], min: start, max: end };
                    indexed.set(piece.run, entry);
                } else {
                    entry.runs.push(piece);
                    if (start < entry.min) {
                        entry.min = start;
                    }
                    if (end > entry.max) {
                        entry.max = end;
                    }
                }
            }
            this.#runsByName = indexed;
        }
        const entry = this.#runsByName.get(name);
        if (entry === undefined) {
            return EMPTY_RUNS;
        } else if (min === undefined || max === undefined) {
            return entry.runs;
        } else if (entry.min >= max || entry.max <= min) {
            return EMPTY_RUNS;
        }

        // sort the run's disjoint pieces by offset once and binary-search the overlapping stretch
        entry.sorted ??=
            entry.runs.length <= 1
                ? entry.runs
                : entry.runs.toSorted((left, right) => left.start - right.start);
        const sorted = entry.sorted;
        let low = 0;
        let high = sorted.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            const piece = nth(sorted, middle);
            if (piece.start + TextSequence.length(piece) <= min) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        const matched: TextRun[] = [];
        for (let index = low; index < sorted.length; index += 1) {
            const piece = nth(sorted, index);
            if (piece.start >= max) {
                break;
            }
            matched.push(piece);
        }

        return matched.length === 0 ? EMPTY_RUNS : matched;
    }

    /** Read the visible text, with U+FFFC for each node. */
    text(): string {
        return this.runs
            .flatMap((piece) =>
                "node" in piece
                    ? [NODE_CHARACTER]
                    : typeof piece.text === "string"
                      ? [piece.text]
                      : [],
            )
            .join("");
    }

    /** Apply one edit, returning the sequence it makes. */
    apply(edit: TextEdit): TextSequence {
        // insert a run after its anchor
        if ("insert" in edit) {
            return this.#insert(edit.insert, edit.run, edit.start, edit.after);
        }
        // delete or restore the target pieces
        else if ("delete" in edit) {
            return this.#set(edit.delete);
        } else if ("restore" in edit) {
            return this.#set(edit.restore);
        }
        // move the listed pieces after their anchor
        else if ("move" in edit) {
            return this.#move(edit.move, edit.after);
        }
        // replace a node
        else if ("set" in edit) {
            return this.#replace(edit.set, edit.node);
        }
        // add a mark, replacing one of the same identifier
        else if ("mark" in edit) {
            return new TextSequence(this.runs, [
                ...this.marks.filter((mark) => mark.id !== edit.mark.id),
                edit.mark,
            ]);
        }
        // remove the target marks
        else {
            const removed = new Set(edit.unmark.map((mark) => mark.id));

            return new TextSequence(
                this.runs,
                this.marks.filter((mark) => !removed.has(mark.id)),
            );
        }
    }

    /** Build the edits that turn this text into another version. */
    restore(version: TextSequence): TextEdit[] {
        // insert the version's new elements, then align the rest
        const insertions = this.#insertions(version);
        if (insertions.length > 0) {
            const inserted = insertions.reduce<TextSequence>(
                (text, edit) => text.apply(edit),
                this,
            );

            return [...insertions, ...inserted.restore(version)];
        }

        // cut both versions into the same segments
        const cuts = TextSequence.#cuts([this, version]);
        const now = TextSequence.#segments(this.runs, cuts);
        const kept = new Set(now.map(({ key }) => key));
        const before = new Map(
            TextSequence.#segments(version.runs, cuts)
                .filter((segment) => kept.has(segment.key))
                .map((segment) => [segment.key, segment]),
        );

        // show, hide and set each segment as in the version
        const restored: TextRun[] = [];
        const deleted: TextRun[] = [];
        const nodes: TextEdit[] = [];
        for (const segment of now) {
            // compare the segment's two versions
            const old = before.get(segment.key);
            const wasVisible = old !== undefined && TextSequence.isVisible(old.piece);
            const isVisible = TextSequence.isVisible(segment.piece);
            if (old !== undefined && wasVisible && !isVisible) {
                restored.push(old.piece);
            } else if (!wasVisible && isVisible) {
                const length = TextSequence.length(segment.piece);
                deleted.push({ run: segment.piece.run, start: segment.piece.start, text: length });
            } else if (
                old !== undefined &&
                "node" in old.piece &&
                "node" in segment.piece &&
                !JsonValue.equals(old.piece.node, segment.piece.node)
            ) {
                nodes.push({ set: segment.first, node: old.piece.node });
            }
        }

        // send the deletions and restorations, then the nodes and moves
        const visibility: TextEdit[] = [
            ...(deleted.length === 0 ? [] : [{ delete: deleted }]),
            ...(restored.length === 0 ? [] : [{ restore: restored }]),
        ];

        return [...TextSequence.compact(visibility), ...nodes, ...this.#reorder(now, before)];
    }

    /** Mark a version's changes to this text as suggestions. */
    suggest(version: TextSequence): TextSequence {
        // apply the version, but leave removed text visible
        const shown = this.restore(version)
            .filter((edit) => !("delete" in edit))
            .reduce<TextSequence>((text, edit) => text.apply(edit), this);

        // read which segments each version shows
        const cuts = TextSequence.#cuts([this, version, shown]);
        const visible = (text: TextSequence) =>
            new Set(
                TextSequence.#segments(text.runs, cuts)
                    .filter((segment) => TextSequence.isVisible(segment.piece))
                    .map(({ key }) => key),
            );
        const [before, after] = [visible(this), visible(version)];

        // mark each run of changed segments with one suggestion
        const stretches: { kind: "insert" | "delete"; first: TextElement; last: TextElement }[] =
            [];
        let previous: "insert" | "delete" | undefined;
        for (const segment of TextSequence.#segments(shown.runs, cuts)) {
            // read the segment's change, skipping hidden segments
            const kind =
                after.has(segment.key) && !before.has(segment.key)
                    ? "insert"
                    : before.has(segment.key) && !after.has(segment.key)
                      ? "delete"
                      : undefined;
            const stretch = stretches.at(-1);
            if (!TextSequence.isVisible(segment.piece)) {
                continue;
            } else if (kind !== undefined && kind === previous && stretch !== undefined) {
                stretch.last = segment.last;
            } else if (kind !== undefined) {
                stretches.push({ kind, first: segment.first, last: segment.last });
            }
            previous = kind;
        }
        const marks = stretches.map(({ kind, first, last }, index): TextMark => ({
            id: `suggestion.${String(index + 1)}`,
            type: "suggestion",
            value: { kind },
            start: { element: first, side: "before" },
            end: { element: last, side: "after" },
            order: index + 1,
        }));

        return new TextSequence(shown.runs, [...shown.marks, ...marks]);
    }

    /** List the visible elements a mark covers, in order. */
    under(mark: Pick<TextMark, "start" | "end">): TextElement[] {
        // read the mark's offsets, then their elements
        const at = (anchor: TextAnchor) =>
            "edge" in anchor
                ? anchor.edge === "start"
                    ? 0
                    : this.length
                : anchor.side === "before"
                  ? this.offset(anchor.element)
                  : this.after(anchor.element);
        const from = at(mark.start);

        return Array.from({ length: at(mark.end) - from }, (_, index) =>
            present(this.element(from + index), `the element at ${String(from + index)}`),
        );
    }

    /** Report whether an edit changes any of some elements. */
    static touches(edit: TextEdit, elements: readonly TextElement[]): boolean {
        return TextSequence.changed(edit).some((piece) =>
            elements.some((element) => TextSequence.contains(piece, element)),
        );
    }

    /** List the pieces an edit changes, none for a mark. */
    static changed(edit: TextEdit): readonly TextRun[] {
        // take an insertion's elements, a set node, or the listed pieces
        if ("insert" in edit) {
            return [{ run: edit.run, start: edit.start, text: TextChange.inserted(edit) }];
        } else if ("set" in edit) {
            return [{ run: edit.set.run, start: edit.set.offset, text: 1 }];
        } else if ("delete" in edit || "restore" in edit || "move" in edit) {
            return "delete" in edit ? edit.delete : "restore" in edit ? edit.restore : edit.move;
        }

        return [];
    }

    /** Build the insertions of a version's new elements. */
    #insertions(version: TextSequence): TextEdit[] {
        // insert each new visible segment after the one before it
        const cuts = TextSequence.#cuts([this, version]);
        const kept = new Set(TextSequence.#segments(this.runs, cuts).map(({ key }) => key));
        const edits: TextEdit[] = [];
        let previous: TextElement | undefined;
        for (const segment of TextSequence.#segments(version.runs, cuts)) {
            // append characters to the insertion they continue, else start a new one
            const { piece } = segment;
            const isNew = !kept.has(segment.key) && TextSequence.isVisible(piece);
            const last = edits.at(-1);
            if (
                isNew &&
                last !== undefined &&
                "insert" in last &&
                typeof last.insert === "string" &&
                "text" in piece &&
                typeof piece.text === "string" &&
                last.run === piece.run &&
                last.start + last.insert.length === piece.start &&
                previous?.run === piece.run &&
                previous.offset === piece.start - 1
            ) {
                edits.splice(-1, 1, { ...last, insert: last.insert + piece.text });
            } else if (isNew) {
                edits.push({
                    insert: "node" in piece ? piece.node : String(piece.text),
                    run: piece.run,
                    start: piece.start,
                    ...(previous === undefined ? {} : { after: previous }),
                });
            }

            // track the last element in this text
            if (isNew || kept.has(segment.key)) {
                previous = segment.last;
            }
        }

        return edits;
    }

    /** Move out-of-order segments after their version neighbors, with the fewest moves. */
    #reorder(now: readonly Segment[], version: ReadonlyMap<string, Segment>): TextEdit[] {
        // number each shared segment by its current position, in version order
        const places = new Map(
            now.filter(({ key }) => version.has(key)).map(({ key }, index) => [key, index]),
        );
        const target = [...version.values()];
        const order = target.map(({ key }) => present(places.get(key), `segment ${key}`));

        // leave the longest ordered run, and move each other segment after its neighbor
        const staying = TextSequence.#increasing(order);

        return target.flatMap((segment, index): TextEdit[] => {
            const previous = target[index - 1];

            return staying.has(index)
                ? []
                : [
                      {
                          move: [
                              {
                                  run: segment.piece.run,
                                  start: segment.piece.start,
                                  text: TextSequence.length(segment.piece),
                              },
                          ],
                          ...(previous === undefined ? {} : { after: previous.last }),
                      },
                  ];
        });
    }

    /** Find the indexes of a longest increasing subsequence by patience sorting. */
    static #increasing(values: readonly number[]): ReadonlySet<number> {
        // track each length's smallest tail and each index's predecessor
        const tails: number[] = [];
        const previous = new Int32Array(values.length).fill(-1);
        for (const [index, value] of values.entries()) {
            // find the first tail not below the value
            let low = 0;
            let high = tails.length;
            while (low < high) {
                const middle = (low + high) >>> 1;
                if (nth(values, nth(tails, middle)) < value) {
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            previous[index] = low > 0 ? nth(tails, low - 1) : -1;
            tails[low] = index;
        }

        // walk back from the longest tail
        const staying = new Set<number>();
        for (let index = tails.at(-1) ?? -1; index !== -1; index = previous[index] ?? -1) {
            staying.add(index);
        }

        return staying;
    }

    /** Collect the piece edges of some versions by run, in order. */
    static #cuts(versions: readonly TextSequence[]): ReadonlyMap<string, readonly number[]> {
        // collect start and end offsets per run without flattening the versions into one array
        const cuts = new Map<string, Set<number>>();
        for (const version of versions) {
            for (const piece of version.runs) {
                let listed = cuts.get(piece.run);
                if (listed === undefined) {
                    listed = new Set();
                    cuts.set(piece.run, listed);
                }
                listed.add(piece.start);
                listed.add(piece.start + TextSequence.length(piece));
            }
        }

        // sort each run's cut offsets in ascending order
        const sorted = new Map<string, readonly number[]>();
        for (const [run, listed] of cuts) {
            sorted.set(
                run,
                [...listed].toSorted((left, right) => left - right),
            );
        }

        return sorted;
    }

    /** Cut runs into segments at the cuts. */
    static #segments(
        runs: readonly TextRun[],
        cuts: ReadonlyMap<string, readonly number[]>,
    ): Segment[] {
        const segments: Segment[] = [];
        for (const piece of runs) {
            // reuse whole pieces when no interior cut splits them
            const listed = cuts.get(piece.run);
            const length = TextSequence.length(piece);
            const end = piece.start + length;
            if ("node" in piece || listed === undefined || listed.length <= 2) {
                segments.push({
                    key: `${piece.run}\0${piece.start}`,
                    piece,
                    first: { run: piece.run, offset: piece.start },
                    last: { run: piece.run, offset: end - 1 },
                });
                continue;
            }

            // find the first cut strictly inside the piece
            let low = 0;
            let high = listed.length;
            while (low < high) {
                const middle = (low + high) >>> 1;
                if (nth(listed, middle) <= piece.start) {
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }

            // cut the piece at each interior cut
            let from = piece.start;
            for (let index = low; from < end; index += 1) {
                const cut = listed[index];
                const to = cut === undefined || cut >= end ? end : cut;
                const part: TextRun =
                    from === piece.start && to === end
                        ? piece
                        : {
                              run: piece.run,
                              start: from,
                              text:
                                  typeof piece.text === "number"
                                      ? to - from
                                      : piece.text.slice(from - piece.start, to - piece.start),
                          };
                segments.push({
                    key: `${piece.run}\0${String(from)}`,
                    first: { run: piece.run, offset: from },
                    last: { run: piece.run, offset: to - 1 },
                    piece: part,
                });
                from = to;
            }
        }

        return segments;
    }

    /** Derive the edits undoing one edit applied to a sequence. */
    static inverse(edit: TextEdit, before: TextSequence): TextEdit[] {
        // delete what an insertion added
        if ("insert" in edit) {
            return [
                { delete: [{ run: edit.run, start: edit.start, text: TextChange.inserted(edit) }] },
            ];
        }
        // set a replaced node back
        else if ("set" in edit) {
            const piece = nth(before.runs, before.#find(edit.set));

            return "node" in piece ? [{ set: edit.set, node: piece.node }] : [];
        }
        // remove an added mark, or put back the one it replaced
        else if ("mark" in edit) {
            const replaced = before.marks.find((mark) => mark.id === edit.mark.id);

            return [replaced === undefined ? { unmark: [edit.mark] } : { mark: replaced }];
        }
        // add the removed marks back
        else if ("unmark" in edit) {
            const targets = new Set(edit.unmark.map((mark) => mark.id));

            return before.marks.filter((mark) => targets.has(mark.id)).map((mark) => ({ mark }));
        }
        // move each run of moved pieces back after its preceding element
        else if ("move" in edit) {
            return before.#stretches(edit.move).map(({ pieces, after }) => ({
                move: pieces.map((piece) => ({
                    run: piece.run,
                    start: piece.start,
                    text: TextSequence.length(piece),
                })),
                ...(after === undefined ? {} : { after }),
            }));
        }

        // restore the visible target pieces of a deletion, or delete the deleted ones of a restoration
        const parts = before.#covered("delete" in edit ? edit.delete : edit.restore);
        if ("delete" in edit) {
            const visible = parts.filter((part) => TextSequence.isVisible(part));

            return visible.length === 0 ? [] : [{ restore: visible }];
        }
        const deleted = parts
            .filter((part) => !TextSequence.isVisible(part))
            .map((part) => ({ run: part.run, start: part.start, text: TextSequence.length(part) }));

        return deleted.length === 0 ? [] : [{ delete: deleted }];
    }

    /** Join consecutive deletions or restorations, and the touching pieces of each run. */
    static compact(edits: readonly TextEdit[]): TextEdit[] {
        const compacted: TextEdit[] = [];
        for (const edit of edits) {
            // join a deletion into the deletion before it
            const last = compacted.at(-1);
            if (last !== undefined && "delete" in last && "delete" in edit) {
                compacted.splice(-1, 1, {
                    delete: TextSequence.#join([...last.delete, ...edit.delete]),
                });
            }
            // join a restoration into the restoration before it
            else if (last !== undefined && "restore" in last && "restore" in edit) {
                compacted.splice(-1, 1, {
                    restore: TextSequence.#join([...last.restore, ...edit.restore]),
                });
            }
            // append any other edit
            else {
                compacted.push(edit);
            }
        }

        return compacted;
    }

    /** Join the pieces of a run that touch, in run and offset order. */
    static #join(pieces: readonly TextRun[]): TextRun[] {
        // order the pieces within each run
        const ordered = pieces.toSorted((left, right) =>
            left.run === right.run ? left.start - right.start : left.run < right.run ? -1 : 1,
        );

        // join each piece onto the piece of its run it continues
        const joined: TextRun[] = [];
        for (const piece of ordered) {
            const last = joined.at(-1);
            const text = last === undefined ? undefined : TextSequence.#continued(last, piece);
            if (last !== undefined && text !== undefined) {
                joined.splice(-1, 1, { run: last.run, start: last.start, text });
            }
            // start a new piece
            else {
                joined.push(piece);
            }
        }

        return joined;
    }

    /** Join a piece's characters or length onto the piece it continues, absent when it does not. */
    static #continued(last: TextRun, piece: TextRun): string | number | undefined {
        // join only text pieces of one run that touch
        const isTouching =
            last.run === piece.run && last.start + TextSequence.length(last) === piece.start;
        if (!isTouching || !("text" in last) || !("text" in piece)) {
            return undefined;
        }

        // join characters
        if (typeof last.text === "string" && typeof piece.text === "string") {
            return last.text + piece.text;
        }
        // join tombstone lengths
        else if (typeof last.text === "number" && typeof piece.text === "number") {
            return last.text + piece.text;
        }
        // leave characters and lengths apart
        else {
            return undefined;
        }
    }

    /** Translate a text change at offsets into edits, inserting at a site's next element. */
    change(change: TextChange, next: TextElement): TextEdit[] {
        // delete the visible pieces between the offsets before inserting
        const pieces = this.slice(change.from, change.to);
        const deleted: TextEdit[] = pieces.length === 0 ? [] : [{ delete: pieces }];
        if (TextChange.inserted(change) === 0) {
            return deleted;
        }

        // insert after the element before the offset, at the start without one
        const after = change.from === 0 ? undefined : this.element(change.from - 1);
        const inserted: TextEdit = {
            insert: change.insert,
            run: next.run,
            start: next.offset,
            ...(after === undefined ? {} : { after }),
        };

        return [...deleted, inserted];
    }

    /** Build the edits that turn the visible text into spans, writing new elements into one run. */
    replace(spans: readonly TextSpan[], schema: TextSchema, run: string): TextEdit[] {
        // keep the elements both texts start and end with
        const current = elementsOf(this.spans(schema));
        const target = elementsOf(spans);
        const shortest = Math.min(current.length, target.length);
        let prefix = 0;
        while (prefix < shortest && isSameElement(current[prefix], target[prefix])) {
            prefix += 1;
        }
        let suffix = 0;
        while (
            suffix < shortest - prefix &&
            isSameElement(current[current.length - 1 - suffix], target[target.length - 1 - suffix])
        ) {
            suffix += 1;
        }

        // keep each surrogate pair whole inside the change
        if (prefix > 0 && isPairHalf(current[prefix - 1]?.value, "high")) {
            prefix -= 1;
        }
        if (suffix > 0 && isPairHalf(current[current.length - suffix]?.value, "low")) {
            suffix -= 1;
        }

        // delete the current middle, and insert the target's stretches in order into the run
        const [first = "", ...rest] = insertsOf(target.slice(prefix, target.length - suffix));
        const content = this.change(
            { from: prefix, to: current.length - suffix, insert: first },
            { run, offset: 0 },
        );
        let start = TextChange.inserted({ insert: first });
        for (const insert of rest) {
            content.push({ insert, run, start, after: { run, offset: start - 1 } });
            start += TextChange.inserted({ insert });
        }

        // mark each stretch whose marks differ from the target's, null clearing a type
        const next = content.reduce((text: TextSequence, edit) => text.apply(edit), this);
        const now = elementsOf(next.spans(schema));
        const types = new Set([...now, ...target].flatMap((element) => Object.keys(element.marks)));
        const marks: TextEdit[] = [];
        for (const type of types) {
            // refuse a mark type the schema does not allow
            const declared = schema.marks.get(type);
            if (declared === undefined) {
                throw ObjectError.of(
                    "TEXT_EDIT_INVALID",
                    `mark ${type} is invalid: disallowed in the field`,
                );
            }

            // close a stretch where the difference ends or its value changes, and open one at a difference
            let opened: { readonly from: number; readonly value: JsonValue } | undefined;
            for (let index = 0; index <= target.length; index++) {
                const wanted = target[index]?.marks[type] ?? null;
                const had = now[index]?.marks[type] ?? null;
                const isDifferent = index < target.length && !JsonValue.equals(wanted, had);
                if (
                    opened !== undefined &&
                    (!isDifferent || !JsonValue.equals(wanted, opened.value))
                ) {
                    const range = next.range(opened.from, index, declared.expand);
                    const id = `${run}.${marks.length + 1}`;
                    marks.push({ mark: { id, type, value: opened.value, ...range, order: null } });
                    opened = undefined;
                }
                if (isDifferent && opened === undefined) {
                    opened = { from: index, value: wanted };
                }
            }
        }

        return [...content, ...marks];
    }

    /** Replace the passage of the text and nodes of `find` by spans, else append them. */
    splice(
        find: readonly TextSpan[] | undefined,
        spans: readonly TextSpan[],
        schema: TextSchema,
        run: string,
    ): TextEdit[] {
        // read the text, and the passage without the paragraph it starts in
        const current = elementsOf(this.spans(schema));
        const sought = elementsOf(find ?? []);
        const [lead] = sought;
        const isParagraph = typeof lead?.value === "object" && lead.value.type === "paragraph";
        const passage = isParagraph ? sought.slice(1) : sought;

        // find the one passage, else append
        const from = find === undefined ? current.length : indexOf(current, passage, 0);
        const to = from + passage.length;

        // refuse a passage the text lacks
        if (find !== undefined && (passage.length === 0 || from === -1)) {
            throw ObjectError.of("TEXT_EDIT_INVALID", "passage is invalid: not found");
        }
        // refuse a passage the text has more than once
        else if (find !== undefined && indexOf(current, passage, from + 1) !== -1) {
            throw ObjectError.of("TEXT_EDIT_INVALID", "passage is invalid: found more than once");
        }

        // drop a leading block inside a passage
        const inserted = elementsOf(spans);
        const [first] = inserted;
        const start = current[from]?.value;
        const isInside =
            find !== undefined && !(typeof start === "object" && TextNode.isBlock(start));
        const isOpening = typeof first?.value === "object" && TextNode.isBlock(first.value);
        const written = isInside && isOpening ? inserted.slice(1) : inserted;

        // replace the whole text by the spliced one
        const target = [...current.slice(0, from), ...written, ...current.slice(to)];

        return this.replace(spansOf(target), schema, run);
    }

    /** Decide whether an insertion names elements its run already has here. */
    isRepeating(insert: Extract<TextEdit, { readonly insert: unknown }>): boolean {
        const end = insert.start + TextChange.inserted(insert);

        return this.runs.some(
            (piece) =>
                piece.run === insert.run &&
                piece.start < end &&
                insert.start < piece.start + TextSequence.length(piece),
        );
    }

    /** Decide whether an insertion starts its run or continues it where one of its pieces ends. */
    isContinuing(insert: Extract<TextEdit, { readonly insert: unknown }>): boolean {
        return (
            insert.start === 0 ||
            this.runs.some(
                (piece) =>
                    piece.run === insert.run &&
                    piece.start + TextSequence.length(piece) === insert.start,
            )
        );
    }

    /** Translate an edit into text changes at offsets, each applying after the ones before. */
    translate(edit: TextEdit): TextChange[] {
        // remove the moved characters, then insert them at the target
        if ("move" in edit) {
            const removed = this.translate({ delete: edit.move });
            const moved = this.apply(edit);
            const parts = moved.#covered(edit.move).filter((part) => TextSequence.isVisible(part));
            const insert = parts
                .map((part) => ("node" in part ? NODE_CHARACTER : String(part.text)))
                .join("");
            const [first] = parts;
            const from =
                first === undefined ? 0 : moved.offset({ run: first.run, offset: first.start });

            return insert === "" ? removed : [...removed, { from, to: from, insert }];
        }

        // insert at the offset after the anchor
        if ("insert" in edit) {
            const from = edit.after === undefined ? 0 : this.after(edit.after);
            const insert = typeof edit.insert === "string" ? edit.insert : NODE_CHARACTER;

            return [{ from, to: from, insert }];
        }
        // change no characters for a node or mark change
        else if (!("delete" in edit) && !("restore" in edit)) {
            return [];
        }

        // walk the text, deleting visible target pieces and inserting restored ones
        const targets = "delete" in edit ? edit.delete : edit.restore;
        const changes: TextChange[] = [];
        let cursor = 0;
        for (const part of this.#cutAt(targets).runs) {
            // remove a deleted visible part, insert a restored deleted one, and step over the rest
            const piece = TextSequence.#coverer(targets, part);
            const length = TextSequence.length(part);
            const isVisible = TextSequence.isVisible(part);
            if (piece !== undefined && "delete" in edit && isVisible) {
                changes.push({ from: cursor, to: cursor + length, insert: "" });
            } else if (piece !== undefined && "restore" in edit && !isVisible) {
                const restored = TextSequence.#restored(piece, part);
                const insert = "node" in restored ? NODE_CHARACTER : String(restored.text);
                changes.push({ from: cursor, to: cursor, insert });
                cursor += length;
            } else if (isVisible) {
                cursor += length;
            }
        }

        return changes;
    }

    /** Split the visible text into spans of equal marks, and nodes. */
    spans(schema: TextSchema): TextSpan[] {
        return this.#spans(schema, new Map(), [], isNever).spans;
    }

    /** Split the visible text into blocks, as the schema reads them. */
    blocks(schema: TextSchema): TextBlock[] {
        return TextBlock.nested(schema.repair(this.lines(schema).lines).lines);
    }

    /**
     * Split the visible text into flat lines, and list the marks still open at its end.
     *
     * Carried marks open before the text.
     * isLater reports whether an anchor is past the text.
     * A first line without a node has an empty key: it continues the line before the text.
     */
    lines(
        schema: TextSchema,
        carried: readonly TextMark[] = [],
        isLater: (anchor: TextAnchor) => boolean = isNever,
    ): { readonly lines: TextLine[]; readonly open: readonly TextMark[] } {
        // start a line at each block node
        const elements = new Map<TextSpan, TextElement>();
        const lines: (TextLine & { readonly spans: TextSpan[] })[] = [];
        const { spans, open } = this.#spans(schema, elements, carried, isLater);
        let offset = 0;
        for (const span of spans) {
            const node = "node" in span && TextNode.isBlock(span.node) ? span.node : undefined;
            const element = elements.get(span);
            const length = "text" in span ? span.text.length : 1;
            if (node !== undefined && element !== undefined) {
                const key = `${element.run}:${element.offset}`;
                const { type, value, depth } = node;
                lines.push({ key, type, value, depth, spans: [], offset: offset + 1 });
            }
            // append other spans to the current line, or to a leading paragraph
            else {
                let line = lines.at(-1);
                if (line === undefined) {
                    line = {
                        key: "",
                        type: "paragraph",
                        value: null,
                        depth: 0,
                        spans: [],
                        offset: 0,
                    };
                    lines.push(line);
                }
                line.spans.push(span);
            }
            offset += length;
        }

        return { lines, open };
    }

    /** Split the visible text into spans, collecting the element of each node. */
    #spans(
        schema: TextSchema,
        elements: Map<TextSpan, TextElement>,
        carried: readonly TextMark[],
        isLater: (anchor: TextAnchor) => boolean,
    ): { readonly spans: TextSpan[]; readonly open: readonly TextMark[] } {
        // place each mark's edges, element i at 2i + 1, and carried marks before the text
        const pieces = this.#pieces();
        const outside = (anchor: TextAnchor) =>
            isLater(anchor) ? Number.POSITIVE_INFINITY : undefined;
        const ownStarts = this.marks.map((mark) => TextSequence.#place(pieces, mark.start));
        const starts = [...carried.map(() => Number.NEGATIVE_INFINITY), ...ownStarts];
        const placed = [...carried, ...this.marks].flatMap((mark, index): PlacedMark[] => {
            const start = starts[index];
            const end = TextSequence.#place(pieces, mark.end) ?? outside(mark.end);

            return start === undefined || end === undefined || end <= start
                ? []
                : [{ mark, start, end }];
        });
        const opening = placed.toSorted((left, right) => left.start - right.start);
        const closing = placed.toSorted((left, right) => left.end - right.end);

        // sweep the pieces in segments between mark edges
        const active = new Set<PlacedMark>();
        const spans: TextSpan[] = [];
        let opened = 0;
        let closed = 0;
        let resolved: Readonly<Record<string, JsonValue>> | undefined;
        let ordinal = 0;
        for (const piece of this.runs) {
            const end = ordinal + TextSequence.length(piece);
            for (let cursor = ordinal; cursor < end && TextSequence.isVisible(piece);) {
                // open and close the marks around the element
                const position = 2 * cursor + 1;
                for (
                    ;
                    opened < opening.length && nth(opening, opened).start < position;
                    opened += 1
                ) {
                    active.add(nth(opening, opened));
                    resolved = undefined;
                }
                for (
                    ;
                    closed < closing.length && nth(closing, closed).end < position;
                    closed += 1
                ) {
                    active.delete(nth(closing, closed));
                    resolved = undefined;
                }

                // add the segment up to the next mark edge
                const next = Math.min(
                    opening[opened]?.start ?? Number.POSITIVE_INFINITY,
                    closing[closed]?.end ?? Number.POSITIVE_INFINITY,
                );
                const stop = Number.isFinite(next) ? Math.min(end, next / 2) : end;
                if ("node" in piece) {
                    const span = { node: piece.node };
                    spans.push(span);
                    elements.set(span, { run: piece.run, offset: piece.start });
                } else if (typeof piece.text === "string") {
                    resolved ??= TextSequence.#resolve([...active], schema);
                    const characters = piece.text.slice(cursor - ordinal, stop - ordinal);
                    TextSequence.#append(spans, characters, resolved);
                }
                cursor = stop;
            }
            ordinal = end;
        }

        // list the marks still open at the end, in the order they opened
        const open = opening
            .filter(({ end }) => end === Number.POSITIVE_INFINITY)
            .map(({ mark }) => mark);

        return { spans, open };
    }

    /** Choose a mark's edges over visible offsets, outside them where the mark grows. */
    range(from: number, to: number, expand: TextExpand): Pick<TextMark, "start" | "end"> {
        // refuse an empty or out-of-range selection
        const first = this.element(from);
        const last = to > from ? this.element(to - 1) : undefined;
        if (first === undefined || last === undefined) {
            throw new RangeError(`text has no visible range from '${from}' to '${to}'`);
        }

        // anchor the edges outside the range where the type grows
        const previous = from > 0 ? this.element(from - 1) : undefined;
        const following = this.element(to);
        const isGrowingBefore = expand === "before" || expand === "both";
        const isGrowingAfter = expand === "after" || expand === "both";
        const start: TextAnchor = !isGrowingBefore
            ? { element: first, side: "before" }
            : previous === undefined
              ? { edge: "start" }
              : { element: previous, side: "after" };
        const end: TextAnchor = !isGrowingAfter
            ? { element: last, side: "after" }
            : following === undefined
              ? { edge: "end" }
              : { element: following, side: "before" };

        return { start, end };
    }

    /** Find the element at an offset of the visible text, absent at the text's end. */
    element(offset: number): TextElement | undefined {
        // walk the visible runs to the offset
        let remaining = offset;
        for (const piece of this.runs) {
            const length = TextSequence.length(piece);
            if (!TextSequence.isVisible(piece)) {
                continue;
            } else if (remaining < length) {
                return { run: piece.run, offset: piece.start + remaining };
            }
            remaining -= length;
        }

        return undefined;
    }

    /** Find the text offset of an element. */
    offset(element: TextElement): number {
        // count the visible elements before the element
        let before = 0;
        for (const piece of this.runs) {
            const length = TextSequence.length(piece);
            const isVisible = TextSequence.isVisible(piece);
            if (TextSequence.contains(piece, element)) {
                return before + (isVisible ? element.offset - piece.start : 0);
            } else if (isVisible) {
                before += length;
            }
        }
        throw new RangeError(
            `sequence has no element '${element.run}' at offset ${element.offset}`,
        );
    }

    /** Find the text offset after an element; a deleted element's is where it was. */
    after(element: TextElement): number {
        const piece = nth(this.runs, this.#find(element));

        return this.offset(element) + (TextSequence.isVisible(piece) ? 1 : 0);
    }

    /** Insert a run's characters or one node right after an element, splitting the piece there. */
    #insert(
        insert: string | TextNode,
        run: string,
        start: number,
        after: TextElement | undefined,
    ): TextSequence {
        // insert at the start
        const inserted: TextRun =
            typeof insert === "string"
                ? { run, start, text: insert }
                : { run, start, node: insert };
        if (after === undefined) {
            return new TextSequence([inserted, ...this.runs], this.marks);
        }

        // split after the anchor and join a continued piece
        const index = this.#find(after);
        const piece = nth(this.runs, index);
        const cut = after.offset - piece.start + 1;
        const [head, tail] = TextSequence.split(piece, cut);
        const joined =
            !("node" in head) &&
            !("node" in inserted) &&
            typeof head.text === "string" &&
            typeof inserted.text === "string" &&
            head.run === run &&
            head.start + head.text.length === start
                ? [{ run, start: head.start, text: head.text + inserted.text }]
                : [head, inserted];

        return new TextSequence(
            [
                ...this.runs.slice(0, index),
                ...joined,
                ...(tail === undefined ? [] : [tail]),
                ...this.runs.slice(index + 1),
            ],
            this.marks,
        );
    }

    /** Replace a node, refusing a character. */
    #replace(element: TextElement, node: TextNode): TextSequence {
        // refuse a character
        const index = this.#find(element);
        const piece = nth(this.runs, index);
        if (!("node" in piece)) {
            if (typeof piece.text === "number") {
                return this;
            }
            throw new RangeError(`element '${element.run}' at ${element.offset} is no node`);
        }

        return new TextSequence(
            this.runs.map((each, at) => (at === index ? { ...piece, node } : each)),
            this.marks,
        );
    }

    /** Set the target pieces of runs to tombstones or back to characters and nodes. */
    #set(targets: readonly TextRun[]): TextSequence {
        // leave the sequence unchanged without target pieces
        if (targets.length === 0) {
            return this;
        }

        // delete or restore each target piece, finding covering pieces in O(1) by run name
        const targetByRun = TextSequence.#index(targets);
        const set = this.#cutAt(targets).runs.map((part): TextRun => {
            // match the part against indexed pieces of the same run
            const piece = TextSequence.#covererByRun(targetByRun, part);
            if (piece === undefined) {
                return part;
            } else if (!("node" in piece) && typeof piece.text === "number") {
                return { run: part.run, start: part.start, text: TextSequence.length(part) };
            } else if (TextSequence.isVisible(part)) {
                return part;
            }

            return TextSequence.#restored(piece, part);
        });

        return new TextSequence(TextSequence.#merge(set), this.marks);
    }

    /** Move the listed pieces after an element, refusing an element inside them. */
    #move(targets: readonly TextRun[], after: TextElement | undefined): TextSequence {
        // split the moved pieces from the rest, in order
        const targetByRun = TextSequence.#index(targets);
        const cut = this.#cutAt(targets);
        const moved = cut.runs.filter(
            (part) => TextSequence.#covererByRun(targetByRun, part) !== undefined,
        );
        const rest = cut.runs.filter(
            (part) => TextSequence.#covererByRun(targetByRun, part) === undefined,
        );
        if (after !== undefined && moved.some((part) => TextSequence.contains(part, after))) {
            throw new RangeError(
                `move is invalid: element '${after.run}' at ${after.offset} moves`,
            );
        }

        // insert them at the start, else after the anchor
        if (after === undefined) {
            return new TextSequence(TextSequence.#merge([...moved, ...rest]), this.marks);
        }
        const remaining = new TextSequence(rest, this.marks).#cut(after, "after");
        const index = remaining.#find(after);

        return new TextSequence(
            TextSequence.#merge([
                ...remaining.runs.slice(0, index + 1),
                ...moved,
                ...remaining.runs.slice(index + 1),
            ]),
            this.marks,
        );
    }

    /** Group the listed pieces into adjacent stretches, each with its preceding element. */
    #stretches(
        targets: readonly TextRun[],
    ): { readonly pieces: readonly TextRun[]; readonly after: TextElement | undefined }[] {
        // start a stretch at each listed piece after an unlisted one
        const targetByRun = TextSequence.#index(targets);
        const stretches: { pieces: TextRun[]; after: TextElement | undefined }[] = [];
        let previous: TextRun | undefined;
        let isInside = false;
        for (const part of this.#cutAt(targets).runs) {
            const isTarget = TextSequence.#covererByRun(targetByRun, part) !== undefined;
            if (isTarget && isInside) {
                stretches.at(-1)?.pieces.push(part);
            } else if (isTarget) {
                const after =
                    previous === undefined
                        ? undefined
                        : {
                              run: previous.run,
                              offset: previous.start + TextSequence.length(previous) - 1,
                          };
                stretches.push({ pieces: [part], after });
            }
            isInside = isTarget;
            previous = part;
        }

        return stretches;
    }

    /** Read the parts of the sequence the target pieces cover, in sequence order, as they stand. */
    #covered(targets: readonly TextRun[]): TextRun[] {
        const targetByRun = TextSequence.#index(targets);

        return this.#cutAt(targets).runs.filter(
            (part) => TextSequence.#covererByRun(targetByRun, part) !== undefined,
        );
    }

    /** Cut the sequence at the edges of the target pieces, refusing a piece whose end it lacks. */
    #cutAt(targets: readonly TextRun[]): TextSequence {
        // validate every piece's endpoints and collect interior cut offsets per run in one pass
        const cutsByRun = new Map<string, Set<number>>();
        for (const piece of targets) {
            const firstOffset = piece.start;
            const lastOffset = piece.start + TextSequence.length(piece) - 1;
            const runs = this.runsOf(piece.run, firstOffset, lastOffset + 1);
            let hasFirst = false;
            let hasLast = false;
            for (const run of runs) {
                const runEnd = run.start + TextSequence.length(run);
                if (firstOffset >= run.start && firstOffset < runEnd) {
                    hasFirst = true;
                    if (firstOffset > run.start && !("node" in run)) {
                        let cuts = cutsByRun.get(piece.run);
                        if (cuts === undefined) {
                            cuts = new Set();
                            cutsByRun.set(piece.run, cuts);
                        }
                        cuts.add(firstOffset);
                    }
                }
                if (lastOffset >= run.start && lastOffset < runEnd) {
                    hasLast = true;
                    const afterLast = lastOffset + 1;
                    if (afterLast < runEnd && !("node" in run)) {
                        let cuts = cutsByRun.get(piece.run);
                        if (cuts === undefined) {
                            cuts = new Set();
                            cutsByRun.set(piece.run, cuts);
                        }
                        cuts.add(afterLast);
                    }
                }
            }
            if (!hasFirst) {
                throw TextSequence.#missing({ run: piece.run, offset: firstOffset });
            }
            if (!hasLast) {
                throw TextSequence.#missing({ run: piece.run, offset: lastOffset });
            }
        }
        if (cutsByRun.size === 0) {
            return this;
        }

        // split affected runs once in a single linear pass
        const sortedCuts = new Map<string, number[]>();
        for (const [name, offsets] of cutsByRun) {
            sortedCuts.set(
                name,
                [...offsets].toSorted((left, right) => left - right),
            );
        }
        const next: TextRun[] = [];
        for (const part of this.runs) {
            const offsets = sortedCuts.get(part.run);
            if (offsets === undefined || "node" in part) {
                next.push(part);
                continue;
            }
            let current: TextRun = part;
            for (const offset of offsets) {
                if (offset <= current.start) {
                    continue;
                }
                const cut = offset - current.start;
                if (cut >= TextSequence.length(current)) {
                    break;
                }
                const [head, tail] = TextSequence.split(current, cut);
                next.push(head);
                if (tail === undefined) {
                    break;
                }
                current = tail;
            }
            next.push(current);
        }

        return new TextSequence(next, this.marks);
    }

    /** Read the pieces between two visible offsets as lengths. */
    slice(from: number, to: number): TextRun[] {
        // walk the visible parts overlapping the offsets
        const pieces: TextRun[] = [];
        let cursor = 0;
        for (const part of this.runs) {
            if (!TextSequence.isVisible(part)) {
                continue;
            }
            const length = TextSequence.length(part);
            const start = Math.max(from, cursor);
            const end = Math.min(to, cursor + length);
            if (start < end) {
                pieces.push({
                    run: part.run,
                    start: part.start + start - cursor,
                    text: end - start,
                });
            }
            cursor += length;
        }

        return TextSequence.#merge(pieces);
    }

    /** Index each run's pieces by where they start among all elements, tombstones included. */
    #pieces(): Map<string, PieceOrdinal[]> {
        // list each run's pieces with their ordinals
        const pieces = new Map<string, PieceOrdinal[]>();
        let ordinal = 0;
        for (const piece of this.runs) {
            const length = TextSequence.length(piece);
            const listed = pieces.get(piece.run) ?? [];
            listed.push({ start: piece.start, length, ordinal });
            pieces.set(piece.run, listed);
            ordinal += length;
        }

        // order each run's pieces by start for the binary search
        for (const listed of pieces.values()) {
            listed.sort((left, right) => left.start - right.start);
        }

        return pieces;
    }

    /** Place an anchor between elements, absent for an element the sequence lacks. */
    static #place(
        pieces: ReadonlyMap<string, readonly PieceOrdinal[]>,
        anchor: TextAnchor,
    ): number | undefined {
        // place the text's edges outside every element
        if ("edge" in anchor) {
            return anchor.edge === "start" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
        }

        // find the run's last piece starting at or before the element
        const { run, offset } = anchor.element;
        const listed = pieces.get(run) ?? [];
        let low = 0;
        let high = listed.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (nth(listed, middle).start <= offset) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        // place the element by its piece's ordinal when the piece holds it
        const candidate = listed[low - 1];
        const piece =
            candidate !== undefined && offset < candidate.start + candidate.length
                ? candidate
                : undefined;

        return piece === undefined
            ? undefined
            : 2 * (piece.ordinal + offset - piece.start) + (anchor.side === "before" ? 0 : 2);
    }

    /** Resolve the marks covering a segment into its mark values. */
    static #resolve(
        covering: readonly PlacedMark[],
        schema: TextSchema,
    ): Readonly<Record<string, JsonValue>> {
        // take each type's latest mark
        const latest = covering
            .map((each) => each.mark)
            .toSorted((left, right) => TextSequence.#compare(left, right));
        const values: Record<string, JsonValue> = {};
        const listed = new Map<string, JsonValue[]>();
        for (const mark of latest) {
            const type = schema.marks.get(mark.type);
            if (type === undefined) {
                continue;
            } else if (type.isMultiple) {
                const each = listed.get(mark.type) ?? [];
                each.push(mark.value);
                listed.set(mark.type, each);
            } else if (mark.value === null) {
                delete values[mark.type];
            } else {
                values[mark.type] = mark.value;
            }
        }

        // add the overlapping types' values
        for (const [type, list] of listed) {
            values[type] = list;
        }
        for (const name of Object.keys(values)) {
            for (const excluded of schema.marks.get(name)?.excludes ?? []) {
                delete values[excluded];
            }
        }

        return values;
    }

    /** Order marks as the store applied them, predicted ones last, by identifier among equals. */
    static #compare(left: TextMark, right: TextMark): number {
        // order by the store's order, a predicted mark last
        const leftOrder = left.order ?? Number.POSITIVE_INFINITY;
        const rightOrder = right.order ?? Number.POSITIVE_INFINITY;
        if (leftOrder !== rightOrder) {
            return leftOrder - rightOrder;
        }

        // order by run, then by count as a number
        const [leftRun, leftCount] = TextSequence.#markId(left.id);
        const [rightRun, rightCount] = TextSequence.#markId(right.id);

        return leftRun < rightRun ? -1 : leftRun > rightRun ? 1 : leftCount - rightCount;
    }

    /** Split a mark's identifier into its run and its count in the run. */
    static #markId(id: string): readonly [run: string, count: number] {
        const dot = id.lastIndexOf(".");

        return [id.slice(0, dot), Number(id.slice(dot + 1))];
    }

    /** Join two lists of spans into one. */
    static join(left: readonly TextSpan[], right: readonly TextSpan[]): TextSpan[] {
        // merge the text spans at the join when their marks match
        const last = left.at(-1);
        const [first, ...rest] = right;
        const isSame =
            last !== undefined &&
            first !== undefined &&
            "text" in last &&
            "text" in first &&
            TextSequence.#same(last.marks ?? {}, first.marks ?? {});

        return isSame
            ? [...left.slice(0, -1), { ...last, text: last.text + first.text }, ...rest]
            : [...left, ...right];
    }

    /** Append characters to the last span when its marks match, else start a span. */
    static #append(
        spans: TextSpan[],
        characters: string,
        marks: Readonly<Record<string, JsonValue>>,
    ): void {
        const last = spans.at(-1);
        const isMarked = Object.keys(marks).length > 0;
        if (last !== undefined && "text" in last && TextSequence.#same(last.marks ?? {}, marks)) {
            spans[spans.length - 1] = { ...last, text: last.text + characters };
        } else {
            spans.push(isMarked ? { text: characters, marks } : { text: characters });
        }
    }

    /** Decide whether two resolutions have the same mark values. */
    static #same(
        left: Readonly<Record<string, JsonValue>>,
        right: Readonly<Record<string, JsonValue>>,
    ): boolean {
        // compare by identity, then key by key
        if (left === right) {
            return true;
        }
        const keys = Object.keys(left);
        if (keys.length !== Object.keys(right).length) {
            return false;
        }

        return keys.every((key) => {
            const [one, other] = [left[key], right[key]];

            return (
                one === other ||
                (typeof one === "object" &&
                    typeof other === "object" &&
                    JsonValue.equals(one, other))
            );
        });
    }

    /** Group target pieces by run name for O(1) run lookup. */
    static #index(targets: readonly TextRun[]): Map<string, TextRun[]> {
        const byRun = new Map<string, TextRun[]>();
        for (const piece of targets) {
            const list = byRun.get(piece.run);
            if (list === undefined) {
                byRun.set(piece.run, [piece]);
            } else {
                list.push(piece);
            }
        }

        return byRun;
    }

    /** Find the indexed target piece covering a whole part of the sequence, absent for none. */
    static #covererByRun(
        targetByRun: ReadonlyMap<string, readonly TextRun[]>,
        part: TextRun,
    ): TextRun | undefined {
        const candidates = targetByRun.get(part.run);

        return candidates === undefined ? undefined : TextSequence.#coverer(candidates, part);
    }

    /** Find the target piece covering a whole part of the sequence, absent for none. */
    static #coverer(targets: readonly TextRun[], part: TextRun): TextRun | undefined {
        return targets.find(
            (piece) =>
                piece.run === part.run &&
                part.start >= piece.start &&
                part.start < piece.start + TextSequence.length(piece),
        );
    }

    /** Read what a restored piece gives back: characters or a node. */
    static #restored(piece: TextRun, part: TextRun): TextRun {
        if ("node" in piece) {
            return { run: part.run, start: part.start, node: piece.node };
        }
        const offset = part.start - piece.start;
        const text = String(piece.text).slice(offset, offset + TextSequence.length(part));

        return { run: part.run, start: part.start, text };
    }

    /** Split the piece with an element at one of its edges. */
    #cut(element: TextElement, edge: "before" | "after"): TextSequence {
        // cut the piece before the element, or after it
        const index = this.#find(element);
        const piece = nth(this.runs, index);
        const count = element.offset - piece.start + (edge === "after" ? 1 : 0);
        const [head, tail] = TextSequence.split(piece, count);

        return tail === undefined
            ? this
            : new TextSequence(
                  [...this.runs.slice(0, index), head, tail, ...this.runs.slice(index + 1)],
                  this.marks,
              );
    }

    /** Find the index of the piece with an element. */
    #find(element: TextElement): number {
        const index = this.runs.findIndex((piece) => TextSequence.contains(piece, element));
        if (index === -1) {
            throw TextSequence.#missing(element);
        }

        return index;
    }

    /** Build the error for an element missing from the sequence. */
    static #missing(element: TextElement): RangeError {
        return new RangeError(
            `sequence has no element '${element.run}' at offset ${element.offset}`,
        );
    }

    /** Split a piece at an offset within it. */
    static split(piece: TextRun, cut: number): readonly [TextRun, TextRun | undefined] {
        // take the piece whole when the cut is at either end
        const length = TextSequence.length(piece);
        if ("node" in piece || cut <= 0 || cut >= length) {
            return [piece, undefined];
        }

        // cut the characters, or the length of a tombstone
        const [head, tail] =
            typeof piece.text === "number"
                ? [cut, length - cut]
                : [piece.text.slice(0, cut), piece.text.slice(cut)];

        return [
            { run: piece.run, start: piece.start, text: head },
            { run: piece.run, start: piece.start + cut, text: tail },
        ];
    }

    /** Merge neighboring pieces of one run in the same state. */
    static #merge(runs: readonly TextRun[]): TextRun[] {
        const merged: TextRun[] = [];
        for (const piece of runs) {
            // extend the previous piece, else start a new one
            const previous = merged.at(-1);
            const text =
                previous === undefined ? undefined : TextSequence.#continued(previous, piece);
            if (previous !== undefined && text !== undefined) {
                merged[merged.length - 1] = { run: previous.run, start: previous.start, text };
            } else {
                merged.push(piece);
            }
        }

        return merged;
    }

    /** Decide whether a piece is visible. */
    static isVisible(piece: TextRun): boolean {
        return "node" in piece || typeof piece.text === "string";
    }

    /** Count a piece's elements, a node being one. */
    static length(piece: TextRun): number {
        return "node" in piece
            ? 1
            : typeof piece.text === "number"
              ? piece.text
              : piece.text.length;
    }

    /** Decide whether a piece contains an element. */
    static contains(piece: TextRun, element: TextElement): boolean {
        return (
            piece.run === element.run &&
            element.offset >= piece.start &&
            element.offset < piece.start + TextSequence.length(piece)
        );
    }

    /** Decide whether an edit acts at the text's start. */
    static isAtStart(edit: TextEdit): boolean {
        if ("insert" in edit || "move" in edit) {
            return edit.after === undefined;
        } else if ("mark" in edit || "unmark" in edit) {
            return ("mark" in edit ? [edit.mark] : edit.unmark).some(
                (mark) => "edge" in mark.start,
            );
        }

        return false;
    }

    /** List the elements an edit names: an anchor, a node, a mark's start, or piece ends. */
    static elements(edit: TextEdit): TextElement[] {
        // take an insertion's anchor, else each piece's first and last element
        if ("insert" in edit) {
            return edit.after === undefined ? [] : [edit.after];
        }
        // take each moved piece's first and last element, and the anchor
        else if ("move" in edit) {
            return [
                ...edit.move.flatMap((piece) => [
                    { run: piece.run, offset: piece.start },
                    { run: piece.run, offset: piece.start + TextSequence.length(piece) - 1 },
                ]),
                ...(edit.after === undefined ? [] : [edit.after]),
            ];
        }
        // take a set node or a mark's start element
        else if ("set" in edit) {
            return [edit.set];
        } else if ("mark" in edit || "unmark" in edit) {
            return ("mark" in edit ? [edit.mark] : edit.unmark).flatMap((mark) =>
                "element" in mark.start ? [mark.start.element] : [],
            );
        }

        return ("delete" in edit ? edit.delete : edit.restore).flatMap((piece) => [
            { run: piece.run, offset: piece.start },
            { run: piece.run, offset: piece.start + TextSequence.length(piece) - 1 },
        ]);
    }
}

/** Report no anchor past a whole text. */
function isNever(): boolean {
    return false;
}

/** A visible element of spans: one character or one node, with the marks over it. */
interface SpanElement {
    /** The character or the node. */
    readonly value: string | TextNode;
    /** The values of the marks over it, by type. */
    readonly marks: Readonly<Record<string, JsonValue>>;
}

/** Split spans into their visible elements, in order. */
function elementsOf(spans: readonly TextSpan[]): SpanElement[] {
    return spans.flatMap((span): SpanElement[] =>
        "text" in span
            ? span.text.split("").map((value) => ({ value, marks: span.marks ?? {} }))
            : [{ value: span.node, marks: {} }],
    );
}

/** Find where a text has a passage from an index on, whatever its marks, -1 for nowhere. */
function indexOf(
    text: readonly SpanElement[],
    passage: readonly SpanElement[],
    from: number,
): number {
    return text.findIndex(
        (_, start) =>
            start >= from &&
            start + passage.length <= text.length &&
            passage.every(({ value }, offset) =>
                isMatching(nth(text, start + offset).value, value),
            ),
    );
}

/** Compare a character with another, a block by its type, and any other node by its value. */
function isMatching(one: SpanElement["value"], other: SpanElement["value"]): boolean {
    if (typeof one === "string" || typeof other === "string") {
        return one === other;
    }

    return (
        one.type === other.type &&
        (TextNode.isBlock(one) || JsonValue.equals(one.value, other.value))
    );
}

/** Join elements into spans of equal marks. */
function spansOf(elements: readonly SpanElement[]): TextSpan[] {
    const spans: TextSpan[] = [];
    for (const { value, marks } of elements) {
        const last = spans.at(-1);

        // extend a stretch with the same marks
        if (
            typeof value === "string" &&
            last !== undefined &&
            "text" in last &&
            JsonValue.equals(last.marks ?? {}, marks)
        ) {
            spans[spans.length - 1] = { ...last, text: last.text + value };
        }
        // start a stretch
        else if (typeof value === "string") {
            spans.push(Object.keys(marks).length === 0 ? { text: value } : { text: value, marks });
        }
        // write a node
        else {
            spans.push({ node: value });
        }
    }

    return spans;
}

/** Tell whether two elements are the same character or node, whatever their marks. */
function isSameElement(left: SpanElement | undefined, right: SpanElement | undefined): boolean {
    return left !== undefined && right !== undefined && JsonValue.equals(left.value, right.value);
}

/** Join elements into what an insertion writes: each stretch of characters, and each node. */
function insertsOf(elements: readonly SpanElement[]): (string | TextNode)[] {
    const inserts: (string | TextNode)[] = [];
    for (const { value } of elements) {
        const last = inserts.at(-1);
        // extend a stretch of characters, else start a stretch or write a node
        if (typeof value === "string" && typeof last === "string") {
            inserts[inserts.length - 1] = last + value;
        } else {
            inserts.push(value);
        }
    }

    return inserts;
}
