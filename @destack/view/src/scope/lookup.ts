import {
    type Choice,
    ObjectConnectionState,
    ObjectFile,
    type ObjectRow,
    type ObjectType,
    ScopePath,
} from "@destack/object";
import { Subscription } from "@destack/object/client";
import { canonicalize, type JsonObject, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { useContext } from "solid-js";
import type { Localization } from "@destack/locale";
import { ViewError } from "../error/error.ts";
import { ActionHost } from "../page/action.ts";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { abortable } from "@destack/environment";
import { scopeOf } from "./query.ts";
import { openType } from "./replica.ts";
import {
    type Accessor,
    createMemo,
    createRoot,
    createSignal,
    getOwner,
    onCleanup,
    type Owner,
    runWithOwner,
} from "../solid/reactive.ts";

/** The query parameter of a file's address with its version, which the store ignores. */
const VERSION_PARAMETER = "v";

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
    /** The principals of the person's spaces, absent until asked or after a failure. */
    #principals: Promise<readonly ObjectReference[]> | undefined;

    /** Read objects through a mount's replicas, under the current owner. */
    constructor(mount: ViewMount) {
        this.mount = mount;
        this.#owner = getOwner();
    }

    /** Read the principals of the person's spaces, asking once per page. */
    async principals(localization: Localization): Promise<readonly Choice[]> {
        // list them once, again after a failure
        //  NOTE #Incomplete: a member who joins later shows after a reload
        const { clients, open } = this.mount;
        const host = { clients: clients(), open };
        this.#principals ??= ActionHost.principals(host).catch((error: unknown) => {
            this.#principals = undefined;
            throw error;
        });

        // title them in the person's language
        return await ActionHost.choices(host, await this.#principals, localization);
    }

    /** Write the address of an object's file version, which the page loads with its own cookie. */
    address(object: LookupObject, field: string, file: ObjectFile): string {
        // address the field's file below the package storing its type
        const reference = object.type.reference(object.row.scope, object.row.id);
        const path = ScopePath.package(reference.scope, object.type.package.id);

        // take the shell's origin for a mounted view, as the page it renders in has that origin
        const host = this.mount.host;
        const base =
            host?.kind === "mount" ? new URL(path, host.origin).href : this.mount.origin(path).url;
        const address = new URL(ObjectFile.address(base, reference, field));

        // mark the version by its signature, so a replaced file loads anew
        address.searchParams.set(VERSION_PARAMETER, file.signature);

        return address.href;
    }

    /** Follow an object by reference until the scope ends: pending, then undefined when missing. */
    follow(reference: ObjectReference): Accessor<LookupObject | undefined> {
        // follow the object with the others of its type and scope
        const group = this.#group(reference);
        group.follow(reference.id);
        onCleanup(() => group.unfollow(reference.id));

        return () => group.find(reference.id);
    }

    /** Read an object by reference once, failing when it is missing. */
    async read(reference: ObjectReference, signal: AbortSignal): Promise<LookupObject> {
        // read the row by id in the type's scope, in any phase
        const { replica, type } = await openType(this.mount, reference, signal);
        const where = { id: reference.id };
        const read = { ...type.lifecycle.everyPhase, where, with: type.extended, limit: 1 };
        const rows = await abortable(replica.$collection(type).findMany(read), signal);

        // fail loudly on a missing object
        const [row] = rows;
        if (row === undefined) {
            throw ViewError.of("OBJECT_NOT_FOUND", `${reference.type} '${reference.id}' not found`);
        }

        return { type, row: objectRow(row) };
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
        const rows = await abortable(
            replica
                .$collection(replicaType)
                .findMany({ where: replicaType.match(scope, text), limit: 1 }),
            signal,
        );

        // fail loudly on a text of no object
        const [row] = rows;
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

/** Read the lookup of the mounted view around. */
export function useLookup(): ObjectLookup {
    const lookup = useContext(ObjectLookupContext);
    if (lookup === null) {
        throw new TypeError("an object lookup needs a mounted view around it");
    }

    return lookup;
}

/** Follow an object by its reference, read in one query with the view's others of its type. */
export function useObject(
    reference: Accessor<ObjectReference | undefined>,
): Accessor<LookupObject | undefined> {
    // read the view's lookup
    const lookup = useLookup();

    // read the object anew only when the reference points elsewhere, nothing without one
    const target = createMemo(reference, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });
    const read = createMemo(() => {
        const current = target();

        return current === undefined ? () => undefined : lookup.follow(current);
    });

    // follow the object once for all the caller's reads
    return createMemo(() => read()());
}

/** Follow objects by their references, those that exist in order, read with the view's others. */
export function useObjects(
    references: Accessor<readonly ObjectReference[]>,
): Accessor<readonly LookupObject[]> {
    // read the view's lookup
    const lookup = useLookup();

    // read each object anew only when the references point elsewhere
    const targets = createMemo(references, {
        equals: (one, other) =>
            one.length === other.length &&
            one.every((each, index) => ObjectReference.isSame(each, other[index])),
    });
    const reads = createMemo(() => targets().map((reference) => lookup.follow(reference)));

    return () => reads().flatMap((read) => read() ?? []);
}

/** The objects of one type in one scope a view shows, followed as one query. */
class LookupGroup {
    /** How many readers follow each object, by id. */
    readonly #readers = new Map<string, number>();
    /** Count a change of the followed objects, which the query follows once per flush. */
    readonly #change: () => void;
    /** The latest read of the followed objects, pending until the first, throwing a failure. */
    readonly #read: Accessor<LookupRead>;
    /** The objects of the last read, by id, which the next read reuses for unchanged rows. */
    readonly #objects = new Map<string, LookupObject>();
    /** The owner the group starts under, which owns the reads of its objects. */
    readonly #owner: Owner | null = getOwner();
    /** The one read of each followed object, with what ends it. */
    readonly #reads = new Map<
        string,
        { readonly read: Accessor<LookupObject | undefined>; readonly dispose: () => void }
    >();

    /** Follow the objects of a type and scope through a mount's replicas. */
    constructor(mount: ViewMount, type: ObjectTypeReference & { readonly scope: string }) {
        // read the followed objects once per flush of changes, the same ones in another order as before
        const [changes, setChanges] = createSignal(0, { ownedWrite: true });
        this.#change = () => setChanges((count) => count + 1);
        const ids = createMemo(
            (): readonly string[] => {
                changes();

                return [...this.#readers.keys()];
            },
            { equals: isSameIds },
        );

        // follow the objects anew whenever they change, until the view ends
        this.#read = createMemo(() => {
            // stop the read with the next one or the view
            const stop = new AbortController();
            onCleanup(() => stop.abort());
            const signal = AbortSignal.any([stop.signal, mount.signal]);

            return follow(mount, type, ids(), signal, (object) => this.#reuse(object));
        });
    }

    /** Follow an object for a reader, adding it to the query for the first. */
    follow(id: string): void {
        // count the reader, adding the object for the first
        const count = this.#readers.get(id) ?? 0;
        this.#readers.set(id, count + 1);
        if (count === 0) {
            this.#change();
        }
    }

    /** Unfollow an object for a reader, leaving the query after the last at the next change. */
    unfollow(id: string): void {
        // leave the query as it is, since a new reader may ask for the object in a later flush
        const count = (this.#readers.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#readers.set(id, count);
        } else {
            this.#readers.delete(id);
            this.#objects.delete(id);
            this.#reads.get(id)?.dispose();
            this.#reads.delete(id);
        }
    }

    /** Find a followed object as its type presents it, undefined when missing to the reader. */
    find(id: string): LookupObject | undefined {
        // read it through its one read, starting that for the first reader
        let entry = this.#reads.get(id);
        if (entry === undefined) {
            entry = runWithOwner(this.#owner, () =>
                createRoot((dispose) => {
                    // read it from the latest read, its readers following only a changed object
                    const read = createMemo(() => this.#read().objects.get(id));

                    return { read, dispose };
                }),
            );
            this.#reads.set(id, entry);
        }

        return entry.read();
    }

    /** Reuse the last read's object for an unchanged row, so readers follow only changes. */
    #reuse(object: LookupObject): LookupObject {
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
    /** The read's objects, by id. */
    readonly objects: ReadonlyMap<string, LookupObject>;
}

/** Follow the objects of a type and scope by id until the signal aborts. */
async function* follow(
    mount: ViewMount,
    reference: ObjectTypeReference & { readonly scope: string },
    ids: readonly string[],
    signal: AbortSignal,
    reuse: (object: LookupObject) => LookupObject,
): AsyncGenerator<LookupRead> {
    // take the scope's replica and the type
    const { replica, type } = await openType(mount, reference, signal);

    // find nothing without ids
    if (ids.length === 0) {
        yield { objects: new Map() };
    }
    // follow the objects live by id, in any phase
    else {
        const where = { id: { in: [...ids] } };
        const read = { ...type.lifecycle.everyPhase, where, with: type.extended };
        const query = replica.$collection(type).findMany(read);
        const live = query.subscribe();
        try {
            // watch each snapshot until the remote goes offline
            const snapshots = Subscription.watch(live, signal)[Symbol.asyncIterator]();
            const offline = query.connection
                .until((state) => ObjectConnectionState.isOffline(state), signal)
                .then(
                    () => "offline" as const,
                    () => "stopped" as const,
                );
            const advance = () =>
                snapshots.next().catch((error: unknown) => {
                    // end the snapshots once the read stops, as an abort rejects the one awaited
                    if (signal.aborted) {
                        return { done: true as const, value: undefined };
                    }
                    throw error;
                });
            let next = advance();
            let pending: LookupRead | undefined;
            let isOffline = false;
            while (true) {
                // wake at the next snapshot, or once offline
                const step = await (isOffline ? next : Promise.race([next, offline]));

                // show a pending read once offline
                if (step === "offline") {
                    isOffline = true;
                    if (pending !== undefined) {
                        yield pending;
                    }
                    pending = undefined;
                }
                // stop with the view
                else if (step === "stopped" || step.done === true) {
                    return;
                }
                // keep a read that misses objects pending until complete or offline
                else {
                    next = advance();
                    const { value: rows, isComplete } = step.value;
                    const objects = rows.map((row) => reuse({ type, row: objectRow(row) }));
                    const lookup = {
                        objects: new Map(objects.map((object) => [object.row.id, object])),
                    };
                    const isWhole = ids.every((id) => lookup.objects.has(id));
                    pending = isComplete || isOffline || isWhole ? undefined : lookup;
                    if (pending === undefined) {
                        yield lookup;
                    }
                }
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

/** Report whether two lists have the same identifiers, in any order. */
function isSameIds(one: readonly string[], other: readonly string[]): boolean {
    const others = new Set(other);

    return one.length === other.length && one.every((id) => others.has(id));
}
