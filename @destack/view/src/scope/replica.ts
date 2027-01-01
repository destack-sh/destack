import type { ObjectType, RelationGraph } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import type { ObjectTypeReference } from "@destack/sync";
import { useMount, type ViewMount } from "../page/context.ts";
import { type Accessor, createMemo, NotReadyError, onCleanup } from "../solid/reactive.ts";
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

        // open the scope's replica with the types, refusing a scope the page cannot open
        const references = types.map((each) => each.typeReference);
        const replica = refusing(() => scoped()).then(
            async (scope) => await openTypes(mount, scope, references, signal),
        );

        // observe a refused open for each reader
        replica.catch(() => undefined);

        return { replica };
    });
}

/** Follow the relations of a type, as the replica that reads its objects has them. */
export function useObjectRelations(object: Accessor<ObjectType>): Accessor<RelationGraph> {
    const mounted = useMount();
    const replica = createMemo(
        () => {
            // take the open replica that has the type
            const mount = mounted();
            const type = object();
            const open = [...mount.clients().values()].find(({ $objects: objects }) =>
                objects.value.some((each) => each.table === type.table),
            );
            if (open !== undefined) {
                return open;
            }

            // open the type of another app in its scope
            const stopping = new AbortController();
            onCleanup(() => stopping.abort());
            const signal = AbortSignal.any([stopping.signal, mount.signal]);

            return openTypes(mount, scopeOf(mount.context, type, {}), [type.typeReference], signal);
        },
        { lazy: true },
    );

    return () => replica().$relations;
}

/** Read a value at once, passing a pending read to Solid and any other failure as a rejection. */
function refusing<Value>(read: () => Value): Promise<Value> {
    try {
        return Promise.resolve(read());
    } catch (error) {
        // suspend the memo on a pending read
        if (error instanceof NotReadyError) {
            throw error;
        }

        return Promise.reject(error);
    }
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
