import { ObjectFile, type ObjectRow, type ObjectType, ScopePath } from "@destack/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import { type JsonObject, schema } from "@destack/schema";
import { type ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { abortable } from "@destack/environment";
import { scopeOf } from "./query.ts";
import {
    type Accessor,
    createMemo,
    createSignal,
    getOwner,
    onCleanup,
    type Owner,
    runWithOwner,
} from "../solid/reactive.ts";

/** An object a view shows by reference, as its type presents it. */
export interface LookupObject {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object's row. */
    readonly row: ObjectRow;
}

/** The objects a mounted view shows, read live in one query per type and scope. */
export class ObjectLookup {
    /** The mount whose replicas read the objects. */
    readonly mount: ViewMount;

    /** The followed objects of each type and scope, by their key. */
    readonly #groups = new Map<string, LookupGroup>();
    /** The owner the queries live under, as long as the view. */
    readonly #owner: Owner | null;

    /** Read objects through a mount's replicas, under the current owner. */
    constructor(mount: ViewMount) {
        this.mount = mount;
        this.#owner = getOwner();
    }

    /** Write the address of an object's file below the page's origin, to show it from. */
    address(reference: ObjectReference, field: string): string {
        const path = ScopePath.package(reference.scope, reference.packageId);

        return ObjectFile.address(this.mount.origin(path).url, reference, field);
    }

    /** Hold an object by reference until the scope ends: pending, then undefined when missing. */
    hold(reference: ObjectReference): Accessor<LookupObject | undefined> {
        // follow the object with the others of its type and scope
        const group = this.#group(reference);
        group.hold(reference.id);
        onCleanup(() => group.release(reference.id));

        return () => group.find(reference.id);
    }

    /** Reference the object a path's text addresses by its id, key or number. */
    async resolve(type: ObjectType, text: string, signal: AbortSignal): Promise<ObjectReference> {
        // take an identifier as it is
        const scope = scopeOf(this.mount.context, type, {});
        if (type.identifies(text)) {
            return type.reference(scope, text);
        }

        // read the rows a key names in the type's scope of the view
        const { replica, type: replicaType } = await openType(
            this.mount,
            { ...type.typeReference, scope },
            signal,
        );
        const found =
            replicaType === undefined
                ? []
                : await abortable(
                      replica
                          .$collection(replicaType)
                          .findMany({ where: replicaType.match(scope, text), limit: 1 }),
                      signal,
                  );

        // fail loudly on a text no object holds
        const [row] = found;
        if (row === undefined) {
            throw ViewError.of("OBJECT_NOT_FOUND", `${type.name} '${text}' not found`);
        }

        return type.reference(scope, schema.string().parse(row["id"]));
    }

    /** Take the group of a type and scope, creating it under the view's owner. */
    #group(type: ObjectTypeReference & { readonly scope: string }): LookupGroup {
        // reuse the group of the same type and scope
        const key = JSON.stringify([type.packageId, type.type, type.scope]);
        const group =
            this.#groups.get(key) ??
            runWithOwner(this.#owner, () => new LookupGroup(this.mount, type));
        this.#groups.set(key, group);

        return group;
    }
}

/** Follow an object by its reference, read in one query with the view's others of its type. */
export function useObject(
    reference: Accessor<ObjectReference | undefined>,
): Accessor<LookupObject | undefined> {
    // read the view's lookup
    const lookup = useContext(ObjectLookupContext);
    if (lookup === null) {
        throw new TypeError("an object lookup needs a mounted view around it");
    }

    // read the object anew only when the reference changes, nothing without one
    const held = createMemo(() => {
        const given = reference();

        return given === undefined ? () => undefined : lookup.hold(given);
    });

    return () => held()();
}

/** Follow objects by their references, the found ones in order, read with the view's others. */
export function useObjects(
    references: Accessor<readonly ObjectReference[]>,
): Accessor<readonly LookupObject[]> {
    // read the view's lookup
    const lookup = useContext(ObjectLookupContext);
    if (lookup === null) {
        throw new TypeError("an object lookup needs a mounted view around it");
    }

    // hold each object anew only when the references change
    const held = createMemo(() => references().map((reference) => lookup.hold(reference)));

    return () => held().flatMap((read) => read() ?? []);
}

/** The objects of one type in one scope a view shows, followed as one query. */
class LookupGroup {
    /** How many readers hold each key. */
    readonly #holds = new Map<string, number>();
    /** Count a change of the held objects, which the query follows once per flush. */
    readonly #change: () => void;
    /** The latest read of the held objects, pending until the first and throwing a failed one. */
    readonly #read: Accessor<LookupRead>;

    /** Follow the objects of a type and scope through a mount's replicas. */
    constructor(mount: ViewMount, type: ObjectTypeReference & { readonly scope: string }) {
        // read the held objects once per flush of changes, the same ones in another order as before
        const [changes, setChanges] = createSignal(0, { ownedWrite: true });
        this.#change = () => setChanges((count) => count + 1);
        const ids = createMemo(
            (): readonly string[] => {
                changes();

                return [...this.#holds.keys()];
            },
            { equals: isSameIds },
        );

        // follow the held objects anew whenever they change, until the view ends
        this.#read = createMemo(() => {
            // stop the read with the next one or the view
            const held = ids();
            const stopping = new AbortController();
            onCleanup(() => stopping.abort());
            const signal = AbortSignal.any([stopping.signal, mount.signal]);

            return follow(mount, type, held, signal);
        });
    }

    /** Hold an object for a reader, adding it to the query for the first. */
    hold(id: string): void {
        // count the reader, adding the object for the first
        const count = this.#holds.get(id) ?? 0;
        this.#holds.set(id, count + 1);
        if (count === 0) {
            this.#change();
        }
    }

    /** Release an object for a reader, dropping it from the query after the last. */
    release(id: string): void {
        const count = (this.#holds.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#holds.set(id, count);
        } else {
            this.#holds.delete(id);
            this.#change();
        }
    }

    /** Find a held object as its type presents it, undefined when missing to the reader. */
    find(id: string): LookupObject | undefined {
        const { type, rows } = this.#read();
        const row = rows.get(id);

        return row === undefined || type === undefined ? undefined : { type, row };
    }
}

/** One read of a group's objects: the type and what it found. */
interface LookupRead {
    /** The type the replica holds, none where it holds no such type. */
    readonly type?: ObjectType;
    /** The objects found, by id. */
    readonly rows: ReadonlyMap<string, ObjectRow>;
}

/** Follow the objects of a type and scope by id until the signal aborts. */
async function* follow(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    ids: readonly string[],
    signal: AbortSignal,
): AsyncGenerator<LookupRead> {
    // take the scope's replica and the type
    const { replica, type } = await openType(mount, reference, signal);

    // find nothing of a type the replica lacks, or without ids
    if (type === undefined || ids.length === 0) {
        yield { rows: new Map() };
    }
    // follow the objects live by id
    else {
        const where = { id: { in: [...ids] } };
        const live = replica.$collection(type).findMany({ where, with: type.extended }).subscribe();
        try {
            for await (const found of Subscription.values(live, signal)) {
                const rows = found.map((row) => objectRow(row));
                const byId = new Map(rows.map((row) => [row.id, row]));
                yield { type, rows: byId };
            }
        } finally {
            await live.close();
        }
    }
}

/** Read a stored row's id and scope, which every stored object has. */
function objectRow(row: JsonObject): ObjectRow {
    return {
        ...row,
        id: schema.string().parse(row["id"]),
        scope: schema.string().parse(row["scope"]),
    };
}

/** Take a scope's replica, opening it outside the view's context, and its type, none it lacks. */
async function openType(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    signal: AbortSignal,
): Promise<{ readonly replica: ObjectReplica; readonly type: ObjectType | undefined }> {
    // take the open replica, else open it, then find the type among its own
    const replica =
        mount.clients().get(reference.scope) ?? (await mount.open(reference.scope, signal));
    const key = ObjectTypeReference.key(reference);
    const type = replica.$objects.value.find(
        (each) => ObjectTypeReference.key(each.typeReference) === key,
    );

    return { replica, type };
}

/** Report whether two lists hold the same identifiers, in any order. */
function isSameIds(one: readonly string[], other: readonly string[]): boolean {
    const others = new Set(other);

    return one.length === other.length && one.every((id) => others.has(id));
}
