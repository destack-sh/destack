import { type Change, compare } from "@destack/code/difference";
import { canonicalize, JsonValue, nth, present } from "@destack/schema";
import { ObjectError } from "../error/error.ts";
import type { TextAnchor } from "./anchor.ts";
import { isPairHalf, TextChange, type TextEdit, type TextReplacement } from "./edit.ts";
import { NODE_CHARACTER, type TextElement, TextNode, type TextRun } from "./element.ts";
import type { TextLine } from "./block.ts";
import type { TextMark, TextSpan } from "./mark.ts";
import type { TextExpand, TextSchema } from "./schema.ts";
import { TextSequence } from "./sequence.ts";

/** The most characters per chunk: a keystroke syncs one ~1 KiB row, 1 MB is ~2,000 rows. */
export const CHUNK_CHARACTERS = 512;

/** A word, a stretch of space, or a single mark. */
const WORD = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

/** A character of a word. */
const LETTER = /[\p{L}\p{N}_]/u;

/** The last whitespace of a text, where a chunk may end between words. */
const LAST_SPACE = /\s(?=\S*$)/u;

/** The last character of a text in no word, where a chunk of a script without spaces may end. */
const LAST_GAP = /[^\p{L}\p{N}\p{M}](?=[\p{L}\p{N}\p{M}]*$)/u;

/** The characters left in each chunk after a split: three quarters, with room to type. */
const FILL_CHARACTERS = (CHUNK_CHARACTERS * 3) / 4;

/** Where a stretch of a run is: its offsets and its chunk. */
interface Placement {
    /** The offset of its first element. */
    readonly start: number;
    /** The offset after its last element. */
    readonly end: number;
    /** The index of its chunk. */
    readonly chunk: number;
}

/** A text as a list of small sequences, its chunks. */
export class TextRope {
    /** The chunks in text order. */
    readonly chunks: readonly TextSequence[];
    /** The visible elements of each chunk. */
    readonly lengths: readonly number[];
    /** The visible elements of the text. */
    readonly length: number;

    /** Store chunks in text order with their visible lengths. */
    constructor(
        chunks: readonly TextSequence[] = [],
        lengths: readonly number[] = chunks.map((chunk) => chunk.length),
    ) {
        this.chunks = chunks;
        this.lengths = lengths;
        this.length = lengths.reduce((sum, length) => sum + length, 0);
    }

    /** Join the chunks into one sequence, and the pieces cut between them. */
    read(): TextSequence {
        return new TextSequence(
            TextSequence.merge(this.chunks.flatMap((chunk) => chunk.runs)),
            this.chunks.flatMap((chunk) => chunk.marks),
        );
    }

    /** Translate a text change at offsets into edits, inserting at a site's next element. */
    change(change: TextChange, next: TextElement): TextEdit[] {
        // delete the visible pieces of each chunk the range covers
        const deleted = this.#covered(change.from, change.to).flatMap(({ index, from, to }) =>
            nth(this.chunks, index).slice(from, to),
        );
        const edits: TextEdit[] = deleted.length === 0 ? [] : [{ delete: deleted }];
        if (TextChange.inserted(change) === 0) {
            return edits;
        }

        // insert after the element before the offset, at the start without one
        const after = change.from === 0 ? undefined : this.element(change.from - 1);
        edits.push({
            insert: change.insert,
            run: next.run,
            start: next.offset,
            ...(after === undefined ? {} : { after }),
        });

        return edits;
    }

    /** Build the edits that turn the visible text into spans, keeping every passage both have. */
    replace(spans: readonly TextSpan[], schema: TextSchema, run: string): TextEdit[] {
        // write each stretch the texts differ in, the new elements in order into the run
        const current = elementsOf(this.read().spans(schema));
        const target = elementsOf(spans);
        const content: TextEdit[] = [];
        let start = 0;
        for (const { before, after } of changesOf(current, target)) {
            // delete the current stretch, and insert the first of the target's in its place
            const [first = "", ...rest] = insertsOf(target.slice(after.start, after.end));
            content.push(
                ...this.change(
                    { from: before.start, to: before.end, insert: first },
                    { run, offset: start },
                ),
            );
            start += TextChange.inserted({ insert: first });

            // insert the others one after another
            for (const insert of rest) {
                content.push({ insert, run, start, after: { run, offset: start - 1 } });
                start += TextChange.inserted({ insert });
            }
        }

        // mark each stretch whose marks differ from the target's, null clearing a type
        const next = content.reduce((text: TextRope, edit) => text.apply(edit), this);
        const now = elementsOf(next.read().spans(schema));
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

    /** Replace each passage as the text has it before, or append without one. */
    splice(replacements: readonly TextReplacement[], schema: TextSchema, run: string): TextEdit[] {
        // refuse to append beside other replacements, as no order says which comes first
        if (replacements.length > 1 && replacements.some(({ find }) => find === undefined)) {
            throw ObjectError.of(
                "TEXT_EDIT_INVALID",
                "passage is invalid: only a single one appends, without 'find'",
            );
        }

        // place each replacement, in text order
        const current = elementsOf(this.read().spans(schema));
        const text = textOf(current);
        const placed = replacements
            .map((replacement) => locate(current, text, replacement))
            .toSorted((left, right) => left.from - right.from);

        // write the text between the replacements, and the spans in their place
        const target: SpanElement[] = [];
        let end = 0;
        for (const { from, to, elements } of placed) {
            if (from < end) {
                throw ObjectError.of(
                    "TEXT_EDIT_INVALID",
                    "passage is invalid: overlaps another one",
                );
            }
            for (const element of [...current.slice(end, from), ...elements]) {
                target.push(element);
            }
            end = to;
        }

        return this.replace(spansOf([...target, ...current.slice(end)]), schema, run);
    }

    /** Apply one edit to the span of chunks it names, returning the chunks it makes. */
    apply(edit: TextEdit): TextRope {
        // apply a deletion or restoration directly to its target chunks, last first
        if ("delete" in edit || "restore" in edit) {
            const parts = this.#split(edit);
            if (parts.size === 0) {
                return this;
            }
            const chunks = [...this.chunks];
            const lengths = [...this.lengths];
            for (const [index, part] of [...parts].toSorted(([left], [right]) => right - left)) {
                const updated = nth(chunks, index).apply(part);
                let total = 0;
                for (const piece of updated.runs) {
                    total += TextRope.#characters(piece);
                }

                // update the chunk in place when it still fits within one chunk
                if (total <= CHUNK_CHARACTERS) {
                    chunks[index] = updated;
                    lengths[index] = updated.length;
                }
                // re-lay out chunks that grew past capacity
                else {
                    const laid = TextRope.layout(updated, []).flat();
                    chunks.splice(index, 1, ...laid);
                    lengths.splice(index, 1, ...laid.map((chunk) => chunk.length));
                }
            }

            return new TextRope(chunks, lengths);
        }

        // join the chunks it names, apply the edit and lay them out
        const { first, span, joined } = this.#span(edit);
        const laid = TextRope.layout(
            joined.apply(edit),
            span.slice(1).map((chunk) => TextRope.start(chunk)),
        ).flat();

        return new TextRope(
            this.chunks.toSpliced(first, span.length, ...laid),
            this.lengths.toSpliced(first, span.length, ...laid.map((chunk) => chunk.length)),
        );
    }

    /** Derive the edits undoing one edit from the chunks it names. */
    inverse(edit: TextEdit): TextEdit[] {
        // read a deletion or restoration in each of its chunks
        if ("delete" in edit || "restore" in edit) {
            const parts = [...this.#split(edit)].toSorted(([left], [right]) => left - right);

            return TextSequence.compact(
                parts.flatMap(([index, part]) =>
                    TextSequence.inverse(part, nth(this.chunks, index)),
                ),
            );
        }

        // read any other edit in the chunks it names, and the one before for a move's anchor
        return TextSequence.inverse(edit, this.#span(edit, 1).joined);
    }

    /** Join the span of chunks an edit names, with a count of chunks before it. */
    #span(
        edit: TextEdit,
        before = 0,
    ): {
        readonly first: number;
        readonly span: readonly TextSequence[];
        readonly joined: TextSequence;
    } {
        // find the chunks containing the named elements
        const indices = TextSequence.elements(edit).map((element) => this.#require(element));
        if (indices.length === 0 || TextSequence.isAtStart(edit)) {
            indices.push(0);
        }
        const first = Math.max(0, Math.min(...indices) - before);
        const span = this.chunks.slice(first, Math.max(...indices) + 1);

        return { first, span, joined: new TextRope(span).read() };
    }

    /** Anchor a mark over a visible range, joining only the chunks around it. */
    range(from: number, to: number, expand: TextExpand): Pick<TextMark, "start" | "end"> {
        // refuse an empty range or one past the end
        if (from >= to || to > this.length) {
            throw new RangeError(
                `range from '${from}' to '${to}' is invalid: the text has ${this.length} visible elements`,
            );
        }

        // join the chunks from the element before the range to the one after it
        const covered = this.#covered(Math.max(0, from - 1), to + 1);
        const first = nth(covered, 0).index;
        const last = nth(covered, covered.length - 1).index;
        const span = this.chunks.slice(first, last + 1);
        const before = this.lengths.slice(0, first).reduce((sum, length) => sum + length, 0);
        const joined = new TextSequence(span.flatMap((chunk) => chunk.runs));

        return joined.range(from - before, to - before, expand);
    }

    /** Build the edit that moves the visible elements between two offsets to another offset. */
    move(from: number, to: number, at: number): TextEdit {
        // refuse a target inside the range
        if (from >= to || (at > from && at < to)) {
            throw new RangeError(`move from '${from}' to '${to}' is invalid: it goes to '${at}'`);
        }

        // move the range after the element before the target
        const after =
            at === 0 ? undefined : present(this.element(at - 1), `the text's element at ${at - 1}`);

        // slice only the chunks overlapping the moved range
        const moved = this.#covered(from, to).flatMap(({ index, from: start, to: end }) =>
            nth(this.chunks, index).slice(start, end),
        );

        return { move: moved, ...(after === undefined ? {} : { after }) };
    }

    /** Anchor a visible offset to the element before it. */
    anchor(offset: number): TextAnchor {
        return offset === 0
            ? { edge: "start" }
            : {
                  element: present(this.element(offset - 1), `the text's element at ${offset - 1}`),
                  side: "after",
              };
    }

    /** Find the visible offset of an anchor. */
    offset(anchor: TextAnchor): number {
        // place the edges at the ends
        if ("edge" in anchor) {
            return anchor.edge === "start" ? 0 : this.length;
        }

        // count the chunks before the element's chunk, then the offset in it
        const index = this.#require(anchor.element);
        const before = this.lengths.slice(0, index).reduce((sum, length) => sum + length, 0);
        const chunk = nth(this.chunks, index);
        const within =
            anchor.side === "before" ? chunk.offset(anchor.element) : chunk.after(anchor.element);

        return before + within;
    }

    /** Anchor another version's edge here, after the nearest element before it both have. */
    follow(anchor: TextAnchor, version: TextRope): TextAnchor {
        // reuse an edge of the whole text, or one beside an element this text has
        if ("edge" in anchor || this.has(anchor.element)) {
            return anchor;
        }

        // walk back over the elements this text lacks
        for (let offset = version.offset(anchor); offset > 0; offset--) {
            const before = version.anchor(offset);
            if ("element" in before && this.has(before.element)) {
                return before;
            }
        }

        return { edge: "start" };
    }

    /** Find the element at a visible offset, absent past the end. */
    element(offset: number): TextElement | undefined {
        const located = this.#locate(offset);

        return located === undefined
            ? undefined
            : nth(this.chunks, located.index).element(located.offset);
    }

    /** Find the chunk containing a visible offset, and the offset within it. */
    #locate(offset: number): { readonly index: number; readonly offset: number } | undefined {
        // walk the lengths to the chunk the offset falls in
        let start = 0;
        for (const [index, length] of this.lengths.entries()) {
            if (offset < start + length) {
                return { index, offset: offset - start };
            }
            start += length;
        }

        return undefined;
    }

    /** List the chunks a visible range covers, each with its part of the range. */
    #covered(from: number, to: number) {
        // collect each chunk's share of the range
        const covered: { readonly index: number; readonly from: number; readonly to: number }[] =
            [];
        let start = 0;
        for (const [index, length] of this.lengths.entries()) {
            const end = start + length;
            if (from < end && start < to) {
                covered.push({
                    index,
                    from: Math.max(from, start) - start,
                    to: Math.min(to, end) - start,
                });
            }
            start = end;
        }

        return covered;
    }

    /** Split a chunk into flat lines, with the marks carried in from the chunks before it. */
    lines(
        index: number,
        schema: TextSchema,
        carried: readonly TextMark[],
    ): { readonly lines: TextLine[]; readonly open: readonly TextMark[] } {
        // an anchor is past the chunk when its element is in a later chunk or it is the end
        const isLater = (anchor: TextAnchor) =>
            "edge" in anchor ? anchor.edge === "end" : (this.#find(anchor.element) ?? -1) > index;

        return nth(this.chunks, index).lines(schema, carried, isLater);
    }

    /** Report whether the text has an element, visible or deleted. */
    has(element: TextElement): boolean {
        return this.#find(element) !== undefined;
    }

    /** Report whether an insertion repeats elements the text has. */
    isRepeating(insert: Extract<TextEdit, { readonly insert: unknown }>): boolean {
        const end = insert.start + TextChange.inserted(insert);

        return this.chunks.some((chunk) => chunk.runsOf(insert.run, insert.start, end).length > 0);
    }

    /** Report whether an insertion starts its run or continues it after an element the text has. */
    isContinuing(insert: Extract<TextEdit, { readonly insert: unknown }>): boolean {
        return insert.start === 0 || this.has({ run: insert.run, offset: insert.start - 1 });
    }

    /** Find the chunk containing an element, none when no chunk contains it. */
    #find(element: TextElement): number | undefined {
        for (const [index, chunk] of this.chunks.entries()) {
            for (const piece of chunk.runsOf(element.run, element.offset, element.offset + 1)) {
                if (TextSequence.contains(piece, element)) {
                    return index;
                }
            }
        }

        return undefined;
    }

    /** Split a deletion or restoration into one edit per chunk. */
    #split(
        edit: Extract<TextEdit, { readonly delete: unknown } | { readonly restore: unknown }>,
    ): ReadonlyMap<number, TextEdit> {
        // group each run's target pieces into sorted, merged offset intervals
        const pieces = "delete" in edit ? edit.delete : edit.restore;
        const ranges = new Map<string, { start: number; end: number }[]>();
        for (const piece of pieces) {
            const start = piece.start;
            const end = start + TextSequence.length(piece);
            if (start >= end) {
                continue;
            }
            const listed = ranges.get(piece.run);
            if (listed === undefined) {
                ranges.set(piece.run, [{ start, end }]);
            } else {
                listed.push({ start, end });
            }
        }

        // coalesce overlapping or adjacent intervals so wide gaps are skipped
        for (const [run, listed] of ranges) {
            if (listed.length <= 1) {
                continue;
            }
            listed.sort((left, right) => left.start - right.start);
            const merged: { start: number; end: number }[] = [];
            for (const interval of listed) {
                const previous = merged.at(-1);
                if (previous !== undefined && interval.start <= previous.end) {
                    if (interval.end > previous.end) {
                        previous.end = interval.end;
                    }
                } else {
                    merged.push({ start: interval.start, end: interval.end });
                }
            }
            ranges.set(run, merged);
        }
        const placed = this.#placements(ranges);
        const parts = new Map<number, TextRun[]>();
        for (const piece of pieces) {
            const placements = placed.get(piece.run) ?? [];
            const end = piece.start + TextSequence.length(piece);
            let from = piece.start;
            for (let index = TextRope.#before(placements, from); from < end; index += 1) {
                // take the piece's stretch in this chunk
                const placement = placements[index];
                if (placement === undefined || from < placement.start || from >= placement.end) {
                    throw TextRope.#missing({ run: piece.run, offset: from });
                }
                const to = Math.min(end, placement.end);
                const [, tail] = TextSequence.split(piece, from - piece.start);
                const [part] = TextSequence.split(tail ?? piece, to - from);
                const listed = parts.get(placement.chunk) ?? [];
                listed.push(part);
                parts.set(placement.chunk, listed);
                from = to;
            }
        }

        return new Map(
            [...parts].map(([chunk, listed]): [number, TextEdit] => [
                chunk,
                "delete" in edit ? { delete: listed } : { restore: listed },
            ]),
        );
    }

    /** List each requested run's placements intersecting its disjoint sorted offset intervals. */
    #placements(
        ranges: ReadonlyMap<string, readonly { readonly start: number; readonly end: number }[]>,
    ): ReadonlyMap<string, readonly Placement[]> {
        // collect clipped placements per interval, stopping once the full interval is covered
        const placements = new Map<string, Placement[]>();
        for (const [run, intervals] of ranges) {
            const listed: Placement[] = [];
            for (const interval of intervals) {
                let remaining = interval.end - interval.start;
                for (let chunk = 0; chunk < this.chunks.length && remaining > 0; chunk += 1) {
                    const sequence = nth(this.chunks, chunk);
                    for (const piece of sequence.runsOf(run, interval.start, interval.end)) {
                        const start = Math.max(piece.start, interval.start);
                        const end = Math.min(
                            piece.start + TextSequence.length(piece),
                            interval.end,
                        );
                        if (start < end) {
                            listed.push({ start, end, chunk });
                            remaining -= end - start;
                        }
                    }
                }
            }
            if (listed.length > 1) {
                listed.sort((left, right) => left.start - right.start);
            }
            placements.set(run, listed);
        }

        return placements;
    }

    /** Find the last placement that starts at or before an offset, -1 for none. */
    static #before(placements: readonly Placement[], offset: number): number {
        // binary search
        let low = 0;
        let high = placements.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (nth(placements, middle).start <= offset) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        return low - 1;
    }

    /** Find the chunk containing an element, refusing one no chunk contains. */
    #require(element: TextElement): number {
        // take the containing chunk
        const index = this.#find(element);
        if (index !== undefined) {
            return index;
        }

        throw TextRope.#missing(element);
    }

    /** Build the error for an element in no chunk. */
    static #missing(element: TextElement): RangeError {
        return new RangeError(
            `element '${element.run}' at offset ${element.offset} is invalid: missing chunk`,
        );
    }

    /** Lay a text out in chunks, starting a section at each start element. */
    static layout(
        sequence: TextSequence,
        starts: readonly TextElement[],
    ): [TextSequence, ...TextSequence[]][] {
        // cut at the starts in their current order, since a move may reorder them,
        //  and skip a start at the very beginning
        const placed = starts
            .map((element) => ({ element, at: TextRope.#position(sequence.runs, element) }))
            .filter(({ at }) => at > 0)
            .toSorted((left, right) => left.at - right.at)
            .map(({ element }) => element);

        return TextRope.#cut(sequence.runs, placed).map((runs, section) => {
            // fill the section and place each mark in its start's chunk
            const [first, ...rest] = TextRope.#fill(runs);

            return [
                TextRope.#chunk(sequence, first, section === 0),
                ...rest.map((group) => TextRope.#chunk(sequence, group, false)),
            ];
        });
    }

    /** Build one chunk of a laid out text with the marks starting in it. */
    static #chunk(sequence: TextSequence, runs: TextRun[], isFirst: boolean): TextSequence {
        if (sequence.marks.length === 0) {
            return new TextSequence(runs, []);
        }
        const marks = sequence.marks.filter(({ start }) =>
            "edge" in start
                ? isFirst
                : runs.some((piece) => TextSequence.contains(piece, start.element)),
        );

        return new TextSequence(runs, marks);
    }

    /** Read the element a chunk starts at. */
    static start(chunk: TextSequence): TextElement {
        const first = nth(chunk.runs, 0);

        return { run: first.run, offset: first.start };
    }

    /** Count the elements before one in runs, including deleted ones. */
    static #position(runs: readonly TextRun[], element: TextElement): number {
        // walk the pieces to the element
        let before = 0;
        for (const piece of runs) {
            if (TextSequence.contains(piece, element)) {
                return before + element.offset - piece.start;
            }
            before += TextSequence.length(piece);
        }

        throw new RangeError(`runs have no element '${element.run}' at offset ${element.offset}`);
    }

    /** Split runs into sections starting at each cut element. */
    static #cut(runs: readonly TextRun[], cuts: readonly TextElement[]): TextRun[][] {
        // walk the pieces toward the next cut
        let section: TextRun[] = [];
        const sections = [section];
        let next = 0;
        for (let piece of runs) {
            // start a section at each cut in the piece
            for (
                let cut = cuts[next];
                cut !== undefined && TextSequence.contains(piece, cut);
                cut = cuts[next]
            ) {
                const [head, tail] = TextSequence.split(piece, cut.offset - piece.start);
                if (tail !== undefined) {
                    section.push(head);
                    piece = tail;
                }
                section = [];
                sections.push(section);
                next += 1;
            }
            section.push(piece);
        }

        return sections;
    }

    /** Split a section's runs into even groups of at most a chunk's characters. */
    static #fill(runs: readonly TextRun[]): [TextRun[], ...TextRun[][]] {
        // keep a section that fits in one chunk without scanning for split points
        const total = runs.reduce((sum, piece) => sum + TextRope.#characters(piece), 0);
        if (total <= CHUNK_CHARACTERS) {
            return [[...runs]];
        }

        // split a text longer than a chunk evenly into partly full chunks
        const count = Math.ceil(total / FILL_CHARACTERS);
        const capacity = Math.ceil(total / count);

        // split the pieces at each group's end
        const ends = TextRope.#ends(runs, capacity);
        let group: TextRun[] = [];
        const groups: [TextRun[], ...TextRun[][]] = [group];
        let filled = 0;
        let next = 0;
        for (let piece of runs) {
            for (
                let end = ends[next];
                end !== undefined && filled + TextRope.#characters(piece) > end;
                end = ends[next]
            ) {
                // keep the piece's head in the group, and start the next one with its tail
                if (end > filled) {
                    const [head, tail] = TextSequence.split(piece, end - filled);
                    group.push(head);
                    piece = present(tail, "the tail of a piece split before its end");
                }
                group = [];
                groups.push(group);
                filled = end;
                next += 1;
            }
            group.push(piece);
            filled += TextRope.#characters(piece);
        }

        return groups;
    }

    /** List where groups end among the characters of pieces, between words where they can. */
    static #ends(runs: readonly TextRun[], capacity: number): number[] {
        // read the characters, and where nodes are among them
        let text = "";
        const nodes: number[] = [];
        for (const piece of runs) {
            if ("node" in piece) {
                nodes.push(text.length);
            } else if (typeof piece.text === "string") {
                text += piece.text;
            }
        }

        // end each group after a space of its second half, else between words, else where it is full
        const ends: number[] = [];
        let start = 0;
        while (text.length - start > capacity) {
            const half = start + Math.ceil(capacity / 2);
            const full = start + capacity;
            const second = text.slice(half, full);
            const space = second.search(LAST_SPACE);
            const gap = second.search(LAST_GAP);
            const node = nodes.findLast((place) => place > half && place <= full) ?? -1;
            const between =
                space === -1 ? Math.max(gap === -1 ? -1 : half + gap + 1, node) : half + space + 1;
            start = between === -1 ? full : between;
            ends.push(start);
        }

        return ends;
    }

    /** Count the characters a piece stores. */
    static #characters(piece: TextRun): number {
        return "text" in piece && typeof piece.text === "string" ? piece.text.length : 0;
    }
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

/** Find the stretches two texts differ in, word by word. */
function changesOf(current: readonly SpanElement[], target: readonly SpanElement[]): Change[] {
    // number each distinct word and node
    const numbers = new Map<string, number>();
    const [olds, news] = [wordsOf(current, numbers), wordsOf(target, numbers)];

    // place each change among the elements, joining those with neither a word nor a node between
    const changes: Change[] = [];
    for (const { before, after } of compare(olds.words, news.words)) {
        const change = {
            before: { start: nth(olds.starts, before.start), end: nth(olds.starts, before.end) },
            after: { start: nth(news.starts, after.start), end: nth(news.starts, after.end) },
        };
        const last = changes.at(-1);
        const isJoined =
            last !== undefined &&
            current
                .slice(last.before.end, change.before.start)
                .every(({ value }) => typeof value === "string" && !LETTER.test(value));
        if (last !== undefined && isJoined) {
            changes[changes.length - 1] = {
                before: { start: last.before.start, end: change.before.end },
                after: { start: last.after.start, end: change.after.end },
            };
        } else {
            changes.push(change);
        }
    }

    return changes.map((change) => trim(change, current, target));
}

/** Split elements into words, stretches of space, single marks and nodes, each by its number. */
function wordsOf(
    elements: readonly SpanElement[],
    numbers: Map<string, number>,
): { readonly words: Int32Array; readonly starts: readonly number[] } {
    // write each node as one character, to split all at once
    const text = textOf(elements);
    const words: number[] = [];
    const starts: number[] = [];
    for (const { 0: word, index } of text.matchAll(WORD)) {
        const { value } = nth(elements, index);
        const key = typeof value === "string" ? word : `node ${canonicalize(value)}`;
        const number = numbers.get(key) ?? numbers.size;
        numbers.set(key, number);
        words.push(number);
        starts.push(index);
    }

    return { words: Int32Array.from(words), starts: [...starts, elements.length] };
}

/** Leave the elements out of a change that both its sides start and end with. */
function trim(
    { before, after }: Change,
    current: readonly SpanElement[],
    target: readonly SpanElement[],
): Change {
    // count the elements both start with, then those both end with
    const shortest = Math.min(before.end - before.start, after.end - after.start);
    let prefix = 0;
    while (
        prefix < shortest &&
        isSameElement(current[before.start + prefix], target[after.start + prefix])
    ) {
        prefix += 1;
    }
    let suffix = 0;
    while (
        suffix < shortest - prefix &&
        isSameElement(current[before.end - 1 - suffix], target[after.end - 1 - suffix])
    ) {
        suffix += 1;
    }

    // keep each surrogate pair whole inside the change
    if (prefix > 0 && isPairHalf(current[before.start + prefix - 1]?.value, "high")) {
        prefix -= 1;
    }
    if (suffix > 0 && isPairHalf(current[before.end - suffix]?.value, "low")) {
        suffix -= 1;
    }

    return {
        before: { start: before.start + prefix, end: before.end - suffix },
        after: { start: after.start + prefix, end: after.end - suffix },
    };
}

/** Write elements as one text, each node as U+FFFC. */
function textOf(elements: readonly SpanElement[]): string {
    return elements
        .map(({ value }) => (typeof value === "string" ? value : NODE_CHARACTER))
        .join("");
}

/** Find where a passage is in a text's elements, and what takes its place. */
function locate(
    current: readonly SpanElement[],
    text: string,
    { find, text: spans }: TextReplacement,
): { readonly from: number; readonly to: number; readonly elements: readonly SpanElement[] } {
    // append without a passage
    const inserted = elementsOf(spans);
    if (find === undefined) {
        return { from: current.length, to: current.length, elements: inserted };
    }

    // find the passage without the paragraph it starts in
    const sought = elementsOf(find);
    const [lead] = sought;
    const isParagraph = typeof lead?.value === "object" && lead.value.type === "paragraph";
    const passage = isParagraph ? sought.slice(1) : sought;
    const from = indexOf(current, text, passage, 0);

    // refuse a passage the text lacks
    if (passage.length === 0 || from === -1) {
        throw ObjectError.of("TEXT_EDIT_INVALID", "passage is invalid: not found");
    }
    // refuse a passage the text has more than once
    else if (indexOf(current, text, passage, from + 1) !== -1) {
        throw ObjectError.of("TEXT_EDIT_INVALID", "passage is invalid: found more than once");
    }

    // drop a leading block inside a passage
    const [first] = inserted;
    const start = current[from]?.value;
    const isInside = !(typeof start === "object" && TextNode.isBlock(start));
    const isOpening = typeof first?.value === "object" && TextNode.isBlock(first.value);

    return {
        from,
        to: from + passage.length,
        elements: isInside && isOpening ? inserted.slice(1) : inserted,
    };
}

/** Find where a text has a passage from an index on, whatever its marks, -1 for nowhere. */
function indexOf(
    current: readonly SpanElement[],
    text: string,
    passage: readonly SpanElement[],
    from: number,
): number {
    // compare the nodes at each place that reads the same
    const sought = textOf(passage);
    let start = text.indexOf(sought, from);
    while (
        start !== -1 &&
        !passage.every(({ value }, offset) => isMatching(nth(current, start + offset).value, value))
    ) {
        start = text.indexOf(sought, start + 1);
    }

    return start;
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
