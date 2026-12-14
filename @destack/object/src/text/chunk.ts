import { type ObjectReference, Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { type RecordImage, Table } from "@destack/db";
import type { RowChange, Snapshot } from "@destack/db/database";
import { schema, canonicalize, Identifier, JsonValue, present, Uuid } from "@destack/schema";

import { FractionalIndex } from "../field/fractional-index.ts";
import type { MethodCall } from "../method/call.ts";
import { Step } from "../method/step.ts";
import type { ObjectType } from "../object/object.ts";
import {
    TextChange,
    TextRope,
    TextRun,
    TextSequence,
    TextEdit,
    TextMark,
    type TextElement,
    type TextSchema,
    type TextSpan,
} from "../sequence/index.ts";
import { counter } from "../trait/numbered.ts";
import { textChunkTable, runEntry, textNodeTable, textRunTable } from "./table.ts";

export { TEXT_READ } from "./policy.ts";

/** Segments text into the characters a person reads. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One chunk of a text. */
type Chunk = RecordImage<typeof textChunkTable>;

/** One node a text field holds, with how many times it holds it. */
type TextNodeRow = RecordImage<typeof textNodeTable>;

/** The input of an edit: the text field and its edits in order. */
const EDIT_INPUT = schema.looseObject({
    field: schema.string(),
    edits: schema.array(TextEdit),
});

/** Report whether a call's input has a text edit's field and edits. */
function isEditInput(
    value: unknown,
): value is { readonly field: string; readonly edits: readonly TextEdit[] } {
    return (
        typeof value === "object" &&
        value !== null &&
        "field" in value &&
        typeof value.field === "string" &&
        "edits" in value &&
        Array.isArray(value.edits)
    );
}

/** The columns of an included chunk that assemble its owner's text. */
const INCLUDED_CHUNK = schema.looseObject({
    field: schema.string(),
    position: schema.string(),
    runs: schema.array(TextRun),
    marks: schema.array(TextMark).default([]),
});

/** The chunk rows a listed page includes for one owner. */
const INCLUDED_CHUNKS = schema.array(INCLUDED_CHUNK);

/** The values identifying one text field of one owner. */
type Parent = Pick<Chunk, "scope" | "parent" | "field">;

/** The owner and field of a written text row, a chunk's or a node's, by its columns. */
const WRITTEN = schema.looseObject({
    parentPackageId: schema.string(),
    parentType: schema.string(),
    parentId: schema.string(),
    field: schema.string(),
});

/** Whether a text field has every element a query asks about. */
export const Containment = schema.object({
    /** Whether the field has every element. */
    isContained: schema.boolean(),
});

/** The result of an edit: the edits undoing it. */
export const Undo = schema.object({
    /** The edits undoing the edit, in order. */
    inverse: schema.array(TextEdit),
});
/** The result of an edit: the edits undoing it. */
export type Undo = schema.Infer<typeof Undo>;

/** Pieces of the texts of owners, read through their owner. */
export const Chunk = {
    /** Report whether an owner's text field contains every element. */
    async contains(
        view: Pick<Snapshot, "read">,
        owner: ObjectReference,
        field: string,
        elements: readonly TextElement[],
    ): Promise<boolean> {
        // find each element among its run's chunks
        const parent: Parent = {
            scope: owner.scope,
            parent: owner,
            field,
        };
        const entries = await seekEntries(view, parent, elements, new Map());
        const ids = [...new Set(entries.map((entry) => entry.row))];
        const rows =
            ids.length === 0
                ? []
                : await view
                      .read(textChunkTable)
                      .findMany({ where: { ...parent, id: { in: ids } } });
        const pieces = rows.flatMap((row) => row.runs);

        return elements.every((element) =>
            pieces.some((piece) => TextSequence.contains(piece, element)),
        );
    },

    /** Read the texts of some owners in a view, by owner identifier. */
    async texts(
        view: Snapshot,
        owner: ObjectType,
        scope: string,
        ids: readonly string[],
    ): Promise<Map<string, Record<string, TextSpan[]>>> {
        // read the owners' chunks
        const rows =
            ids.length === 0
                ? []
                : await view.read(textChunkTable).findMany({
                      where: {
                          scope,
                          parent: {
                              packageId: owner.policy.definition.packageId,
                              type: owner.name,
                              id: { in: [...ids] },
                          },
                      },
                  });

        return new Map(
            ids.map((id) => [
                id,
                Chunk.text(
                    owner,
                    rows.filter((row) => row.parent.id === id),
                ),
            ]),
        );
    },

    /** Read the chunk rows a listed page includes for one owner, in their JSON form. */
    included(value: unknown): readonly Pick<Chunk, "field" | "position" | "runs" | "marks">[] {
        return INCLUDED_CHUNKS.parse(value ?? []);
    },

    /** Assemble an owner's texts from its chunks as spans, by field. */
    text(
        owner: ObjectType,
        rows: readonly Pick<Chunk, "field" | "position" | "runs" | "marks">[],
    ): Record<string, TextSpan[]> {
        return Object.fromEntries(
            owner.text.map((field) => [
                field,
                joinChunks(rows.filter((row) => row.field === field)).spans(
                    textSchema(owner, field),
                ),
            ]),
        );
    },

    /** Read one text field of an owner in a view as its sequence. */
    async sequence(
        view: Snapshot,
        scope: string,
        owner: ObjectReference,
        field: string,
    ): Promise<TextSequence> {
        const where = { scope, parent: owner, field };

        return joinChunks(await view.read(textChunkTable).findMany({ where }));
    },

    /** List the text fields of an owner that row changes wrote, in the order first written. */
    fields(owner: ObjectReference, changes: readonly RowChange[]): string[] {
        // take the field of each chunk and node change of the owner
        const written = changes.flatMap(({ table, before, after }) =>
            table === textChunkTable || table === textNodeTable
                ? [WRITTEN.parse(after ?? before)]
                : [],
        );
        const fields = written
            .filter(
                (row) =>
                    row.parentId === owner.id &&
                    row.parentType === owner.type &&
                    row.parentPackageId === owner.packageId,
            )
            .map(({ field }) => field);

        return [...new Set(fields)];
    },

    /** Apply a call's edits to one text field, writing the changed chunks. */
    async edit(context: MethodCall): Promise<Undo> {
        if (!isEditInput(context.input)) {
            throw new TypeError("text edit call input is invalid");
        }
        const { field, edits } = context.input;
        const id = present(context.id, `the edited ${context.object.name}'s identifier`);

        return { inverse: await Chunk.apply(context, id, field, edits) };
    },

    /** Apply edits to one text field of an owner, answering the edits that undo them. */
    async apply(
        context: MethodCall,
        id: string,
        field: string,
        edits: readonly TextEdit[],
    ): Promise<TextEdit[]> {
        // read the touched chunks, run ownership and mark order counter together
        const owner = context.object;
        const parent: Parent = {
            scope: context.scope,
            parent: owner.reference(context.scope, id),
            field,
        };
        const marked = edits.filter((edit) => "mark" in edit).length;
        const [rows, runs, first] = await Promise.all([
            readTouched(context, parent, edits),
            context.isPredicted ? [] : startRuns(context, parent, edits),
            !context.isPredicted && marked > 0 ? issueOrders(context, parent, marked) : undefined,
        ]);

        // order the marks at the home, a prediction leaving them last until it does
        let issued = 0;
        const ordered = edits.map((edit): TextEdit => {
            if (!("mark" in edit)) {
                return edit;
            }
            const order = first === undefined ? null : first + issued;
            issued += 1;

            return { mark: { ...edit.mark, order } };
        });

        // apply each edit
        const allowed = textSchema(owner, field);
        const { sequence, inverse } = applyEdits(rows, ordered, field, allowed);

        // cut the text back into chunks, and count the field's nodes again by the chunks it changed
        const chunks = await recut(context, parent, rows, sequence);
        const nodes = await recount(context, parent, chunks, allowed);

        // write the changed chunks, node counts and new runs
        await context.write(
            ...chunks.map(({ before, after }) => ({ table: textChunkTable, before, after })),
            ...nodes.map(({ before, after }) => ({ table: textNodeTable, before, after })),
            ...runs.map((after) => ({ table: textRunTable, before: null, after })),
        );

        return inverse;
    },

    /** Write a created object's first text in a field, as one editor's edit of the empty text. */
    async start(
        context: MethodCall,
        id: string,
        field: string,
        spans: readonly TextSpan[],
    ): Promise<void> {
        const run = Uuid.v7(context.environment);
        const edits = startingEdits(spans, textSchema(context.object, field), run);
        if (edits.length > 0) {
            await Chunk.apply(context, id, field, edits);
        }
    },

    /** Compose edits into the previous ones when they type or delete the next characters. */
    compose(previous: Step, next: Step): Step | undefined {
        // read both edits and the edits undoing them
        const earlier = EDIT_INPUT.parse(previous.input);
        const later = EDIT_INPUT.parse(next.input);
        if (previous.result === undefined || next.result === undefined) {
            return undefined;
        }
        const undoEarlier = Undo.parse(previous.result).inverse;
        const undoLater = Undo.parse(next.result).inverse;

        // compose edits continuing the last one in the same field of the same object
        const last = earlier.edits.at(-1);
        const isContinuing =
            last !== undefined &&
            earlier.field === later.field &&
            Step.same(Step.target(previous), Step.target(next)) &&
            continues(last, later.edits, undoLater);
        if (!isContinuing) {
            return undefined;
        }

        // apply both edits, and undo the later ones first
        const edits = schema.array(schema.json()).parse([...earlier.edits, ...later.edits]);
        const inverse = TextSequence.compact([...undoLater, ...undoEarlier]);

        return { ...next, input: { ...next.input, edits }, result: { inverse } };
    },
};

/** Decide whether edits type or delete one character each, right next to the last edit. */
function continues(last: TextEdit, edits: readonly TextEdit[], undo: readonly TextEdit[]): boolean {
    // type characters one after another, right after the last typed one
    if ("insert" in last && edits.length > 0 && edits.every((edit) => "insert" in edit)) {
        return [last, ...edits].every((edit, position, chain) => {
            const before = chain[position - 1];

            return (
                "insert" in edit &&
                typeof edit.insert === "string" &&
                isCharacter(edit.insert) &&
                (before === undefined ||
                    ("insert" in before &&
                        typeof before.insert === "string" &&
                        edit.run === before.run &&
                        edit.start === before.start + before.insert.length))
            );
        });
    }
    // delete pieces one after another, each touching the last deleted, one character each
    else if ("delete" in last && edits.length > 0 && edits.every((edit) => "delete" in edit)) {
        const pieces = edits.map((edit) => ("delete" in edit ? edit.delete : []));
        const isTouching = pieces.every((deleted, position) => {
            // touch the piece deleted just before
            const before = position === 0 ? last.delete : pieces[position - 1];
            const previous = before?.at(-1);
            const [piece, ...others] = deleted;

            return (
                previous !== undefined &&
                piece !== undefined &&
                others.length === 0 &&
                touches(previous, piece)
            );
        });

        return isTouching && restoredCharacters(undo) === edits.length;
    }
    // compose no other edits
    else {
        return false;
    }
}

/** Build the edits that write spans into an empty text as one run, with their marks. */
function startingEdits(spans: readonly TextSpan[], allowed: TextSchema, run: string): TextEdit[] {
    // insert each stretch and node in order, each after the last element
    const inserts: TextEdit[] = [];
    let offset = 0;
    for (const span of spans) {
        const insert = "text" in span ? span.text : span.node;
        const length = typeof insert === "string" ? insert.length : 1;
        if (length > 0) {
            const after = offset === 0 ? {} : { after: { run, offset: offset - 1 } };
            inserts.push({ insert, run, start: offset, ...after });
            offset += length;
        }
    }

    // mark each stretch of spans with one value of a type, over the inserted text
    const sequence = inserts.reduce((text, each) => text.apply(each), new TextSequence());
    const marks: TextEdit[] = [];
    let at = 0;
    const open = new Map<string, { readonly value: JsonValue; readonly from: number }>();

    // close a type's open stretch into a mark
    const close = (type: string, to: number) => {
        // refuse a mark type the field does not allow
        const opened = open.get(type);
        const declared = allowed.marks.get(type);
        if (declared === undefined) {
            throw ObjectError.of(
                "TEXT_EDIT_INVALID",
                `mark ${type} is invalid: disallowed in the field`,
            );
        }
        if (opened !== undefined) {
            const range = sequence.range(opened.from, to, declared);
            marks.push({
                mark: {
                    id: `${run}.${marks.length + 1}`,
                    type,
                    value: opened.value,
                    ...range,
                    order: null,
                },
            });
        }
        open.delete(type);
    };
    for (const span of spans) {
        const values = "text" in span ? (span.marks ?? {}) : {};
        for (const [type, opened] of open) {
            if (!JsonValue.equals(values[type] ?? null, opened.value)) {
                close(type, at);
            }
        }
        for (const [type, value] of Object.entries(values)) {
            if (!open.has(type)) {
                open.set(type, { value, from: at });
            }
        }
        at += "text" in span ? span.text.length : 1;
    }
    for (const type of open.keys()) {
        close(type, at);
    }

    return [...inserts, ...marks];
}

/** Count the characters edits undoing deletions restore, absent when one restores no text. */
function restoredCharacters(undo: readonly TextEdit[]): number | undefined {
    let count = 0;
    for (const edit of undo) {
        // count each restored piece's characters
        if (!("restore" in edit)) {
            return undefined;
        }
        for (const piece of edit.restore) {
            if (!("text" in piece) || typeof piece.text !== "string") {
                return undefined;
            }
            count += [...GRAPHEMES.segment(piece.text)].length;
        }
    }

    return count;
}

/** Decide whether two pieces of one run touch, either before the other. */
function touches(left: TextRun, right: TextRun): boolean {
    return (
        left.run === right.run &&
        (left.start + TextSequence.length(left) === right.start ||
            right.start + TextSequence.length(right) === left.start)
    );
}

/** Decide whether text is one character as a person reads it. */
function isCharacter(text: string): boolean {
    const [first, second] = GRAPHEMES.segment(text);

    return first !== undefined && second === undefined;
}

/** A piece's entry in the run index. */
interface RunEntry {
    /** The chunk holding the piece. */
    readonly row: Identifier<"chunk">;
    /** The piece's run. */
    readonly run: string;
    /** The piece's first offset in its run. */
    readonly start: number;
}

/** Report whether a run index row has the run entry fields. */
function isRunEntry(entry: Record<string, unknown>): entry is Record<string, unknown> & RunEntry {
    return (
        typeof entry["row"] === "string" &&
        typeof entry["run"] === "string" &&
        typeof entry["start"] === "number"
    );
}

/** Read a run index row as a run entry. */
function readRunEntry(entry: Record<string, unknown>): RunEntry {
    if (!isRunEntry(entry)) {
        throw new TypeError("run index entry is invalid");
    }

    return entry;
}

/** The elements of one run an edit inserts: from its start to before its end. */
interface Segment {
    /** The offset of the first inserted element in the run. */
    readonly start: number;
    /** The offset after the last inserted element in the run. */
    readonly end: number;
}

/** A chunk an edit writes: as read, null for a new chunk, and as written. */
interface ChunkChange {
    /** The chunk as read, null for a new chunk. */
    readonly before: Chunk | null;
    /** The written chunk, null for a chunk the text no longer needs. */
    readonly after: Chunk | null;
}

/** Read a text field's chunks in position order, within positions when given. */
async function readChunks(
    context: MethodCall,
    parent: Parent,
    within: { readonly from: string; readonly to: string } | undefined,
): Promise<Chunk[]> {
    const rows = await context.read(textChunkTable).findMany({
        where: {
            ...parent,
            ...(within === undefined ? {} : { position: { gte: within.from, lte: within.to } }),
        },
    });

    return orderChunks(rows);
}

/** Start the runs some edits insert into, refusing a run of another writer or text. */
async function startRuns(
    context: MethodCall,
    parent: Parent,
    edits: readonly TextEdit[],
): Promise<RecordImage<typeof textRunTable>[]> {
    // list the runs the edits insert into
    const runs = [...new Set(edits.flatMap((edit) => ("insert" in edit ? [edit.run] : [])))];
    if (runs.length === 0) {
        return [];
    }

    // refuse a run of the text that another writer started
    const subject = present(context.caller.subject, "the writer of a text run");
    const writer = Subject.key(Subject.object(subject));
    const known = await context
        .read(textRunTable)
        .findMany({ where: { ...parent, run: { in: runs } } });
    const taken = known.find((row) => row.writer !== writer);
    if (taken !== undefined) {
        throw ObjectError.of(
            "RUN_INVALID",
            `run '${taken.run}' is invalid: another writer started it`,
        );
    }

    // start the others
    const started = new Set(known.map((row) => row.run));

    return runs
        .filter((run) => !started.has(run))
        .map((run) =>
            Table.complete(textRunTable, {
                id: Identifier.create("run", context.environment),
                ...parent,
                run,
                writer,
                createdAt: context.now,
            }),
        );
}

/** Read the contiguous chunks containing the elements some edits refer to. */
async function readTouched(
    context: MethodCall,
    parent: Parent,
    edits: readonly TextEdit[],
): Promise<Chunk[]> {
    // seek the edited elements and the first chunk in parallel when inserting at the start
    const { named, inserted, isAtStart } = editedElements(edits);
    const [entries, first] = await Promise.all([
        seekEntries(context, parent, named, inserted),
        isAtStart ? readFirst(context, parent) : [],
    ]);
    const ids = holders(entries, named, inserted, parent.field);
    const missing = ids.filter((id) => !first.some((row) => row.id === id));

    // read the remaining chunks holding those runs
    const rows =
        missing.length === 0
            ? []
            : await context
                  .read(textChunkTable)
                  .findMany({ where: { ...parent, id: { in: missing } } });
    const found = orderChunks([...rows, ...first]);

    // take one chunk as it is, else read every chunk from the first touched to the last
    const [from] = found;
    const to = found.at(-1);

    return found.length <= 1 || from === undefined || to === undefined
        ? found
        : readChunks(context, parent, { from: from.position, to: to.position });
}

/** Read the latest run entry at or before each element and each inserted segment's end. */
async function seekEntries(
    view: Pick<Snapshot, "read">,
    parent: Parent,
    named: readonly TextElement[],
    inserted: ReadonlyMap<string, Segment>,
): Promise<RunEntry[]> {
    // seek each segment's end, covering the element right before it
    const seeks = new Map<string, TextElement>();
    for (const [run, segment] of inserted) {
        seeks.set(run, { run, offset: segment.end - 1 });
    }
    for (const element of named) {
        const segment = inserted.get(element.run);
        if (segment === undefined || element.offset !== segment.start - 1) {
            seeks.set(`${element.run} ${element.offset}`, element);
        }
    }

    // return early when no elements need seeking
    const targets = [...seeks.values()];
    if (targets.length === 0) {
        return [];
    }

    // seek a single element with limit 1, or batch multiple elements in one query
    const [single] = targets;
    const rows =
        targets.length === 1 && single !== undefined
            ? await view.read(runEntry).findMany({
                  where: {
                      parentId: parent.parent.id,
                      field: parent.field,
                      run: single.run,
                      start: { lte: single.offset },
                  },
                  orderBy: { start: "desc" },
                  limit: 1,
              })
            : await view.read(runEntry).findMany({
                  where: {
                      parentId: parent.parent.id,
                      field: parent.field,
                      OR: targets.map((element) => ({
                          run: element.run,
                          start: { lte: element.offset },
                      })),
                  },
              });

    return rows.map((row) => readRunEntry(row));
}

/** Choose the chunks holding some elements. */
function holders(
    entries: readonly RunEntry[],
    named: readonly TextElement[],
    inserted: ReadonlyMap<string, Segment>,
    field: string,
): Identifier<"chunk">[] {
    // take the piece holding each element
    const latest = (run: string, offset: number) =>
        entries
            .filter((entry) => entry.run === run && entry.start <= offset)
            .reduce<RunEntry | undefined>(
                (best, entry) => (best === undefined || entry.start > best.start ? entry : best),
                undefined,
            );
    const held = named.map((element) => {
        const holder = latest(element.run, element.offset);
        if (holder === undefined) {
            throw ObjectError.of(
                "ELEMENT_INVALID",
                `element '${element.run}' at offset ${element.offset} is invalid: missing chunk`,
            );
        }

        return holder.row;
    });

    // refuse repeated elements and take each continued run's end
    const ends = [...inserted].flatMap(([run, segment]) => {
        // refuse an entry of the run inside the inserted segment
        const repeated = entries.find(
            (entry) =>
                entry.run === run && entry.start >= segment.start && entry.start < segment.end,
        );
        if (repeated !== undefined) {
            throw ObjectError.of(
                "RUN_INVALID",
                `run '${run}' is invalid: '${field}' already has its elements from ${segment.start}`,
            );
        }
        const end = segment.start === 0 ? undefined : latest(run, segment.start - 1);

        return end === undefined ? [] : [end.row];
    });

    return [...new Set([...held, ...ends])];
}

/** Collect the elements some edits refer to, without inserted runs, and any start insertion. */
function editedElements(edits: readonly TextEdit[]): {
    readonly named: TextElement[];
    readonly inserted: Map<string, Segment>;
    readonly isAtStart: boolean;
} {
    // walk the edits in order
    const inserted = new Map<string, Segment>();
    const named: TextElement[] = [];
    let isAtStart = false;
    for (const edit of edits) {
        // collect the elements of runs inserted before
        const elements = TextSequence.elements(edit);
        named.push(
            ...elements.filter((element) => {
                const segment = inserted.get(element.run);

                return segment === undefined || element.offset < segment.start;
            }),
        );

        // remember the inserted run, and an edit at the text's start
        isAtStart ||= TextSequence.isAtStart(edit);
        if ("insert" in edit) {
            const start = edit.start;
            const length = TextChange.inserted(edit);
            const before = inserted.get(edit.run);
            inserted.set(edit.run, {
                start: Math.min(before?.start ?? start, start),
                end: Math.max(before?.end ?? 0, start + length),
            });
        }
    }

    return { named, inserted, isAtStart };
}

/** Read a text field's first chunk, none for an empty field. */
async function readFirst(context: MethodCall, parent: Parent): Promise<Chunk[]> {
    return context
        .read(textChunkTable)
        .findMany({ where: { ...parent }, orderBy: { position: "asc" }, limit: 1 });
}

/** Apply edits to a text, collecting the edits inverting them in reverse order. */
function applyEdits(
    rows: readonly Chunk[],
    edits: readonly TextEdit[],
    field: string,
    allowed: TextSchema,
): { readonly sequence: TextSequence; readonly inverse: TextEdit[] } {
    // start from the text before
    let sequence = joinChunks(rows);
    const inverses: TextEdit[][] = [];
    for (const edit of edits) {
        // refuse repeated elements and gaps in a run
        if ("insert" in edit && sequence.isRepeating(edit)) {
            throw ObjectError.of(
                "RUN_INVALID",
                `run '${edit.run}' is invalid: '${field}' already has its elements from ${edit.start}`,
            );
        } else if ("insert" in edit && !sequence.isContinuing(edit)) {
            throw ObjectError.of(
                "RUN_INVALID",
                `run '${edit.run}' is invalid: continues at ${edit.start}, inside an element`,
            );
        }

        // check, invert and apply the edit
        try {
            allowed.require(edit);
            inverses.unshift(TextSequence.inverse(edit, sequence));
            sequence = sequence.apply(edit);
        } catch (error) {
            if (error instanceof RangeError) {
                throw ObjectError.of("TEXT_EDIT_INVALID", error.message);
            }
            throw error;
        }
    }

    return { sequence, inverse: inverses.flat() };
}

/** Issue a count of mark orders for one text field from its counter, returning the first. */
async function issueOrders(context: MethodCall, parent: Parent, count: number): Promise<number> {
    // count within the field
    const key = {
        scope: parent.scope,
        packageId: parent.parent.packageId,
        type: parent.parent.type,
        within: `${parent.parent.id}/${parent.field}`,
    };
    const [before] = await context.read(counter).findMany({ where: key });
    const first = (before?.last ?? 0) + 1;
    await context.write({
        table: counter,
        before: before ?? null,
        after: { ...key, last: first + count - 1 },
    });

    return first;
}

/** Recount a field's reference nodes, such as mentions, from the changed chunks. */
async function recount(
    context: MethodCall,
    parent: Parent,
    chunks: readonly ChunkChange[],
    allowed: TextSchema,
): Promise<{ readonly before: TextNodeRow | null; readonly after: TextNodeRow | null }[]> {
    // add each node the changed chunks hold now, and take away each they held before
    const deltas = new Map<
        string,
        {
            readonly type: string;
            readonly key: string;
            readonly value: JsonValue;
            readonly delta: number;
        }
    >();
    const count = (runs: readonly TextRun[], sign: number) => {
        for (const run of runs) {
            if ("node" in run && allowed.nodes.get(run.node.type)?.isReferencing === true) {
                const key = canonicalize(run.node.value);
                const name = `${run.node.type}\n${key}`;
                const known = deltas.get(name) ?? {
                    type: run.node.type,
                    key,
                    value: run.node.value,
                    delta: 0,
                };
                deltas.set(name, { ...known, delta: known.delta + sign });
            }
        }
    };
    for (const { before, after } of chunks) {
        count(before?.runs ?? [], -1);
        count(after?.runs ?? [], 1);
    }
    const changed = [...deltas.values()].filter(({ delta }) => delta !== 0);
    if (changed.length === 0) {
        return [];
    }

    // read the field's rows of those nodes
    const known = await context.read(textNodeTable).findMany({
        where: {
            parent: parent.parent,
            field: parent.field,
            key: { in: changed.map(({ key }) => key) },
        },
    });

    // write each count, and delete a node the field no longer holds
    return changed.map(({ type, key, value, delta }) => {
        // add the change to the field's count
        const before = known.find((row) => row.type === type && row.key === key) ?? null;
        const total = (before?.count ?? 0) + delta;
        if (total < 0) {
            throw new TypeError(`${type} node of field '${parent.field}' counts below zero`);
        }
        const after =
            total === 0
                ? null
                : before === null
                  ? Table.complete(textNodeTable, {
                        ...parent,
                        id: Identifier.create("node", context.environment),
                        type,
                        key,
                        value,
                        count: total,
                    })
                  : { ...before, count: total };

        return { before, after };
    });
}

/** Assemble a text's sequence from its chunks in position order, with their marks. */
function joinChunks(rows: readonly Pick<Chunk, "position" | "runs" | "marks">[]): TextSequence {
    const ordered = orderChunks(rows);

    return new TextSequence(
        ordered.flatMap((row) => row.runs),
        ordered.flatMap((row) => row.marks),
    );
}

/** Read the schema of an owner's text field. */
function textSchema(owner: ObjectType, field: string): TextSchema {
    const allowed = owner.fields[field]?.textSchema;
    if (allowed === undefined) {
        throw new TypeError(`object '${owner.name}' has no text field '${field}'`);
    }

    return allowed;
}

/** Cut an edited text back into chunk rows. */
async function recut(
    context: MethodCall,
    parent: Parent,
    rows: readonly Chunk[],
    edited: TextSequence,
): Promise<ChunkChange[]> {
    // lay the edited text out in the rows' sections
    const sections = TextRope.layout(
        edited,
        rows.slice(1).map((row) => chunkStart(row)),
    );
    const laid: ChunkChange[] = [];
    for (const [index, section] of sections.entries()) {
        // take an existing chunk's first group
        const current = rows[index];
        const [first, ...rest] = section;
        if (current !== undefined) {
            laid.push({
                before: current,
                after: { ...current, ...chunkColumns(first) },
            });
        }

        // place new chunks between this one and the next
        const groups = current === undefined ? [first, ...rest] : rest;
        let before = current?.position;
        const isLast = index + 1 >= rows.length && !context.isPredicted;
        let after: string | undefined;
        if (groups.length > 0) {
            after = isLast
                ? await nextPosition(context, parent, current?.position)
                : rows[index + 1]?.position;
        }
        for (const group of groups) {
            before = FractionalIndex.between(before, after);
            const created = Table.complete(textChunkTable, {
                ...parent,
                id: Identifier.create("chunk", context.environment),
                position: before,
                ...chunkColumns(group),
            });
            laid.push({ before: null, after: created });
        }
    }

    // remove chunks with no section, such as after a move joins two
    const removed = rows.slice(sections.length).map((row) => ({ before: row, after: null }));

    // return the new, changed and removed chunks
    return [
        ...laid.filter(
            ({ before, after }) =>
                before === null ||
                after === null ||
                !JsonValue.equals(before.runs, after.runs) ||
                !JsonValue.equals(before.marks, after.marks),
        ),
        ...removed,
    ];
}

/** Read the position of the chunk after one, absent after the last. */
async function nextPosition(
    context: MethodCall,
    parent: Parent,
    position: string | undefined,
): Promise<string | undefined> {
    // take the first chunk after the position
    if (position === undefined) {
        return undefined;
    }
    const [after] = await context.read(textChunkTable).findMany({
        where: { ...parent, position: { gt: position } },
        orderBy: { position: "asc" },
        limit: 1,
    });

    return after?.position;
}

/** Order chunks by position, comparing bytes. */
function orderChunks<Row extends Pick<Chunk, "position">>(rows: readonly Row[]): Row[] {
    return rows.toSorted((left, right) => (left.position < right.position ? -1 : 1));
}

/** Read the stored columns of a chunk's sequence. */
function chunkColumns(sequence: TextSequence): Pick<Chunk, "runs" | "marks" | "text"> {
    return { runs: [...sequence.runs], marks: [...sequence.marks], text: sequence.text() };
}

/** Read the element a chunk starts at. */
function chunkStart(row: Chunk): TextElement {
    const first = present(row.runs[0], `the first run of chunk ${row.id}`);

    return { run: first.run, offset: first.start };
}
