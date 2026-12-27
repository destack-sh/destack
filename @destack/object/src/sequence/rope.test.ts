import { expect, test } from "@destack/test";
import { nth } from "@destack/schema";
import { Observable } from "../client/observable.ts";
import { Submission } from "../client/submission.ts";
import {
    CHUNK_CHARACTERS,
    RICH_TEXT,
    TextRope,
    TextSchema,
    TextSequence,
    TextState,
    TextTransaction,
    TextType,
    type TextEdit,
    type TextReplacement,
    type TextSpan,
    TextChange,
} from "./index.ts";

/** The schema the rope tests resolve marks and nodes with. */
const SCHEMA = TextSchema.of(...RICH_TEXT);

/** The edits each seeded run makes. */
const EDITS = 300;

/** The edits between the versions each seeded run restores. */
const VERSION_EDITS = 40;

/** Draw a pseudo-random number from a seed, the same sequence every run. */
function random(seed: { value: number }): number {
    seed.value = (Math.imul(seed.value, 1_103_515_245) + 12_345) & 2_147_483_647;

    return seed.value / 2_147_483_648;
}

/** Draw a whole number below a bound. */
function below(seed: { value: number }, bound: number): number {
    return Math.floor(random(seed) * bound);
}

/** Read what a text shows: its characters, elements and spans. */
function shown(sequence: TextSequence) {
    return {
        text: sequence.text(),
        elements: sequence.runs.flatMap((piece) =>
            TextSequence.isVisible(piece)
                ? Array.from(
                      { length: TextSequence.length(piece) },
                      (_, index) => `${piece.run}:${piece.start + index}`,
                  )
                : [],
        ),
        spans: sequence.spans(SCHEMA),
    };
}

/** Read a whole sequence's repaired lines, one empty line for an empty text. */
function wholeLines(sequence: TextSequence): readonly unknown[] {
    const { lines } = sequence.lines(SCHEMA);

    return lines.length === 0
        ? [{ key: "", type: "paragraph", value: null, depth: 0, spans: [], offset: 0 }]
        : SCHEMA.repair(lines).lines;
}

/** Split a sequence's pieces into chunks at random piece cuts. */
function chunked(sequence: TextSequence, seed: { value: number }): TextRope {
    // cut every piece in two at a random element, then group the halves
    const pieces = sequence.runs.flatMap((piece) => {
        const [left, right] = TextSequence.split(piece, below(seed, TextSequence.length(piece)));

        return right === undefined ? [left] : [left, right];
    });
    const chunks: TextSequence[] = [];
    for (let start = 0; start < pieces.length;) {
        const end = start + 1 + below(seed, 3);
        chunks.push(new TextSequence(pieces.slice(start, end)));
        start = end;
    }

    return new TextRope(chunks);
}

test.for([3, 29, 113])(
    "edit a rope exactly as one sequence, deriving the same insertions and mark ranges (seed %i)",
    (value) => {
        const seed = { value };

        // start from a text of several runs, held whole and as chunks
        let sequence = new TextSequence(
            ["the quick ", "brown fox ", "jumps over ", "the lazy dog"].map((text, index) => ({
                run: `base.${index + 1}`,
                start: 0,
                text,
            })),
        );
        let rope = chunked(sequence, seed);
        const clocks = { ada: 0, bo: 0 };
        let order = 0;
        const insertions: {
            readonly whole: TextEdit | undefined;
            readonly split: TextEdit | undefined;
        }[] = [];
        const ranges: { readonly whole: unknown; readonly split: unknown }[] = [];
        const undone: { readonly text: string; readonly undone: string }[] = [];
        const undos: { readonly before: unknown; readonly after: unknown }[] = [];
        const versions: TextRope[] = [rope];
        const readings: { readonly whole: unknown; readonly split: unknown }[] = [];
        const settled = new Submission(Promise.resolve(), Promise.resolve());
        const state = new TextState(
            {
                schema: SCHEMA,
                end: new AbortController().signal,
                read: () => rope,
                watch: (signal) => new Observable(rope).watch(signal),
                edit: () => settled,
                send: () => settled,
                replace: () => settled,
            },
            "text",
        );
        for (let step = 0; step < EDITS; step++) {
            // draw an edit: a move, a typed change, a mark, an unmark, a node or a node change
            const length = sequence.text().length;
            const draw = random(seed);
            const site = step % 3 === 0 ? "bo" : "ada";
            const next = { run: site, offset: clocks[site] };
            let edits: TextEdit[];
            // move a range after an element outside it, or to the start, checking its inverse
            if (draw < 0.08 && length > 4) {
                const from = below(seed, length - 2);
                const to = from + 1 + below(seed, Math.min(8, length - from - 1));
                const at = below(seed, length - (to - from) + 1);
                const outside = at === 0 ? undefined : at - 1 < from ? at - 1 : at - 1 + to - from;
                const after = outside === undefined ? undefined : sequence.element(outside);
                const move: TextEdit = {
                    move: sequence.slice(from, to),
                    ...(after === undefined ? {} : { after }),
                };
                const inverse = TextSequence.inverse(move, sequence);
                const moved = sequence.apply(move);
                const back = inverse.reduce((text, edit) => text.apply(edit), moved);
                undone.push({ text: sequence.text(), undone: back.text() });
                edits = [move];
            }
            // type or delete through the rope, recording both insertions
            else if (draw < 0.55 || length < 2) {
                const from = below(seed, length + 1);
                const to = Math.min(length, from + (random(seed) < 0.3 ? below(seed, 6) : 0));
                const insert = random(seed) < 0.8 ? "abcdefgh".slice(0, 1 + below(seed, 3)) : "";
                const change = { from, to, insert };
                edits = rope.change(change, next);
                clocks[site] += insert.length;
                insertions.push({
                    whole: sequence.change(change, next).find((made) => "insert" in made),
                    split: edits.find((made) => "insert" in made),
                });
            }
            // mark a range bold
            else if (draw < 0.7) {
                const from = below(seed, length - 1);
                const to = from + 1 + below(seed, Math.min(6, length - from - 1));
                const range = sequence.range(from, to, TextType.bold.expand);
                ranges.push({ whole: range, split: rope.range(from, to, TextType.bold.expand) });
                order += 1;
                edits = [
                    { mark: { id: `mark.${step}`, type: "bold", value: true, ...range, order } },
                ];
            }
            // remove a mark
            else if (draw < 0.8 && sequence.marks.length > 0) {
                edits = [{ unmark: [nth(sequence.marks, below(seed, sequence.marks.length))] }];
            }
            // insert a paragraph node
            else if (draw < 0.9 || !sequence.runs.some((piece) => "node" in piece)) {
                const offset = below(seed, length + 1);
                const after = offset === 0 ? undefined : sequence.element(offset - 1);
                edits = [
                    {
                        insert: { type: "paragraph", value: null, depth: 0 },
                        run: `node.${step}`,
                        start: 0,
                        ...(after === undefined ? {} : { after }),
                    },
                ];
            }
            // make a node a heading
            else {
                const nodes = sequence.runs.filter((piece) => "node" in piece);
                const node = nth(nodes, below(seed, nodes.length));
                edits = [
                    {
                        set: { run: node.run, offset: node.start },
                        node: {
                            type: "heading",
                            value: { level: 1 + below(seed, 6), isToggle: false },
                            depth: 0,
                        },
                    },
                ];
            }

            // apply the edit to the whole text and to the chunks, undoing it once in the chunks
            for (const made of edits) {
                const back = rope
                    .inverse(made)
                    .reduce((text, undo) => text.apply(undo), rope.apply(made));
                undos.push({ before: shown(sequence), after: shown(back.read()) });
                sequence = sequence.apply(made);
                rope = rope.apply(made);
            }

            // read the lines chunk by chunk, against the whole sequence
            readings.push({
                whole: wholeLines(sequence),
                split: state
                    .read(rope)
                    .lines.map((line) => ({ ...line, offset: state.start(line) })),
            });

            // snapshot a version now and then
            if (step % VERSION_EDITS === 0) {
                versions.push(rope);
            }
        }

        // match the whole sequence's text and insertions
        expect({ shown: shown(rope.read()), length: rope.length }).toEqual({
            shown: shown(sequence),
            length: sequence.text().length,
        });
        expect(insertions.map(({ split }) => split)).toEqual(insertions.map(({ whole }) => whole));
        expect(ranges.map(({ split }) => split)).toEqual(ranges.map(({ whole }) => whole));
        expect(readings.map(({ split }) => split)).toEqual(readings.map(({ whole }) => whole));

        // undo each edit in the chunks back to the text before it
        expect(undos.map(({ after }) => after)).toEqual(undos.map(({ before }) => before));

        // undo each move back to the text before it
        expect(undone.map((each) => each.undone)).toEqual(undone.map(({ text }) => text));

        // restore each snapshot in one transaction and compare its text
        const restored = versions.map((version) => {
            const transaction = new TextTransaction(rope, { run: "restore", offset: 0, marks: 0 });
            transaction.restore(version);

            return shown(transaction.rope.read());
        });
        expect(restored).toEqual(versions.map((version) => shown(version.read())));

        // bring each snapshot forward to the final text
        const forward = versions.map((version) => {
            const transaction = new TextTransaction(version, {
                run: "forward",
                offset: 0,
                marks: 0,
            });
            transaction.restore(rope);

            return shown(transaction.rope.read());
        });
        expect(forward).toEqual(versions.map(() => shown(rope.read())));
    },
);

test("rewrite only named chunks", () => {
    // hold three chunks of one run, then type after the middle chunk's last element
    const rope = new TextRope([
        new TextSequence([{ run: "a", start: 0, text: "one " }]),
        new TextSequence([{ run: "a", start: 4, text: "two " }]),
        new TextSequence([{ run: "a", start: 8, text: "three" }]),
    ]);
    const edits = rope.change({ from: 8, to: 8, insert: "and " }, { run: "b", offset: 0 });
    const edited = edits.reduce((text, edit) => text.apply(edit), rope);
    expect({
        edits,
        isFirstKept: edited.chunks[0] === rope.chunks[0],
        isLastKept: edited.chunks[2] === rope.chunks[2],
        lengths: edited.lengths,
        text: edited.read().text(),
    }).toEqual({
        edits: [{ insert: "and ", run: "b", start: 0, after: { run: "a", offset: 7 } }],
        isFirstKept: true,
        isLastKept: true,
        lengths: [4, 8, 5],
        text: "one two and three",
    });
});

test("move a link whose first words are deleted", () => {
    // link the first two of three chunks, delete the first and move the second to the end
    const chunks = [
        new TextSequence([{ run: "a", start: 0, text: "one " }]),
        new TextSequence([{ run: "a", start: 4, text: "two " }]),
        new TextSequence([{ run: "a", start: 8, text: "three" }]),
    ];
    const transaction = new TextTransaction(new TextRope(chunks), {
        run: "b",
        offset: 0,
        marks: 0,
    });
    const link = { href: "https://example.com" };
    transaction.mark(0, 8, TextType.link, link);
    transaction.change({ from: 0, to: 4, insert: "" });
    transaction.move(0, 4, 9);

    // check the link moves with its words, and stays one mark
    const moved = transaction.rope.read();
    expect([moved.spans(SCHEMA), moved.marks.map(({ id }) => id)]).toEqual([
        [{ text: "three" }, { text: "two ", marks: { link } }],
        ["b.1"],
    ]);
});

test("tell a repeated insertion and one with a gap before it", () => {
    // hold one run in two chunks, and insert at, over, right after and past its end
    const rope = new TextRope([
        new TextSequence([{ run: "a", start: 0, text: "one " }]),
        new TextSequence([{ run: "a", start: 4, text: "two" }]),
    ]);
    const told = [0, 6, 7, 8].map((start) => {
        const insert = { insert: "go", run: "a", start };

        return [rope.isRepeating(insert), rope.isContinuing(insert)];
    });

    expect(told).toEqual([
        [true, true],
        [true, true],
        [false, true],
        [false, false],
    ]);
});

test("join the pieces of a run cut between chunks", () => {
    // hold one run in two chunks
    const rope = new TextRope([
        new TextSequence([{ run: "a", start: 0, text: "one " }]),
        new TextSequence([{ run: "a", start: 4, text: "two" }]),
    ]);

    expect(rope.read().runs).toEqual([{ run: "a", start: 0, text: "one two" }]);
});

test("refuse unknown elements", () => {
    const rope = new TextRope([new TextSequence([{ run: "a", start: 0, text: "one" }])]);
    expect(() => rope.apply({ delete: [{ run: "b.1", start: 0, text: 1 }] })).toThrow(
        new RangeError("element 'b.1' at offset 0 is invalid: missing chunk"),
    );
});

test("end chunks between words", () => {
    // type sentences with spaces and without in pieces of seven characters, and lay them out
    const laidOut = ["The margins of the order form. ", "東京都庁、手紙を買う。"].map(
        (sentence) => {
            const text = sentence.repeat(60);
            let sequence = new TextSequence();
            for (let start = 0; start < text.length; start += 7) {
                const after = start === 0 ? {} : { after: { run: `run.${start - 7}`, offset: 6 } };
                sequence = sequence.apply({
                    insert: text.slice(start, start + 7),
                    run: `run.${start}`,
                    start: 0,
                    ...after,
                });
            }
            const chunks = TextRope.layout(sequence, [])
                .flat()
                .map((chunk) => chunk.text());

            return {
                isSame: chunks.join("") === text,
                isBounded: chunks.every((chunk) => chunk.length <= CHUNK_CHARACTERS),
                ends: [...new Set(chunks.map((chunk) => chunk.at(-1)))],
            };
        },
    );

    expect(laidOut).toEqual([
        { isSame: true, isBounded: true, ends: [" "] },
        { isSame: true, isBounded: true, ends: ["。"] },
    ]);
});

test("move anchors with edits around them", () => {
    // anchor offsets in "Ship it", then insert before, delete around and type at them
    const typed = new TextRope().apply({ insert: "Ship it", run: "a.1", start: 0 });
    const anchors = [0, 4, 7].map((offset) => typed.anchor(offset));
    const edited = [
        { insert: "Go ", run: "b.1", start: 0 },
        { delete: [{ run: "a.1", start: 3, text: 2 }] },
        { insert: "!", run: "b.1", start: 3, after: { run: "a.1", offset: 6 } },
    ].reduce((rope, edit) => rope.apply(edit), typed);

    // check the start anchor stays, a deleted element's anchor stays, and typing follows an anchor
    expect([edited.read().text(), anchors.map((anchor) => edited.offset(anchor))]).toEqual([
        "Go Shiit!",
        [0, 6, 8],
    ]);
});

test("replace a text by its new spans with the fewest edits", () => {
    // write a first text, then change one word, bold another, add a mention and keep the rest
    const replaced = (from: TextRope, spans: TextSpan[], run: string) => {
        const edits = from.replace(spans, SCHEMA, run);

        return { edits, text: edits.reduce((text, change) => text.apply(change), from) };
    };
    const first = replaced(new TextRope(), [{ text: "plan the trip" }], "a");
    const mention = { type: "mention", value: "ada" };
    const second = replaced(
        first.text,
        [
            { text: "plan the " },
            { text: "long", marks: { bold: true } },
            { text: " walk " },
            { node: mention },
        ],
        "b",
    );
    const unchanged = second.text.replace(second.text.read().spans(SCHEMA), SCHEMA, "c");

    expect([first.edits, second.edits, second.text.read().spans(SCHEMA), unchanged]).toEqual([
        [{ insert: "plan the trip", run: "a", start: 0 }],
        [
            { delete: [{ run: "a", start: 9, text: 4 }] },
            { insert: "long walk ", run: "b", start: 0, after: { run: "a", offset: 8 } },
            { insert: mention, run: "b", start: 10, after: { run: "b", offset: 9 } },
            {
                mark: {
                    id: "b.1",
                    type: "bold",
                    value: true,
                    start: { element: { run: "b", offset: 0 }, side: "before" },
                    end: { element: { run: "b", offset: 4 }, side: "before" },
                    order: null,
                },
            },
        ],
        [
            { text: "plan the " },
            { text: "long", marks: { bold: true } },
            { text: " walk " },
            { node: mention },
        ],
        [],
    ]);
});

test("keep the passages between two changes of a replacement", () => {
    // change a word in the first and the last of three paragraphs
    const paragraph = { node: { type: "paragraph", value: null, depth: 0 } };
    const spansOf = (first: string, last: string) => [
        paragraph,
        { text: `plan the ${first} for all` },
        paragraph,
        { text: "pack light", marks: { bold: true } },
        paragraph,
        { text: `leave at ${last}` },
    ];
    const text = new TextRope()
        .replace(spansOf("trip", "noon"), SCHEMA, "a")
        .reduce((sequence, change) => sequence.apply(change), new TextRope());
    const edits = text.replace(spansOf("walk", "eight"), SCHEMA, "b");

    // expect the two words alone to change
    expect(edits).toEqual([
        { delete: [{ run: "a", start: 10, text: 4 }] },
        { insert: "walk", run: "b", start: 0, after: { run: "a", offset: 9 } },
        { delete: [{ run: "a", start: 43, text: 4 }] },
        { insert: "eight", run: "b", start: 4, after: { run: "a", offset: 42 } },
    ]);
    expect(
        edits
            .reduce((sequence, change) => sequence.apply(change), text)
            .read()
            .spans(SCHEMA),
    ).toEqual(spansOf("walk", "eight"));
});

test("replace any text by any other", () => {
    // draw texts of a few words, marks and nodes, the same every run
    const seed = { value: 1 };
    const words = ["go", "on ", " ", "a", "😀", "😃", ", ", "walk", "\n"];
    const nodes = [
        { node: { type: "paragraph", value: null, depth: 0 } },
        { node: { type: "mention", value: "ada" } },
        { node: { type: "mention", value: "ben" } },
    ];
    const draw = (): TextSpan[] =>
        Array.from({ length: below(seed, 12) }, () =>
            below(seed, 4) === 0
                ? nth(nodes, below(seed, nodes.length))
                : {
                      text: nth(words, below(seed, words.length)),
                      ...(below(seed, 4) === 0 ? { marks: { bold: true } } : {}),
                  },
        );

    // replace each by the next, and expect it to read as the next
    let text = new TextRope();
    for (let round = 0; round < 300; round += 1) {
        const spans = draw();
        const next = text
            .replace(spans, SCHEMA, `r${String(round)}`)
            .reduce((sequence, change) => sequence.apply(change), text);
        expect(charactersOf(next.read().spans(SCHEMA))).toEqual(charactersOf(spans));
        text = next;
    }
});

/** List the characters and nodes of spans, each character with its marks. */
function charactersOf(spans: readonly TextSpan[]): unknown[] {
    return spans.flatMap((span): unknown[] =>
        "text" in span ? Array.from(span.text, (text) => [text, span.marks ?? {}]) : [span.node],
    );
}

/** Splice spans into a text. */
function spliced(
    from: TextRope,
    find: TextSpan[] | undefined,
    spans: TextSpan[],
    run: string,
): TextRope {
    return from
        .splice([find === undefined ? { text: spans } : { find, text: spans }], SCHEMA, run)
        .reduce((text, change) => text.apply(change), from);
}

test("splice spans in place of one passage, else at the end", () => {
    // splice inside, across and after two paragraphs
    const paragraph = { node: { type: "paragraph", value: null, depth: 0 } };
    const start = spliced(
        new TextRope(),
        undefined,
        [paragraph, { text: "plan the trip" }, paragraph, { text: "pack light" }],
        "a",
    );
    const inside = spliced(
        start,
        [paragraph, { text: "the trip" }],
        [paragraph, { text: "a ", marks: { bold: true } }, { text: "walk" }],
        "b",
    );
    const across = spliced(
        inside,
        [paragraph, { text: "walk" }, paragraph, { text: "pack" }],
        [paragraph, { text: "walk and pack" }],
        "c",
    );
    const appended = spliced(across, undefined, [paragraph, { text: "rest" }], "d");

    expect([inside, across, appended].map((text) => text.read().spans(SCHEMA))).toEqual([
        [
            paragraph,
            { text: "plan " },
            { text: "a ", marks: { bold: true } },
            { text: "walk" },
            paragraph,
            { text: "pack light" },
        ],
        [
            paragraph,
            { text: "plan " },
            { text: "a ", marks: { bold: true } },
            { text: "walk and pack light" },
        ],
        [
            paragraph,
            { text: "plan " },
            { text: "a ", marks: { bold: true } },
            { text: "walk and pack light" },
            paragraph,
            { text: "rest" },
        ],
    ]);
});

/** Replace a word by another. */
function replacement(find: string, text: string): TextReplacement {
    return { find: [{ text: find }], text: [{ text }] };
}

test("splice several replacements, each as the text was before", () => {
    // swap two words and widen the last one, given in another order than the text's
    const text = spliced(new TextRope(), undefined, [{ text: "bring tea and coffee today" }], "a");
    const edits = text.splice(
        [
            replacement("today", "tomorrow"),
            replacement("tea", "coffee"),
            replacement("coffee", "tea"),
        ],
        SCHEMA,
        "b",
    );
    const refused = (replacements: readonly TextReplacement[]) => () =>
        text.splice(replacements, SCHEMA, "c");

    expect(
        edits
            .reduce((rope, edit) => rope.apply(edit), text)
            .read()
            .text(),
    ).toBe("bring coffee and tea tomorrow");
    expect(refused([replacement("tea and", "x"), replacement("and coffee", "y")])).toThrow(
        "passage is invalid: overlaps another one",
    );
    expect(refused([replacement("tea", "x"), { text: [{ text: "y" }] }])).toThrow(
        "passage is invalid: only a single one appends, without 'find'",
    );
});

test("splice a passage over a mention, removing it", () => {
    // splice over a mention
    const mention = { node: { type: "mention", value: "ada" } };
    const text = spliced(
        new TextRope(),
        undefined,
        [{ text: "ask " }, mention, { text: " now" }],
        "a",
    );
    const later = spliced(
        text,
        [{ text: "ask " }, mention, { text: " now" }],
        [{ text: "ask later" }],
        "b",
    );

    expect(later.read().spans(SCHEMA)).toEqual([{ text: "ask later" }]);
});

test("refuse a passage found nowhere or more than once", () => {
    // splice into a text that reads "go" twice
    const text = new TextRope()
        .replace([{ text: "go, go" }], SCHEMA, "a")
        .reduce((sequence, change) => sequence.apply(change), new TextRope());

    expect(() =>
        text.splice([{ find: [{ text: "stop" }], text: [{ text: "x" }] }], SCHEMA, "b"),
    ).toThrow("passage is invalid: not found");
    expect(() =>
        text.splice([{ find: [{ text: "go" }], text: [{ text: "x" }] }], SCHEMA, "b"),
    ).toThrow("passage is invalid: found more than once");
});

test("refuse a mark the schema disallows", () => {
    // replace a text with a mark type no schema declares
    expect(() =>
        new TextRope().replace([{ text: "x", marks: { glow: true } }], SCHEMA, "a"),
    ).toThrow("mark glow is invalid: disallowed in the field");
});

test("keep surrogate pairs whole in a replacement", () => {
    // change one emoji for another sharing its high surrogate, and its change between texts
    const first = new TextRope().replace([{ text: "go 😀!" }], SCHEMA, "a");
    const text = first.reduce((sequence, change) => sequence.apply(change), new TextRope());
    const edits = text.replace([{ text: "go 😃!" }], SCHEMA, "b");

    expect([edits, TextChange.between("go 😀!", "go 😃!")]).toEqual([
        [
            { delete: [{ run: "a", start: 3, text: 2 }] },
            { insert: "😃", run: "b", start: 0, after: { run: "a", offset: 2 } },
        ],
        { from: 3, to: 5, insert: "😃" },
    ]);
});
