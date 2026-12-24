import { LogPosition } from "@destack/db";
import { type JsonObject, present, schema, Uuid } from "@destack/schema";
import type { Call } from "@destack/sync";
import type { ObjectType } from "../object/index.ts";
import {
    type TextBuffer,
    TextChange,
    type TextEdit,
    TextMark,
    TextRope,
    TextRun,
    type TextSchema,
    TextSequence,
    TextTransaction,
    type TextWriter,
} from "../sequence/index.ts";
import { ObjectConnectionState } from "../replica/remote.ts";
import { textChunk } from "../text/object.ts";
import type { textChunkTable } from "../text/table.ts";
import { Submission } from "./submission.ts";
import type { Subscription } from "./query.ts";
import type { ObjectReplica } from "./replica.ts";
import { Observable } from "./observable.ts";

/** A chunk row of the replica. */
type TextRow = Pick<typeof textChunkTable.$inferSelect, "runs" | "marks">;

/** A page of a text's chunks from a list call; the cursor is null on the last. */
const CHUNK_PAGE = schema.object({
    /** The chunks. */
    items: schema.array(
        schema.looseObject({
            /** The chunk's pieces. */
            runs: schema.array(TextRun),
            /** The chunk's marks. */
            marks: schema.array(TextMark),
        }),
    ),
    /** Where the next page starts, null after the last. */
    cursor: schema.jsonObject().nullable(),
});

/** One text field of an object as an editor edits it. */
export class TextDocument implements TextBuffer {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** Settles once the device has text, the home answers, or the replica is offline. */
    readonly ready: Promise<void>;
    /** The client editing the text. */
    readonly #client: ObjectReplica;
    /** The object type with the text. */
    readonly #object: ObjectType;
    /** The object's identifier. */
    readonly #id: string;
    /** The text field. */
    readonly #field: string;
    /** Where this document types, on a run renewed after a refusal. */
    #writer: TextWriter;
    /** The subscription to the field's chunks. */
    readonly #query: Subscription<readonly TextRow[]>;
    /** The sequence of each chunk row of the replica, by row. */
    #rows = new Map<TextRow, TextSequence>();
    /** The edit calls the server has not confirmed or refused, in order. */
    #pending: (readonly TextEdit[])[] = [];
    /** The reads of the chunks started so far. */
    #reads = 0;
    /** The latest read whose chunks the text took. */
    #taken = 0;
    /** The text with the pending edits. */
    readonly #rope = new Observable(new TextRope());
    /** Stops following the replica. */
    readonly #stop = new AbortController();
    /** Settles once the document stops following the replica. */
    readonly #following: Promise<void>;

    /** Follow one text field of an object on a client. */
    constructor(client: ObjectReplica, object: ObjectType, id: string, field: string) {
        // require a text field
        if (!object.text.includes(field)) {
            throw new TypeError(`object '${object.name}' has no text field '${field}'`);
        }
        this.schema = present(object.field(field)?.textSchema, `text field '${field}'`);
        this.#client = client;
        this.#object = object;
        this.#id = id;
        this.#field = field;
        this.#writer = { run: Uuid.v7(client.$environment), offset: 0, marks: 0 };

        // follow the field's chunks in position order
        const query = client
            .$collection(textChunk)
            .findMany({
                where: { parent: { type: object.name, id }, field },
                orderBy: { position: "asc" },
            })
            .subscribe();
        this.#query = query;

        // open on the text the device has, else once the home answers or the replica is offline
        const found = Promise.withResolvers<void>();
        const offline = client.$source.connection
            .until((state) => ObjectConnectionState.isOffline(state), this.#stop.signal)
            .catch((error: unknown) => {
                // settle once closed
                if (error !== this.#stop.signal.reason) {
                    throw error;
                }
            });
        const answered = Promise.race([query.ready, offline]).then(async () => this.#refresh());
        this.ready = Promise.race([found.promise, answered]);

        // take every change the replica sees until closed
        this.#following = new Promise((resolve, reject) => {
            let last: readonly TextRow[] | undefined;
            const stop = query.listen({
                next: ({ value: rows }) => {
                    // take changed rows over every read started before them
                    if (rows !== last) {
                        last = rows;
                        this.#taken = this.#reads;
                        this.#rebase(rows);
                    }

                    // open on the first text
                    if (rows.length > 0) {
                        found.resolve();
                    }
                },
                error: reject,
                complete: resolve,
            });

            // end once closed
            this.#stop.signal.addEventListener(
                "abort",
                () => {
                    stop();
                    resolve();
                },
                { once: true },
            );
        });
    }

    /** Read the text as it stands here, with the pending edits. */
    read(): TextRope {
        return this.#rope.value;
    }

    /** Aborts with the error once the text takes no more edits. */
    get end(): AbortSignal {
        return this.#client.$end;
    }

    /** Yield the text now and again after each change, local or from the replica. */
    watch(signal: AbortSignal): AsyncGenerator<TextRope> {
        return this.#rope.watch(signal);
    }

    /** Run edits as one transaction, applied locally, and send the call that stores them. */
    edit(
        build: (transaction: TextTransaction) => void,
        send: (calls: readonly Call[]) => Submission<void> = (calls) => this.send(calls),
    ): Submission<void> {
        // refuse edits the replica no longer takes
        this.end.throwIfAborted();

        // build the edits on this document's run
        const transaction = new TextTransaction(this.read(), this.#writer);
        build(transaction);
        this.#writer = transaction.writer;
        const { edits } = transaction;

        // store nothing for no edits
        if (edits.length === 0) {
            return send([]);
        }

        // apply the edits locally
        this.#pending.push(edits);
        this.#rope.set(transaction.rope);

        // send the call that stores them
        const input = { id: this.#id, field: this.#field, edits };
        const submission = send([this.#object.call("edit", input)]);

        // drop the edits once settled
        const settled = async () => {
            this.#pending = this.#pending.filter((pending) => pending !== edits);
            await this.#refresh();
        };
        void submission.predicted.catch(() => this.#refresh());
        void Promise.resolve(submission).then(settled, async () => {
            this.#renew();
            await settled();
        });

        return submission;
    }

    /** Predict and push calls as one mutation. */
    send(calls: readonly Call[]): Submission<void> {
        // send nothing for no calls
        if (calls.length === 0) {
            return new Submission(Promise.resolve(), Promise.resolve());
        }

        // send one alone, else several in a mutation
        const client = this.#client;
        const [only] = calls;
        const submission: Submission<unknown> =
            calls.length === 1 && only !== undefined
                ? client.$call(client.$type(only.type), only.method, only.input)
                : client.$mutation(async (mutation) => {
                      for (const { type, method, input } of calls) {
                          await mutation.call(client.$type(type), method, input);
                      }
                  });

        return new Submission(
            submission.predicted.then(() => {}),
            Promise.resolve(submission).then(() => {}),
        );
    }

    /** Replace the whole text with a new value as one change. */
    replace(value: string): Submission<void> {
        const change = TextChange.between(this.read().read().text(), value);

        return this.edit((transaction) => transaction.change(change));
    }

    /** Stop following the text. */
    async close(): Promise<void> {
        // stop the follow loop, then the query and the rope
        this.#stop.abort();
        await this.#following;
        await this.#query.close();
        this.#rope.close();
    }

    /** Type into a new run, after the store refused elements of the current one. */
    #renew(): void {
        this.#writer = { run: Uuid.v7(this.#client.$environment), offset: 0, marks: 0 };
    }

    /** Read the replica's chunks, unless a later read finished first or the text closed. */
    async #refresh(): Promise<void> {
        // read nothing once closed, since the replica may close next
        if (this.#stop.signal.aborted) {
            return;
        }
        const read = ++this.#reads;
        const rows = await this.#query.read();
        if (read > this.#taken && !this.#stop.signal.aborted) {
            this.#taken = read;
            this.#rebase(rows);
        }
    }

    /** Take the replica's chunks and apply the pending edits over them. */
    #rebase(rows: readonly TextRow[]): void {
        // read each new row's sequence once
        const known = this.#rows;
        this.#rows = new Map(
            rows.map((row) => [row, known.get(row) ?? TextDocument.sequence(row)]),
        );

        // apply the unsettled edits, skipping an insertion the chunks hold since its prediction landed
        const replica = new TextRope([...this.#rows.values()]);
        this.#rope.set(
            this.#pending
                .flat()
                .reduce(
                    (rope, edit) =>
                        "insert" in edit && rope.isRepeating(edit) ? rope : rope.apply(edit),
                    replica,
                ),
        );
    }

    /** Read a text field at a log position, on a branch, or both. */
    static async read(
        client: Pick<ObjectReplica, "$ask">,
        object: ObjectType,
        id: string,
        field: string,
        view: { readonly at?: LogPosition; readonly branch?: string },
    ): Promise<TextRope> {
        // page through the field's chunks in position order
        const rows: TextRow[] = [];
        let cursor: JsonObject | null = null;
        do {
            const page = CHUNK_PAGE.parse(
                await client.$ask(textChunk, "list", {
                    where: { parent: { type: object.name, id }, field },
                    orderBy: { position: "asc" },
                    ...view,
                    ...(cursor === null ? {} : { cursor }),
                }),
            );
            rows.push(...page.items);
            cursor = page.cursor;
        } while (cursor !== null);

        return new TextRope(rows.map((row) => TextDocument.sequence(row)));
    }

    /** Read a chunk row's sequence. */
    static sequence(row: TextRow): TextSequence {
        return new TextSequence(row.runs, row.marks);
    }
}
