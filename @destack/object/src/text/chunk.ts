import { principal } from "@destack/access";
import { trace } from "@destack/telemetry";
import { ObjectReference, Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { type RecordImage, type SelectRecord, Table } from "@destack/db";
import type { RowChange, Snapshot } from "@destack/db/database";
import { schema, canonicalize, Identifier, JsonValue, present } from "@destack/schema";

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
    TextSpan,
    TextValue,
} from "../sequence/index.ts";
import { counter } from "../trait/numbered.ts";
import { textChunkRuns, textChunkTable, textNodeTable } from "./table.ts";

export { TEXT_READ } from "./policy.ts";

/** Segments text into the characters a person reads. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One chunk of a text. */
type Chunk = RecordImage<typeof textChunkTable>;

/** Who started one run in a chunk and when. */
type ChunkWriter = Chunk["writers"][string];

/** One node a text field holds, with how many times it holds it. */
type TextNodeRow = RecordImage<typeof textNodeTable>;

/** The stored columns of a link row read when syncing derived text links. */
const STORED_LINK = schema.looseObject({
    kind: schema.string(),
    target: Subject,
});

/** The kinds of the links texts make. */
const TEXT_KINDS = ["mention", "embed"] as const;

/** The object a link is from, whose text made it. */
const LINK_PARENT = schema.looseObject({
    parent: ObjectReference,
});

/** The input of an edit: the text field and its edits in order. */
const EDIT_INPUT = schema.looseObject({
    field: schema.string(),
    edits: schema.array(TextEdit),
});

/** The identifier of a text chunk row. */
const CHUNK_ID = schema.identifier("chunk");

/** The input of a replacement: the text field, its whole new text, and the run of new elements. */
const REPLACE_INPUT = schema.looseObject({
    field: schema.string(),
    text: schema.array(TextSpan),
    run: schema.string(),
});

/** The input of a splice. */
const SPLICE_INPUT = schema.looseObject({
    field: schema.string(),
    find: schema.array(TextSpan).exactOptional(),
    text: schema.array(TextSpan),
    run: schema.string(),
});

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

/** The edits of one text that turn its references to an object into another's. */
export interface TextRetarget {
    /** The type of the text's owner. */
    readonly type: ObjectType;
    /** The owner. */
    readonly id: string;
    /** The owner's text field. */
    readonly field: string;
    /** The edits. */
    readonly edits: readonly TextEdit[];
}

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
        // read the field's chunks and check every element in memory
        const parent: Parent = {
            scope: owner.scope,
            parent: owner,
            field,
        };
        const rows =
            elements.length === 0
                ? []
                : await view.read(textChunkTable).findMany({ where: { ...parent } });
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

    /** Assemble a created owner's texts from its written chunks. */
    fromChanges(
        owner: ObjectType,
        scope: string,
        id: string,
        changes: readonly RowChange[],
    ): Record<string, TextSpan[]> {
        // take the latest chunk image for each chunk written for this owner
        const packageId = owner.policy.definition.packageId;
        const byId = new Map<string, Chunk>();
        for (const change of changes) {
            if (change.table !== textChunkTable) {
                continue;
            }
            const row = change.after ?? change.before;
            if (
                row === null ||
                row["scope"] !== scope ||
                row["parentPackageId"] !== packageId ||
                row["parentType"] !== owner.name ||
                row["parentId"] !== id
            ) {
                continue;
            }
            const chunkId = CHUNK_ID.parse(row["id"]);
            if (change.after === null) {
                byId.delete(chunkId);
            } else {
                byId.set(chunkId, Table.record(textChunkTable, change.after));
            }
        }

        return Chunk.text(owner, [...byId.values()]);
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

    /** Report whether a row is a link a text made, which follows its mentions and embeds. */
    isTextLink(type: ObjectType, row: Readonly<Record<string, unknown>>): boolean {
        const isLink = type.package.id === import.meta.destack.package.id && type.name === "link";

        return isLink && TEXT_KINDS.some((each) => each === row["kind"]);
    },

    /** List the edits that turn mentions and embeds of an object into another's, by text. */
    async retarget(
        context: MethodCall,
        from: ObjectReference,
        to: ObjectReference,
    ): Promise<TextRetarget[]> {
        // find the owners of texts with the object, by the links their texts made
        const link = context.type({ packageId: import.meta.destack.package.id, type: "link" });
        const rows =
            link === undefined
                ? []
                : await context.read(link.table).findMany({
                      where: {
                          scope: context.scope,
                          target: { id: from.id },
                          kind: { in: [...TEXT_KINDS] },
                      },
                  });
        const parents = rows.map((row) => LINK_PARENT.parse(row).parent);
        const owners = new Map(parents.map((parent) => [ObjectReference.key(parent), parent]));

        // replace the node in each text of an owner
        const retargets: TextRetarget[] = [];
        for (const owner of owners.values()) {
            const type = context.type(owner);
            for (const field of type?.text ?? []) {
                const view = context.transaction.view();
                const { runs } = await Chunk.sequence(view, context.scope, owner, field);
                const edits = runs.flatMap((run) => retargetRun(run, from, to));
                if (type !== undefined && edits.length > 0) {
                    retargets.push({ type, id: owner.id, field, edits });
                }
            }
        }

        return retargets;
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
        // read the edits
        const { field, edits } = EDIT_INPUT.parse(context.input);
        const call = targeted(context);

        // log their field and count on the call
        trace.getSpan(context.environment.telemetry.context.active())?.setAttributes({
            "destack.object.field": field,
            "destack.text.edits": edits.length,
        });

        return await revise(call, await Chunk.apply(call, call.id, field, edits));
    },

    /** Replace one text field by its whole new text as the fewest edits, answering their undo. */
    async replace(context: MethodCall): Promise<Undo> {
        // read the current text
        const { field, text, run } = REPLACE_INPUT.parse(context.input);
        const call = targeted(context);
        trace.getSpan(context.environment.telemetry.context.active())?.setAttributes({
            "destack.object.field": field,
        });
        const parent = {
            scope: call.scope,
            parent: call.object.reference(call.scope, call.id),
            field,
        };
        const current = joinChunks(await readChunks(call, parent));

        // refuse to drop an embedded object, which a splice removes by its passage
        const kept = new Set(embedded(text).map((object) => ObjectReference.key(object)));
        const dropped = embedded(current.spans(textSchema(call.object, field))).find(
            (object) => !kept.has(ObjectReference.key(object)),
        );
        if (dropped !== undefined) {
            throw ObjectError.of(
                "TEXT_EDIT_INVALID",
                `text of '${field}' is invalid: leaves out the embedded ${dropped.type} '${dropped.id}', which only 'splice' removes`,
            );
        }

        return await revise(
            call,
            await writeSpans(call, call.id, field, text, current, run, false),
        );
    },

    /** Replace a text field's passage by spans, else append them. */
    async splice(context: MethodCall): Promise<Undo> {
        // read the current text
        const { field, find, text, run } = SPLICE_INPUT.parse(context.input);
        const call = targeted(context);
        trace.getSpan(context.environment.telemetry.context.active())?.setAttributes({
            "destack.object.field": field,
        });
        const parent = {
            scope: call.scope,
            parent: call.object.reference(call.scope, call.id),
            field,
        };
        const current = joinChunks(await readChunks(call, parent));

        // splice the spans in
        const edits = current.splice(find, text, textSchema(call.object, field), run);
        const undo = edits.length === 0 ? [] : await Chunk.apply(call, call.id, field, edits);

        return await revise(call, undo);
    },

    /** Apply edits to one text field of an owner, answering the edits that undo them. */
    async apply(
        context: MethodCall,
        id: string,
        field: string,
        edits: readonly TextEdit[],
        options?: { readonly isEmpty?: boolean },
    ): Promise<TextEdit[]> {
        // read the touched chunks and the order counter
        const owner = context.object;
        const parent: Parent = {
            scope: context.scope,
            parent: owner.reference(context.scope, id),
            field,
        };
        const marked = edits.filter((edit) => "mark" in edit && edit.mark.order === null).length;
        const [{ chunks: loaded, touched, nextAfter }, first] = await Promise.all([
            loadTouched(context, parent, edits, field, options?.isEmpty === true),
            !context.isPredicted && marked > 0 ? issueOrders(context, parent, marked) : undefined,
        ]);

        // resolve run writers from loaded chunks
        const writers = resolveWriters(context, loaded, edits);

        // order new marks at the home, a prediction leaving them last until it does,
        //  and keep the order of a mark the edit anchors again
        let issued = 0;
        const ordered = edits.map((edit): TextEdit => {
            if (!("mark" in edit) || edit.mark.order !== null) {
                return edit;
            }
            const order = first === undefined ? null : first + issued;
            issued += 1;

            return { mark: { ...edit.mark, order } };
        });

        // apply each edit
        const allowed = textSchema(owner, field);
        const { sequence, inverse } = applyEdits(touched, ordered, field, allowed);

        // cut the text back into chunks
        const chunks = await recut(context, parent, touched, sequence, writers, nextAfter);

        // count the field's nodes and sync their links at the home only
        const nodes = context.isPredicted ? [] : await recount(context, parent, chunks, allowed);
        const links = await syncLinks(context, parent, nodes);

        // write the changed chunks, node counts and derived links
        await context.write(
            ...chunks.map(({ before, after }) => ({ table: textChunkTable, before, after })),
            ...nodes.map(({ before, after }) => ({ table: textNodeTable, before, after })),
            ...links,
        );

        return inverse;
    },

    /** Write a created object's first text in a field into a run of the object and field. */
    async start(
        context: MethodCall,
        id: string,
        field: string,
        spans: readonly TextSpan[],
    ): Promise<void> {
        await writeSpans(context, id, field, spans, new TextSequence(), `${id}.${field}`, true);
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

/** A call on one object, whose target it loaded. */
type TargetedCall = MethodCall<{ readonly table: Table }, unknown, string, SelectRecord<Table>>;

/** Narrow a text method's call to its object, refusing one without it. */
function targeted(context: MethodCall): TargetedCall {
    // refuse a call without its object
    if (!context.isTargeted()) {
        throw new TypeError(`text edit of ${context.object.name} is invalid: untargeted`);
    }

    return context;
}

/** Stamp the owner's next revision when edits changed its text, answering their undo. */
async function revise(context: TargetedCall, inverse: TextEdit[]): Promise<Undo> {
    // stamp the revision, time and author
    if (inverse.length > 0) {
        await context.touch();
    }

    return { inverse };
}

/** Write spans over a text as the edits turning it into them, answering their undo. */
async function writeSpans(
    context: MethodCall,
    id: string,
    field: string,
    spans: readonly TextSpan[],
    current: TextSequence,
    run: string,
    isEmpty: boolean,
): Promise<TextEdit[]> {
    // build the edits into the run, and apply them, writing nothing for an unchanged text
    const edits = current.replace(spans, textSchema(context.object, field), run);

    return edits.length === 0 ? [] : await Chunk.apply(context, id, field, edits, { isEmpty });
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

/** Read the chunks an edit touches. */
async function loadTouched(
    context: MethodCall,
    parent: Parent,
    edits: readonly TextEdit[],
    field: string,
    isEmpty: boolean,
): Promise<{
    readonly chunks: Chunk[];
    readonly touched: Chunk[];
    readonly nextAfter: () => Promise<string | undefined>;
}> {
    // skip reading for a brand new text field
    if (isEmpty) {
        return { chunks: [], touched: [], nextAfter: async () => undefined };
    }

    // scan every chunk after earlier chunk writes
    if (context.transaction.changes.writes([textChunkTable]) > 0) {
        const allChunks = await readChunks(context, parent);
        const { touched, nextAfter } = selectTouched(allChunks, edits, field);

        return { chunks: allChunks, touched, nextAfter: async () => nextAfter };
    }

    // locate the chunks the edits touch
    const { named, inserted, isAtStart } = editedElements(edits);
    const runIds = [...new Set([...named.map((element) => element.run), ...inserted.keys()])];
    const [entries, firstChunk] = await Promise.all([
        runIds.length === 0
            ? []
            : context.read(textChunkRuns).findMany({
                  where: {
                      scope: parent.scope,
                      parentPackageId: parent.parent.packageId,
                      parentType: parent.parent.type,
                      parentId: parent.parent.id,
                      field: parent.field,
                      run: { in: runIds },
                  },
              }),
        isAtStart
            ? context
                  .read(textChunkTable)
                  .findFirst({ where: { ...parent }, orderBy: { position: "asc" } })
            : undefined,
    ]);
    const chunkIds = [...new Set(entries.map((entry) => CHUNK_ID.parse(entry.row)))];
    const missingIds =
        firstChunk === undefined ? chunkIds : chunkIds.filter((rowId) => rowId !== firstChunk.id);
    const fetched =
        missingIds.length === 0
            ? []
            : await context.read(textChunkTable).findMany({ where: { id: { in: missingIds } } });
    const matched = orderChunks(firstChunk === undefined ? fetched : [firstChunk, ...fetched]);
    const { touched } = selectTouched(matched, edits, field);

    // load any intermediate chunks when edits span more than one chunk
    let contiguous = touched;
    let loaded = matched;
    if (touched.length > 1) {
        const first = present(touched[0], "the first touched chunk");
        const last = present(touched.at(-1), "the last touched chunk");
        const between = await context.read(textChunkTable).findMany({
            where: {
                ...parent,
                position: { gt: first.position, lt: last.position },
            },
        });
        if (between.length > 0) {
            const byId = new Map<string, Chunk>();
            for (const chunk of touched) {
                byId.set(chunk.id, chunk);
            }
            for (const chunk of between) {
                byId.set(chunk.id, chunk);
            }
            contiguous = orderChunks([...byId.values()]);
            loaded = [...matched, ...between];
        }
    }

    // defer reading the next chunk until a recut
    const lastTouched = contiguous.at(-1);
    const nextAfter = async (): Promise<string | undefined> => {
        const after = await context.read(textChunkTable).findFirst({
            where:
                lastTouched === undefined
                    ? { ...parent }
                    : { ...parent, position: { gt: lastTouched.position } },
            orderBy: { position: "asc" },
        });

        return after?.position;
    };

    return { chunks: loaded, touched: contiguous, nextAfter };
}

/** Read a text field's chunks in position order. */
async function readChunks(context: MethodCall, parent: Parent): Promise<Chunk[]> {
    const rows = await context.read(textChunkTable).findMany({ where: { ...parent } });

    return orderChunks(rows);
}

/** Collect existing run writers from loaded chunks and register runs inserted by edits. */
function resolveWriters(
    context: MethodCall,
    chunks: readonly Chunk[],
    edits: readonly TextEdit[],
): Map<string, ChunkWriter> {
    // gather all existing writers across the field's chunks
    const writers = new Map<string, ChunkWriter>();
    for (const chunk of chunks) {
        for (const [run, info] of Object.entries(chunk.writers)) {
            if (!writers.has(run)) {
                writers.set(run, info);
            }
        }
    }
    if (context.isPredicted && context.caller.subject === undefined) {
        return writers;
    }

    // refuse any inserted run started by another writer, and record new runs
    const runs = new Set(edits.flatMap((edit) => ("insert" in edit ? [edit.run] : [])));
    if (runs.size === 0) {
        return writers;
    }
    const subject = present(context.caller.subject, "the writer of a text run");
    const writer = Subject.key(Subject.object(subject));
    for (const run of runs) {
        const existing = writers.get(run);
        if (existing === undefined) {
            writers.set(run, { writer, createdAt: context.now });
        } else if (existing.writer !== writer) {
            throw ObjectError.of(
                "RUN_INVALID",
                `run '${run}' is invalid: another writer started it`,
            );
        }
    }

    return writers;
}

/** Select the touched chunk slice and the position of the chunk after it. */
function selectTouched(
    allChunks: readonly Chunk[],
    edits: readonly TextEdit[],
    field: string,
): { readonly touched: Chunk[]; readonly nextAfter: string | undefined } {
    // build in-memory run entries from the field's chunks and validate edited targets
    const { named, inserted, isAtStart } = editedElements(edits);
    const entries: RunEntry[] = [];
    for (const chunk of allChunks) {
        for (const piece of chunk.runs) {
            entries.push({ row: chunk.id, run: piece.run, start: piece.start });
        }
    }
    const ids = new Set(holders(entries, named, inserted, field));
    if (isAtStart && allChunks[0] !== undefined) {
        ids.add(allChunks[0].id);
    }
    if (ids.size === 0) {
        return { touched: [], nextAfter: allChunks[0]?.position };
    }

    // take the contiguous range from the first touched chunk to the last
    let firstIndex = -1;
    let lastIndex = -1;
    for (let index = 0; index < allChunks.length; index++) {
        const chunk = allChunks[index];
        if (chunk !== undefined && ids.has(chunk.id)) {
            if (firstIndex === -1) {
                firstIndex = index;
            }
            lastIndex = index;
        }
    }

    return {
        touched: allChunks.slice(firstIndex, lastIndex + 1),
        nextAfter: allChunks[lastIndex + 1]?.position,
    };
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

    // write each count in order
    const counts: { readonly before: TextNodeRow | null; readonly after: TextNodeRow | null }[] =
        [];
    for (const { type, key, value, delta } of changed) {
        // add the change to the field's count
        const before = known.find((row) => row.type === type && row.key === key) ?? null;
        const total = (before?.count ?? 0) + delta;
        if (total < 0) {
            throw new TypeError(`${type} node of field '${parent.field}' counts below zero`);
        }

        // delete, create or update the node's row
        const after =
            total === 0
                ? null
                : before === null
                  ? Table.complete(textNodeTable, {
                        ...parent,
                        id: await context.deriveId("node"),
                        type,
                        key,
                        value,
                        count: total,
                    })
                  : { ...before, count: total };
        counts.push({ before, after });
    }

    return counts;
}

/** Replace a run's mention or embed of an object with another's, nothing for any other run. */
function retargetRun(run: TextRun, from: ObjectReference, to: ObjectReference): TextEdit[] {
    // leave text and nodes of other objects
    const linked = "node" in run ? linkTarget(run.node.type, run.node.value) : undefined;
    if (!("node" in run) || linked === undefined || linked.target.id !== from.id) {
        return [];
    }

    // change the object alone, keeping what an embed shows of it
    const value = schema.jsonObject().parse(run.node.value);
    const changed =
        linked.kind === "mention"
            ? { ...value, id: to.id }
            : { ...value, object: { ...linked.target, id: to.id } };

    return [{ set: { run: run.run, offset: run.start }, node: { ...run.node, value: changed } }];
}

/** List the objects a text embeds. */
function embedded(spans: readonly TextSpan[]): ObjectReference[] {
    return spans.flatMap((span) => {
        // read the object of an embed alone
        const link = "node" in span ? linkTarget(span.node.type, span.node.value) : undefined;

        return link?.kind === "embed" ? [link.target] : [];
    });
}

/** Map a referencing text node to its link kind and the object it links to. */
function linkTarget(
    type: string,
    value: JsonValue,
): { readonly kind: "mention" | "embed"; readonly target: ObjectReference } | undefined {
    // map object mentions to links, leaving principal mentions in text_node only
    if (type === "mention") {
        const parsed = Subject.safeParse(value);
        if (!parsed.success) {
            return undefined;
        }
        const subject = parsed.data;
        const isPrincipal = Object.values(principal).some((kind) => kind.is(subject));
        if (isPrincipal || subject.relation !== undefined || Subject.isWildcard(subject)) {
            return undefined;
        }

        return { kind: "mention", target: Subject.object(subject) };
    }
    // map embeds to links targeting the embedded object
    else if (type === "embed") {
        const parsed = TextValue.embed.safeParse(value);

        return parsed.success ? { kind: "embed", target: parsed.data.object } : undefined;
    }
    // ignore non-link referencing node types
    else {
        return undefined;
    }
}

/** Maintain derived mention and embed link rows when a parent's total count crosses zero. */
async function syncLinks(
    context: MethodCall,
    parent: Parent,
    nodes: readonly { readonly before: TextNodeRow | null; readonly after: TextNodeRow | null }[],
): Promise<RowChange[]> {
    // skip predictions, edits without referencing node changes, and stores not serving link
    if (context.isPredicted || nodes.length === 0) {
        return [];
    }
    const linkType = context.type({ packageId: import.meta.destack.package.id, type: "link" });
    if (linkType === undefined) {
        return [];
    }
    const linkTable = linkType.table;

    // collect the affected (kind, target) pairs from the changed text_node rows
    const affected = new Map<
        string,
        {
            readonly kind: "mention" | "embed";
            readonly target: ObjectReference;
            readonly delta: number;
        }
    >();
    for (const { before, after } of nodes) {
        const row = after ?? before;
        if (row === null) {
            continue;
        }
        const linked = linkTarget(row.type, row.value);
        if (linked === undefined) {
            continue;
        }
        const targetKey = `${linked.kind}\n${canonicalize(linked.target)}`;
        const delta = (after?.count ?? 0) - (before?.count ?? 0);
        const existing = affected.get(targetKey);
        affected.set(targetKey, { ...linked, delta: (existing?.delta ?? 0) + delta });
    }
    if (affected.size === 0) {
        return [];
    }

    // read the parent's stored text_node rows and its links from text across all fields and views
    const [storedNodes, storedLinks] = await Promise.all([
        context.read(textNodeTable).findMany({
            where: { parent: parent.parent },
        }),
        context.read(linkTable).findMany({
            where: { parent: parent.parent, kind: { in: [...TEXT_KINDS] } },
        }),
    ]);

    // sum the parent's current total for each affected (kind, target) across all fields and views
    const totals = new Map<string, number>();
    for (const row of storedNodes) {
        const linked = linkTarget(row.type, row.value);
        if (linked === undefined) {
            continue;
        }
        const targetKey = `${linked.kind}\n${canonicalize(linked.target)}`;
        if (affected.has(targetKey)) {
            totals.set(targetKey, (totals.get(targetKey) ?? 0) + row.count);
        }
    }

    // index existing links by (kind, target) for constant-time lookup
    const existingLinks = new Map<string, (typeof storedLinks)[number]>();
    for (const row of storedLinks) {
        const parsed = STORED_LINK.parse(row);
        existingLinks.set(`${parsed.kind}\n${canonicalize(parsed.target)}`, row);
    }

    // insert a link when the total rises above zero, and delete it when the total drops to zero
    const changes: RowChange[] = [];
    for (const [targetKey, { kind, target, delta }] of affected) {
        const nextTotal = (totals.get(targetKey) ?? 0) + delta;
        const current = existingLinks.get(targetKey) ?? null;
        // create the derived link once the total becomes positive
        if (nextTotal > 0 && current === null) {
            const after = Table.complete(linkTable, {
                id: await context.deriveId(linkType.identity),
                scope: parent.scope,
                parent: parent.parent,
                kind,
                target: Subject.object(target),
                createdAt: context.now,
                updatedAt: context.now,
            });
            changes.push({ table: linkTable, before: null, after });
        }
        // delete the derived link once the total reaches zero
        else if (nextTotal <= 0 && current !== null) {
            changes.push({ table: linkTable, before: current, after: null });
        }
    }

    return changes;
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
    writers: ReadonlyMap<string, ChunkWriter>,
    nextAfter: () => Promise<string | undefined>,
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
                after: { ...current, ...chunkColumns(first, writers) },
            });
        }

        // place new chunks between this one and the next
        const groups = current === undefined ? [first, ...rest] : rest;
        if (groups.length > 0) {
            let before = current?.position;
            const after = index + 1 >= rows.length ? await nextAfter() : rows[index + 1]?.position;
            for (const group of groups) {
                before = FractionalIndex.between(before, after);
                const created = Table.complete(textChunkTable, {
                    ...parent,
                    id: await context.deriveId("chunk"),
                    position: before,
                    ...chunkColumns(group, writers),
                });
                laid.push({ before: null, after: created });
            }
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
                !JsonValue.equals(before.marks, after.marks) ||
                !JsonValue.equals(before.writers, after.writers),
        ),
        ...removed,
    ];
}

/** Order chunks by position, comparing bytes. */
function orderChunks<Row extends Pick<Chunk, "position">>(rows: readonly Row[]): Row[] {
    return rows.toSorted((left, right) => (left.position < right.position ? -1 : 1));
}

/** Read the stored columns of a chunk's sequence, keeping writers for runs present in the chunk. */
function chunkColumns(
    sequence: TextSequence,
    writers: ReadonlyMap<string, ChunkWriter>,
): Pick<Chunk, "runs" | "marks" | "writers" | "text"> {
    // keep only writer entries for runs present in this chunk
    const chunkWriters: Record<string, ChunkWriter> = {};
    for (const piece of sequence.runs) {
        if (!Object.hasOwn(chunkWriters, piece.run)) {
            const writer = writers.get(piece.run);
            if (writer !== undefined) {
                chunkWriters[piece.run] = writer;
            }
        }
    }

    return {
        runs: [...sequence.runs],
        marks: [...sequence.marks],
        writers: chunkWriters,
        text: sequence.text(),
    };
}

/** Read the element a chunk starts at. */
function chunkStart(row: Chunk): TextElement {
    const first = present(row.runs[0], `the first run of chunk ${row.id}`);

    return { run: first.run, offset: first.start };
}
