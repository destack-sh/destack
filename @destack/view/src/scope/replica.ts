import type { ObjectType } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import { useMount } from "../page/context.ts";
import { type Accessor, createMemo, onCleanup } from "../solid/reactive.ts";
import { type ScopeOptions, scopeOf } from "./query.ts";

/** A replica as a hook follows it, boxed since a memo of a promise would await it. */
export interface ReplicaState {
    /** The replica once it is open. */
    readonly replica: Promise<ObjectReplica>;
}

/** Follow the replica of an object type's scope, opening a scope outside the view's context. */
export function useReplica(object: ObjectType, options: ScopeOptions): Accessor<ReplicaState> {
    const mounted = useMount();

    return createMemo(() => {
        // stop opening once the scope changes, the component goes or the mount ends
        const mount = mounted();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const signal = AbortSignal.any([stopping.signal, mount.signal]);

        // refuse a replica without the type, as a failed open for an open one too
        const held = (replica: ObjectReplica) => {
            if (!replica.$objects.some((type) => type.same(object))) {
                throw new TypeError(`the replica has no object ${object.name}`);
            }

            return replica;
        };

        // take the open replica of the scope, else open it, observing a refused open each reader takes
        const scope = scopeOf(mount.context, object, options);
        const open = mount.clients().get(scope);
        const replica =
            open === undefined
                ? mount.open(scope, signal).then(held)
                : Promise.resolve(open).then(held);
        replica.catch(() => undefined);

        return { replica };
    });
}
