import { type ObjectType, type TextBuffer, TextChange } from "@destack/object";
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
    // open the field on the replica of the object's scope for the component's lifetime,
    //  in the browser alone, as a live document has no plain value to send from the server
    const replica = useReplica(object, options);
    const actions = useActions();
    const opened = createMemo(
        async () => {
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
        },
        { ssrSource: "client" },
    );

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
