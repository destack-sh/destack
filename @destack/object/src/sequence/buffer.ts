import type { Call } from "@destack/sync";
import { Observable } from "../client/observable.ts";
import { Submission } from "../client/submission.ts";
import type { UndoSelection } from "../client/undo.ts";
import { TextChange } from "./edit.ts";
import { TextRope } from "./rope.ts";
import type { TextSchema } from "./schema.ts";
import { TextTransaction, type TextWriter } from "./transaction.ts";

/** A text that an editor reads and edits: a live text field, or one in memory. */
export interface TextBuffer {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** Read the text with the latest local edit. */
    readonly read: () => TextRope;
    /** Yield the text now and again after each change, local or remote, until aborted. */
    readonly watch: (signal: AbortSignal) => AsyncIterable<TextRope>;
    /** Run edits as one transaction, which undo reverts with its calls to a selection. */
    readonly edit: (
        build: (transaction: TextTransaction) => void,
        selection: UndoSelection,
        calls?: readonly Call[],
    ) => Submission<void>;
    /** Store the text with an edit of another text, absent for a text that stores its own edits. */
    readonly save?: (edit: (calls: readonly Call[]) => Submission<void>) => void;
    /** Replace the whole text with a new value as one change. */
    readonly replace: (value: string) => Submission<void>;
}

/** A text in memory, such as a test's or a scenario's, with edits applied at once. */
export class LocalTextBuffer implements TextBuffer {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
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

    /** Run an action's edits as one transaction, applied at once, without undo or calls. */
    edit(
        build: (transaction: TextTransaction) => void,
        _selection?: UndoSelection,
        calls: readonly Call[] = [],
    ): Submission<void> {
        // refuse calls, which only a stored text sends
        if (calls.length > 0) {
            throw new TypeError("a text in memory cannot send calls with its edits");
        }

        // build the edits where it types, then apply them
        const transaction = new TextTransaction(this.#rope.value, this.#writer);
        build(transaction);
        this.#writer = transaction.writer;
        this.#rope.set(transaction.rope);

        return new Submission(Promise.resolve(), Promise.resolve());
    }

    /** Replace the whole text with a new value. */
    replace(value: string): Submission<void> {
        const change = TextChange.between(this.#rope.value.read().text(), value);

        return this.edit((transaction) => transaction.change(change));
    }
}
