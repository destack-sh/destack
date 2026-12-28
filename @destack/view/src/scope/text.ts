import type { LogPosition } from "@destack/db";
import {
    type ObjectType,
    type TextBlock,
    type TextBuffer,
    type TextRope,
    TextState,
} from "@destack/object";
import { TaskGroup } from "@destack/environment";
import { type Submission, TextDocument } from "@destack/object/client";
import { present } from "@destack/schema";
import type { Call } from "@destack/sync";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
} from "../solid/reactive.ts";
import type { ScopeOptions } from "./query.ts";
import { useReplica } from "./replica.ts";
import { changeOf, useReport } from "./report.ts";

/** Follow one text field of an object in the view's scope that keeps it, a buffer per opening. */
export function useTextField(
    object: ObjectType,
    id: string,
    field: string,
    options: ScopeOptions = {},
): Accessor<TextBuffer> {
    // read the text as it stood at a position, else follow it
    const { at } = options;

    return at === undefined
        ? followText(object, id, field, options)
        : readTextAt(object, id, field, at, options);
}

/** Follow the blocks of a text field of an object, each with the key the text's page gives it. */
export function useTextBlocks(
    object: ObjectType,
    id: string,
    field: string,
    options: ScopeOptions = {},
): Accessor<readonly TextBlock[]> {
    // read the text again after each change
    const text = useTextField(object, id, field, options);
    const [changed, setChanged] = createSignal<unknown>(undefined, {
        ownedWrite: true,
        equals: false,
    });
    createEffect(text, (buffer) => {
        const stopping = new AbortController();
        TaskGroup.detached(stopping.signal).run(async (signal) => {
            for await (const rope of buffer.watch(signal)) {
                setChanged(rope);
            }
        });

        return () => stopping.abort();
    });

    // nest its lines, reusing unchanged blocks
    const state = createMemo(() => ({ buffer: text(), state: new TextState(text()) }));

    return createMemo(() => {
        changed();
        const { buffer, state: read } = state();

        return read.nest(read.read(buffer.read()).lines);
    });
}

/** Follow a text field live, its edits undoable. */
function followText(
    object: ObjectType,
    id: string,
    field: string,
    options: ScopeOptions,
): Accessor<TextBuffer> {
    // open the field on the replica of the object's scope for the component's lifetime,
    //  in the browser alone, as a live document has no plain value to send from the server
    const replica = useReplica(object, options);
    const report = useReport(options);

    return createMemo(async (): Promise<TextBuffer> => {
        // register the close while the memo owns its cleanup, before the replica opens
        const closing = new AbortController();
        onCleanup(() => closing.abort());
        const followed = (await replica().replica).$text(object, id, field);
        if (closing.signal.aborted) {
            await followed.close();
        } else {
            closing.signal.addEventListener("abort", () => void followed.close(), {
                once: true,
            });
        }

        // open the editor on the text the replica has
        await followed.ready;

        // tell the person of each edit that fails
        const reported = (submission: Submission<void>): Submission<void> => {
            report(changeOf(object, "edit"), submission);

            return submission;
        };
        const send = (calls: readonly Call[]) => reported(followed.send(calls));

        return {
            schema: followed.schema,
            end: followed.end,
            read: () => followed.read(),
            watch: (signal) => followed.watch(signal),
            edit: (build, submit = send) => followed.edit(build, submit),
            send,
            replace: (value) => reported(followed.replace(value)),
        };
    });
}

/** Read a text field as it stood at a log position, a buffer refusing edits. */
function readTextAt(
    object: ObjectType,
    id: string,
    field: string,
    at: LogPosition,
    options: ScopeOptions,
): Accessor<TextBuffer> {
    // read the field's chunks once for the component's lifetime
    const replica = useReplica(object, options);
    const schema = present(object.field(field)?.textSchema, `text field '${field}'`);
    const refusal = new TypeError(`text field '${field}' at a log position refuses edits`);
    const refuse = (): never => {
        throw refusal;
    };
    const read = createMemo(async () =>
        TextDocument.read(await replica().replica, object, id, field, { at }),
    );

    return createMemo((): TextBuffer => {
        // answer the text, which never changes
        const rope = read();

        return {
            schema,
            end: AbortSignal.abort(refusal),
            read: () => rope,
            watch: (signal) => watchOnce(rope, signal),
            edit: refuse,
            send: refuse,
            replace: refuse,
        };
    });
}

/** Yield a text once, then wait until aborted. */
async function* watchOnce(rope: TextRope, signal: AbortSignal): AsyncIterable<TextRope> {
    yield rope;
    await new Promise((resolve) => {
        signal.addEventListener("abort", resolve, { once: true });
    });
}
