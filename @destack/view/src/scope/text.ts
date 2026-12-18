import type { LogPosition } from "@destack/db";
import { type ObjectType, type TextBuffer, TextChange, type TextRope } from "@destack/object";
import { TextDocument } from "@destack/object/client";
import { present } from "@destack/schema";
import { useActions } from "../page/action.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";
import type { ScopeOptions } from "./query.ts";
import { useReplica } from "./replica.ts";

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
    const actions = useActions();
    const opened = createMemo(async () => {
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

        return followed;
    });

    // build one buffer per opened document, its edits restoring the editor's selection on undo
    const schema = present(object.field(field)?.textSchema, `text field '${field}'`);

    return createMemo((): TextBuffer => {
        const document = opened();

        return {
            schema,
            read: () => document.rope,
            watch: (signal) => document.watch(signal),
            edit: (build, selection) =>
                actions.undo().select(selection, () => document.edit(build)),
            replace: (value) => {
                // replace the document's text as one change
                const change = TextChange.between(document.rope.read().text(), value);

                return document.edit((transaction) => transaction.change(change));
            },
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
    const refuse = (): never => {
        throw new TypeError(`text field '${field}' at a log position refuses edits`);
    };
    const read = createMemo(async () =>
        TextDocument.read(await replica().replica, object, id, field, { at }),
    );

    return createMemo((): TextBuffer => {
        // answer the text, which never changes
        const rope = read();

        return {
            schema,
            read: () => rope,
            watch: (signal) => watchOnce(rope, signal),
            edit: refuse,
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
