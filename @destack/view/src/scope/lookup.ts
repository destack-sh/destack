import { ObjectFile, type ObjectRow, type ObjectType, ScopePath } from "@destack/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import { type JsonObject, present, schema } from "@destack/schema";
import { type ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { isServer } from "../solid/component.ts";
import { readOnce, scopeOf, startOnRead } from "./query.ts";
import {
    type Accessor,
    createMemo,
    createSignal,
    getOwner,
    onCleanup,
    untrack,
    type Owner,
    runWithOwner,
    type Setter,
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
    /** The types a server render's reads found, by key, which its rerenders take the rows with. */
    readonly #types = new Map<string, ObjectType>();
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
        // read it once on the server, whose render waits for the read and sends the row on
        if (isServer) {
            const key = ObjectTypeReference.key(reference);
            const read = createMemo(async (): Promise<ObjectRow | undefined> => {
                // send the row alone, keeping its type for the rerender
                const found = await readObject(this.mount, reference);
                if (found !== undefined) {
                    this.#types.set(key, found.type);
                }

                return found?.row;
            });

            return () => {
                // join the sent row with its kept type
                const row = read();

                return row === undefined
                    ? undefined
                    : { type: present(this.#types.get(key), `the read type '${key}'`), row };
            };
        }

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
                : await readOnce(
                      replica
                          .$collection(replicaType)
                          .findMany({ where: replicaType.match(scope, text), limit: 1 }),
                      this.mount.context.view,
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

/** The objects of one type in one scope a view shows, followed as one query. */
class LookupGroup {
    /** How many readers hold each key. */
    readonly #holds = new Map<string, number>();
    /** The queried objects' identifiers. */
    readonly #ids: Accessor<readonly string[]>;
    /** Set the queried objects' identifiers. */
    readonly #setIds: Setter<readonly string[]>;
    /** Whether a query of the held objects waits for the flush to end. */
    #isQuerying = false;
    /** The latest read of the held objects, pending until the first and throwing a failed one. */
    readonly #read: Accessor<LookupRead>;

    /** Follow the objects of a type and scope through a mount's replicas. */
    constructor(mount: ViewMount, type: ObjectTypeReference & { readonly scope: string }) {
        // follow the held objects anew whenever they change, until the view ends
        const [ids, setIds] = createSignal<readonly string[]>([], { ownedWrite: true });
        this.#ids = ids;
        this.#setIds = setIds;
        this.#read = createMemo(() => {
            // stop the read with the next one or the view
            const held = ids();
            const stopping = new AbortController();
            onCleanup(() => stopping.abort());
            const signal = AbortSignal.any([stopping.signal, mount.signal]);

            return startOnRead(follow(mount, type, held, signal));
        });
    }

    /** Hold an object for a reader, adding it to the query for the first. */
    hold(id: string): void {
        // count the reader, adding the object for the first
        const count = this.#holds.get(id) ?? 0;
        this.#holds.set(id, count + 1);
        if (count === 0) {
            this.#query();
        }
    }

    /** Release an object for a reader, dropping it from the query after the last. */
    release(id: string): void {
        const count = (this.#holds.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#holds.set(id, count);
        } else {
            this.#holds.delete(id);
            this.#query();
        }
    }

    /** Query the held objects once the flush ends, which may release and hold the same ones. */
    #query(): void {
        // query once per flush, and only for a change in the held objects
        if (this.#isQuerying) {
            return;
        }
        this.#isQuerying = true;
        queueMicrotask(() => {
            // compare the held objects with the queried ones
            this.#isQuerying = false;
            const held = [...this.#holds.keys()];
            const queried = untrack(this.#ids);
            const isSame =
                held.length === queried.length && held.every((id, index) => id === queried[index]);

            // query anew for a change
            if (!isSame) {
                this.#setIds(held);
            }
        });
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

/** Read an object once by its reference, as a server render shows it, undefined when missing. */
async function readObject(
    mount: ViewMount,
    reference: ObjectReference,
): Promise<LookupObject | undefined> {
    // take the scope's replica and the type, missing where the replica holds no such type
    const { replica, type } = await openType(mount, reference, mount.signal);
    if (type === undefined) {
        return undefined;
    }

    // read it once the replica has it
    const query = replica
        .$collection(type)
        .findMany({ where: { id: { in: [reference.id] } }, with: type.extended });
    const [row] = await readOnce(query, mount.context.view, mount.signal);

    return row === undefined ? undefined : { type, row: objectRow(row) };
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
