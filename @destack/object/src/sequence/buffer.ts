import type { Call } from "@destack/sync";
import { Observable } from "../client/observable.ts";
import { Submission } from "../client/submission.ts";
import { TextChange } from "./edit.ts";
import { TextRope } from "./rope.ts";
import type { TextSchema } from "./schema.ts";
import { TextTransaction, type TextWriter } from "./transaction.ts";

/** A text that an editor reads and edits: a live text field, or one in memory. */
export interface TextBuffer {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** Aborts with the error once the text takes no more edits. */
    readonly end: AbortSignal;
    /** Read the text with the latest local edit. */
    readonly read: () => TextRope;
    /** Yield the text now and again after each change, local or remote, until aborted. */
    readonly watch: (signal: AbortSignal) => AsyncIterable<TextRope>;
    /** Run edits as one transaction, sending the calls that store them. */
    readonly edit: (
        build: (transaction: TextTransaction) => void,
        send?: (calls: readonly Call[]) => Submission<void>,
    ) => Submission<void>;
    /** Send calls as one mutation, such as this text's beside another's. */
    readonly send: (calls: readonly Call[]) => Submission<void>;
    /** Replace the whole text with a new value as one change. */
    readonly replace: (value: string) => Submission<void>;
}

/** A text in memory, such as a test's or a scenario's, with edits applied at once. */
export class LocalTextBuffer implements TextBuffer {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** Never aborts: memory takes every edit. */
    readonly end = new AbortController().signal;
    /** The text. */
    readonly #rope = new Observable(new TextRope());
    /** Where it types. */
    #writer: TextWriter;

    /** Create an empty text of a schema, typing into a run. */
    constructor(schema: TextSchema, run = "local") {
        this.schema = schema;
        this.#writer = { run, offset: 0, marks: 0 };
    }

    /** Read the text. */
    read(): TextRope {
        return this.#rope.value;
    }

    /** Yield the text now and again after each edit, until aborted. */
    watch(signal: AbortSignal): AsyncGenerator<TextRope> {
        return this.#rope.watch(signal);
    }

    /** Run edits as one transaction, applied at once, without calls of its own. */
    edit(
        build: (transaction: TextTransaction) => void,
        send: (calls: readonly Call[]) => Submission<void> = (calls) => this.send(calls),
    ): Submission<void> {
        // build the edits where it types, then apply them
        const transaction = new TextTransaction(this.#rope.value, this.#writer);
        build(transaction);
        this.#writer = transaction.writer;
        this.#rope.set(transaction.rope);

        return send([]);
    }

    /** Send no calls, refusing any, which need an object's text. */
    send(calls: readonly Call[]): Submission<void> {
        if (calls.length > 0) {
            throw new TypeError("a text in memory has no calls to send");
        }

        return new Submission(Promise.resolve(), Promise.resolve());
    }

    /** Replace the whole text with a new value. */
    replace(value: string): Submission<void> {
        const change = TextChange.between(this.#rope.value.read().text(), value);

        return this.edit((transaction) => transaction.change(change));
    }
}
