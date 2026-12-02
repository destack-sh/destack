import type { ObjectType } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";
import { type JsonObject, present, schema } from "@destack/schema";
import { type ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { isServer } from "../solid/component.ts";
import { readOnce } from "./query.ts";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    getOwner,
    onCleanup,
    type Owner,
    runWithOwner,
    type Setter,
} from "../solid/reactive.ts";

/** An object a view shows by reference: waiting, found, missing to the reader, or failed. */
export type LookupState =
    | { readonly status: "waiting" }
    | { readonly status: "found"; readonly type: ObjectType; readonly row: JsonObject }
    | { readonly status: "missing" }
    | { readonly status: "failed"; readonly error: unknown };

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

    /** Hold an object by its reference until the current scope ends, following its state. */
    hold(reference: ObjectReference): Accessor<LookupState> {
        // read it once on the server, whose render waits for the read and sends the row on
        if (isServer) {
            const key = ObjectTypeReference.key(reference);
            const read = createMemo(async (): Promise<SentState> => {
                // send the row alone, keeping its type for the rerender
                const state = await readObject(this.mount, reference);
                if (state.status !== "found") {
                    return state;
                }
                this.#types.set(key, state.type);

                return { status: "found", row: state.row };
            });

            return () => {
                // join the sent row with its kept type
                const state = read();
                const type = this.#types.get(key);

                return state.status === "found"
                    ? { ...state, type: present(type, `the read type '${key}'`) }
                    : state;
            };
        }

        // follow the object with the others of its type and scope
        const group = this.#group(reference);
        group.hold(reference.id);
        onCleanup(() => group.release(reference.id));

        return () => group.state(reference.id);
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
export function useObject(reference: Accessor<ObjectReference>): Accessor<LookupState> {
    // read the view's lookup
    const lookup = useContext(ObjectLookupContext);
    if (lookup === null) {
        throw new TypeError("an object lookup needs a mounted view around it");
    }

    // hold the object anew only when the reference changes
    const held = createMemo(() => lookup.hold(reference()));

    return () => held()();
}

/** The objects of one type in one scope a view shows, followed as one query. */
class LookupGroup {
    /** How many readers hold each key. */
    readonly #holds = new Map<string, number>();
    /** Set the held objects' identifiers. */
    readonly #setIds: Setter<readonly string[]>;
    /** The latest read: the identifiers it asked for and what it found, none before the first. */
    readonly #read: Accessor<LookupRead | undefined>;

    /** Follow the objects of a type and scope through a mount's replicas. */
    constructor(mount: ViewMount, type: ObjectTypeReference & { readonly scope: string }) {
        // start with no objects held and nothing read
        const [ids, setIds] = createSignal<readonly string[]>([], { ownedWrite: true });
        const [read, setRead] = createSignal<LookupRead | undefined>(undefined, {
            ownedWrite: true,
        });
        this.#setIds = setIds;
        this.#read = read;

        // read the held objects anew whenever they change, until the view ends
        createEffect(ids, (held) => {
            // stop the read with the next one or the view, keeping its failure until then
            const stopping = new AbortController();
            const signal = AbortSignal.any([stopping.signal, mount.signal]);
            follow(mount, type, held, signal, setRead).catch((error: unknown) => {
                if (!signal.aborted) {
                    setRead({ ids: new Set(held), rows: new Map(), error });
                }
            });

            return () => stopping.abort();
        });
    }

    /** Hold an object for a reader, adding it to the query for the first. */
    hold(id: string): void {
        // count the reader, adding the object for the first
        const count = this.#holds.get(id) ?? 0;
        this.#holds.set(id, count + 1);
        if (count === 0) {
            this.#setIds([...this.#holds.keys()]);
        }
    }

    /** Release an object for a reader, dropping it from the query after the last. */
    release(id: string): void {
        const count = (this.#holds.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#holds.set(id, count);
        } else {
            this.#holds.delete(id);
            this.#setIds([...this.#holds.keys()]);
        }
    }

    /** Read an object's state: found, missing or failed once a read asked for it, else waiting. */
    state(id: string): LookupState {
        const read = this.#read();
        const row = read?.rows.get(id);

        // waiting for a read that asks for it
        if (read === undefined || !read.ids.has(id)) {
            return { status: "waiting" };
        }
        // failed with its read
        else if (read.error !== undefined) {
            return { status: "failed", error: read.error };
        }
        // found as its type presents it
        else if (row !== undefined && read.type !== undefined) {
            return { status: "found", type: read.type, row };
        }
        // missing to the reader
        else {
            return { status: "missing" };
        }
    }
}

/** An object's state as a server render sends it on: its row without its type. */
type SentState =
    | Exclude<LookupState, { readonly status: "found" }>
    | { readonly status: "found"; readonly row: JsonObject };

/** One read of a group's objects: what it asked for, the type, what it found, and any failure. */
interface LookupRead {
    /** The identifiers it asked for. */
    readonly ids: ReadonlySet<string>;
    /** The type the replica holds, none where it holds no such type. */
    readonly type?: ObjectType;
    /** The objects found, by id. */
    readonly rows: ReadonlyMap<string, JsonObject>;
    /** The failure, none on success. */
    readonly error?: unknown;
}

/** Follow the objects of a type and scope by id until the signal aborts. */
async function follow(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    ids: readonly string[],
    signal: AbortSignal,
    found: (read: LookupRead) => void,
): Promise<void> {
    // take the scope's replica and the type
    const { replica, type } = await openType(mount, reference, signal);
    const asked = new Set(ids);

    // find nothing of a type the replica lacks, or without ids
    if (type === undefined || ids.length === 0) {
        found({ ids: asked, rows: new Map() });
    }
    // follow the objects live by id
    else {
        const where = { id: { in: [...ids] } };
        const live = replica.$collection(type).findMany({ where }).subscribe();
        try {
            for await (const rows of live.watch(signal)) {
                const byId = new Map(rows.map((row) => [schema.string().parse(row["id"]), row]));
                found({ ids: asked, type, rows: byId });
            }
        } finally {
            await live.close();
        }
    }
}

/** Read an object once by its reference, as a server render shows it. */
async function readObject(mount: ViewMount, reference: ObjectReference): Promise<LookupState> {
    // take the scope's replica and the type, missing where the replica holds no such type
    const { replica, type } = await openType(mount, reference, mount.signal);
    if (type === undefined) {
        return { status: "missing" };
    }

    // read it once the replica has it, failing in place as the client's lookup does
    try {
        const query = replica.$collection(type).findMany({ where: { id: { in: [reference.id] } } });
        const [row] = await readOnce(query, mount.context.view, mount.signal);

        return row === undefined ? { status: "missing" } : { status: "found", type, row };
    } catch (error) {
        return { status: "failed", error };
    }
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
    const type = replica.$objects.find(
        (each) => ObjectTypeReference.key(each.typeReference) === key,
    );

    return { replica, type };
}
