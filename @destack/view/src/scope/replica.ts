import type { ObjectType } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import type { ObjectTypeReference } from "@destack/sync";
import { useMount, type ViewMount } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup, untrack } from "../solid/reactive.ts";
import { type ScopeOptions, scopeOf } from "./query.ts";

/** A replica as a hook follows it, boxed since a memo of a promise would await it. */
export interface ReplicaState {
    /** The replica once it is open. */
    readonly replica: Promise<ObjectReplica>;
}

/** Follow the replica of an object type's scope, declaring it with the other types read there. */
export function useReplica(
    object: ObjectType,
    options: ScopeOptions,
    types: readonly ObjectType[] = [object],
): Accessor<ReplicaState> {
    const mounted = useMount();

    // read the scope apart, so a reread of the same scope keeps its replica
    const scoped = createMemo(() => scopeOf(mounted().context, object, options));

    return createMemo(() => {
        // stop opening once the scope changes, the component goes or the mount ends
        const mount = mounted();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const signal = AbortSignal.any([stopping.signal, mount.signal]);

        // open the scope's replica with the types, once for all clients the page gets later
        const references = types.map((each) => each.typeReference);
        const scope = scoped();
        const replica = untrack(() => openTypes(mount, scope, references, signal));

        // observe a refused open for each reader
        replica.catch(() => undefined);

        return { replica };
    });
}

/** Take the open replica of a scope, else open it, declaring some types and their extensions. */
export async function openTypes(
    mount: ViewMount,
    scope: string,
    references: readonly ObjectTypeReference[],
    signal: AbortSignal,
): Promise<ObjectReplica> {
    // take the open replica of the scope, else open it
    const replica = mount.clients().get(scope) ?? (await mount.open(scope, signal));

    // declare the types, then their extensions when any exist
    if (references.length > 0) {
        await replica.$declare(references);
    }
    const extensions = references.flatMap((reference) =>
        replica.$type(reference).extensions.map((extension) => extension.typeReference),
    );
    if (extensions.length > 0) {
        await replica.$declare(extensions);
    }

    return replica;
}
