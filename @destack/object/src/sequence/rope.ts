import { nth, present } from "@destack/schema";
import type { TextAnchor } from "./anchor.ts";
import { TextChange, type TextEdit } from "./edit.ts";
import type { TextElement, TextRun } from "./element.ts";
import type { TextLine } from "./block.ts";
import type { TextMark } from "./mark.ts";
import type { TextMarkType, TextSchema } from "./schema.ts";
import { TextSequence } from "./sequence.ts";

/** The most characters per chunk: a keystroke syncs one ~1 KiB row, 1 MB is ~2,000 rows. */
export const CHUNK_CHARACTERS = 512;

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

    /** Join the chunks into one sequence. */
    read(): TextSequence {
        return new TextSequence(
            this.chunks.flatMap((chunk) => chunk.runs),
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

        // find the chunks containing the named elements
        const indices = TextSequence.elements(edit).map((element) => this.#require(element));
        if (indices.length === 0 || TextSequence.isAtStart(edit)) {
            indices.push(0);
        }
        const first = Math.min(...indices);
        const last = Math.max(...indices);

        // join the span, apply the edit and lay it out
        const span = this.chunks.slice(first, last + 1);
        const joined = new TextSequence(
            span.flatMap((chunk) => chunk.runs),
            span.flatMap((chunk) => chunk.marks),
        );
        const laid = TextRope.layout(
            joined.apply(edit),
            span.slice(1).map((chunk) => TextRope.start(chunk)),
        ).flat();

        return new TextRope(
            this.chunks.toSpliced(first, span.length, ...laid),
            this.lengths.toSpliced(first, span.length, ...laid.map((chunk) => chunk.length)),
        );
    }

    /** Anchor a mark of a type over a visible range, joining only the chunks around it. */
    range(from: number, to: number, type: TextMarkType): Pick<TextMark, "start" | "end"> {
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

        return joined.range(from - before, to - before, type);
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
        return this.has({ run: insert.run, offset: insert.start });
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
