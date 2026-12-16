import { type Backlinks, Subscription } from "@destack/object/client";
import { ObjectReference } from "@destack/sync";
import { useMount, type ViewMount } from "../page/context.ts";
import { type Accessor, createDeferred, createMemo, onCleanup } from "../solid/reactive.ts";

/** Follow the objects that link to or mention an object, pending until the first answer. */
export function useBacklinks(
    reference: Accessor<ObjectReference | undefined>,
): Accessor<Backlinks | undefined> {
    // follow anew only when the reference points elsewhere
    const mounted = useMount();
    const target = createMemo(reference, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });

    return createDeferred(() => {
        // follow none without an object
        const given = target();
        if (given === undefined) {
            return undefined;
        }

        // follow until the object changes, the component goes or the mount ends
        const mount = mounted();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return follow(mount, given, AbortSignal.any([stopping.signal, mount.signal]));
    });
}

/** Follow an object's backlinks on its scope's replica until the signal aborts, then close them. */
async function* follow(
    mount: ViewMount,
    target: ObjectReference,
    signal: AbortSignal,
): AsyncGenerator<Backlinks> {
    // take the open replica of the object's scope, else open it
    const replica = mount.clients().get(target.scope) ?? (await mount.open(target.scope, signal));
    const live = replica.$backlinks(target);
    try {
        yield* Subscription.values(live, signal);
    } finally {
        await live.close();
    }
}
