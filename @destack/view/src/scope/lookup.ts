import { ObjectFile, type ObjectRow, type ObjectType, ScopePath } from "@destack/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import { canonicalize, type JsonObject, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { abortable } from "@destack/environment";
import { scopeOf } from "./query.ts";
import {
    type Accessor,
    createMemo,
    createProjection,
    createRoot,
    createSignal,
    getOwner,
    onCleanup,
    type Owner,
    runWithOwner,
    untrack,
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

    // read the object anew only when the reference points elsewhere, nothing without one
    const target = createMemo(reference, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });
    const held = createMemo(() => {
        const given = target();

        return given === undefined ? () => undefined : lookup.hold(given);
    });

    // follow the object once for all the caller's reads
    return createMemo(() => held()());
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

    // read each object anew only when the references point elsewhere
    const targets = createMemo(references, {
        equals: (one, other) =>
            one.length === other.length &&
            one.every((each, index) => ObjectReference.isSame(each, other[index])),
    });
    const held = createMemo(() => targets().map((reference) => lookup.hold(reference)));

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
    /** The objects of the last read, by id, which the next read reuses for unchanged rows. */
    readonly #objects = new Map<string, LookupObject>();
    /** The count of changes of each held object, which its reads follow for it alone. */
    readonly #versions: Record<string, number>;
    /** The owner the group started under, which owns the reads of its objects. */
    readonly #owner: Owner | null = getOwner();
    /** The read of each held object, which all its readers share, and what ends it. */
    readonly #reads = new Map<
        string,
        { readonly read: Accessor<LookupObject | undefined>; readonly dispose: () => void }
    >();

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

            return follow(mount, type, held, signal, (object) => this.#share(object));
        });

        // count the changes of each object, reading the objects shown before to find them
        const shown = new Map<string, LookupObject>();
        this.#versions = createProjection<Record<string, number>>((draft) => {
            // count an object that is new, changed or gone since the last read
            const { objects } = this.#read();
            for (const id of new Set([...shown.keys(), ...objects.keys()])) {
                const object = objects.get(id);
                if (object !== shown.get(id)) {
                    draft[id] = (draft[id] ?? 0) + 1;
                }

                // forget a gone object
                if (object === undefined) {
                    shown.delete(id);
                }
                // note the object shown now
                else {
                    shown.set(id, object);
                }
            }
        }, {});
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

    /** Release an object for a reader, leaving the query after the last at the next object held. */
    release(id: string): void {
        // leave the query as it is, since a new reader may ask for the object in a later flush
        const count = (this.#holds.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#holds.set(id, count);
        } else {
            this.#holds.delete(id);
            this.#objects.delete(id);
            this.#reads.get(id)?.dispose();
            this.#reads.delete(id);
        }
    }

    /** Find a held object as its type presents it, undefined when missing to the reader. */
    find(id: string): LookupObject | undefined {
        // read it through the read its readers share, starting it for the first
        const found = this.#reads.get(id);
        if (found !== undefined) {
            return found.read();
        }
        const started = runWithOwner(this.#owner, () =>
            createRoot((dispose) => {
                // follow the object's own changes, then read it from the latest read
                const read = createMemo(() => {
                    void this.#versions[id];

                    return untrack(this.#read).objects.get(id);
                });

                return { read, dispose };
            }),
        );
        this.#reads.set(id, started);

        return started.read();
    }

    /** Reuse the last read's object for an unchanged row, so readers follow only changes. */
    #share(object: LookupObject): LookupObject {
        // compare the row with the last read's, by its canonical JSON
        const last = this.#objects.get(object.row.id);
        const isSame =
            last !== undefined &&
            last.type === object.type &&
            canonicalize(last.row) === canonicalize(object.row);
        const next = isSame ? last : object;
        this.#objects.set(object.row.id, next);

        return next;
    }
}

/** One read of a group's objects. */
interface LookupRead {
    /** The objects found, by id, empty where the replica has no such type. */
    readonly objects: ReadonlyMap<string, LookupObject>;
}

/** Follow the objects of a type and scope by id until the signal aborts. */
async function* follow(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    ids: readonly string[],
    signal: AbortSignal,
    share: (object: LookupObject) => LookupObject,
): AsyncGenerator<LookupRead> {
    // take the scope's replica and the type
    const { replica, type } = await openType(mount, reference, signal);

    // find nothing of a type the replica lacks, or without ids
    if (type === undefined || ids.length === 0) {
        yield { objects: new Map() };
    }
    // follow the objects live by id
    else {
        const where = { id: { in: [...ids] } };
        const live = replica.$collection(type).findMany({ where, with: type.extended }).subscribe();
        try {
            for await (const found of Subscription.values(live, signal)) {
                const objects = found.map((row) => share({ type, row: objectRow(row) }));
                yield { objects: new Map(objects.map((object) => [object.row.id, object])) };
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
