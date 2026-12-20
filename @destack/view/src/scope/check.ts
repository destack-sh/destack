import type { ObjectType } from "@destack/object";
import { Subscription } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";
import { present } from "@destack/schema";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";

/** Follow whether the person holds a permission on an object, over its replica's access rows. */
export function useCheck(
    object: ObjectType,
    reference: Accessor<ObjectReference>,
    permission: string,
): Accessor<boolean> {
    // follow the object's scope, again as the object or clients change
    const mount = useMount();

    return createMemo(() => {
        // stop following once the object or clients change, or the view unmounts
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const target = reference();
        const client = present(
            mount().clients().get(target.scope),
            `the client of scope '${target.scope}'`,
        );

        return (async function* () {
            const live = client.$check(object, target.id, permission);
            try {
                yield* Subscription.values(live, stopping.signal);
            } finally {
                await live.close();
            }
        })();
    });
}
