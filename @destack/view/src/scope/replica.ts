import type { ObjectType } from "@destack/object";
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

/** Follow the replica of an object type's scope, opening a scope outside the view's context. */
export function useReplica(object: ObjectType, options: ScopeOptions): Accessor<ReplicaState> {
    const mounted = useMount();

    // read the scope apart, so a reread of the same scope keeps its replica
    const scoped = createMemo(() => scopeOf(mounted().context, object, options));

    return createMemo(() => {
        // stop opening once the scope changes, the component goes or the mount ends
        const mount = mounted();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const signal = AbortSignal.any([stopping.signal, mount.signal]);

        // open the scope's replica, refusing a scope the page cannot open
        const replica = refusing(() => scoped())
            .then((scope) => openType(mount, { ...object.typeReference, scope }, signal))
            .then((opened) => opened.replica);

        // observe a refused open for each reader
        replica.catch(() => undefined);

        return { replica };
    });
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

/** Take the open replica of a type's scope, else open it, and the type it holds as declared. */
export async function openType(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    signal: AbortSignal,
): Promise<{ readonly replica: ObjectReplica; readonly type: ObjectType }> {
    // take the open replica of the scope, else open it
    const replica =
        mount.clients().get(reference.scope) ?? (await mount.open(reference.scope, signal));

    // declare the type, then its extensions
    const typeReference = { packageId: reference.packageId, type: reference.type };
    await replica.$declare([typeReference]);
    const type = replica.$type(typeReference);
    await replica.$declare(type.extensions.map((extension) => extension.typeReference));

    return { replica, type };
}
