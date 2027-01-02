import {
    type Choice,
    ObjectConnectionState,
    ObjectFile,
    ObjectRow,
    Published,
    CallError,
    type ObjectType,
    ScopePath,
} from "@destack/object";
import { principal } from "@destack/access";
import { Observable, Subscription } from "@destack/object/client";
import { canonicalize, isSameList, present, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Scope } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { Account } from "@destack/account/object";
import { useContext } from "solid-js";
import type { Localization } from "@destack/locale";
import { ViewState } from "../declare/state.ts";
import { ViewError } from "../error/error.ts";
import { ActionHost } from "../page/action.ts";
import { ObjectLookupContext, useEnvironment, useMount, type ViewMount } from "../page/context.ts";
import { abortable, Once } from "@destack/environment";
import { scopeOf } from "./query.ts";
import { openTypes } from "./replica.ts";
import {
    type Accessor,
    createMemo,
    createStream,
    createRoot,
    createSignal,
    getOwner,
    mapArray,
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
/** Refers to an object a view shows. */
export const LookupObject = {
    /** Take a row with its own page, undefined for an extension, which its host's page shows. */
    page(type: ObjectType, row: ObjectRow): LookupObject | undefined {
        return type.isExtension ? undefined : { type, row };
    },

    /** Reference an object. */
    reference({ type, row }: LookupObject): ObjectReference {
        return type.reference(row.scope, row.id);
    },

    /** Report whether an object is a person: a user or a contact. */
    isPerson(object: LookupObject): boolean {
        const reference = LookupObject.reference(object);

        return principal.user.is(reference) || principal.contact.is(reference);
    },
};

/** An object type in a scope. */
type LookupType = ObjectTypeReference & { readonly scope: string };

/** What a query finds objects by: their id, or the address their type declares. */
type LookupKey = "id" | "address";

/** The objects a mounted view shows, read live in one query per type and scope. */
export class ObjectLookup {
    /** The mount whose replicas read the objects. */
    readonly mount: ViewMount;

    /** The followed objects of each type, scope and lookup key. */
    readonly #groups = new Map<string, LookupGroup>();
    /** The owner the queries live under, as long as the view. */
    readonly #owner: Owner | null;
    /** The principals of the person's spaces, asked once. */
    readonly #principals = new Once<readonly ObjectReference[]>();
    /** The addressable types of the spaces that answered, absent before the first call. */
    #addressable: Accessor<readonly LookupType[]> | undefined;

    /** Read objects through a mount's replicas, in a root under the current owner. */
    constructor(mount: ViewMount) {
        this.mount = mount;
        this.#owner = createRoot(() => getOwner());
    }

    /** Read the principals of the person's spaces, asking once per page. */
    async principals(localization: Localization): Promise<readonly Choice[]> {
        // ask once, then title them and the person's groups in the person's language
        //  NOTE #Incomplete: a member who joins later shows after a reload
        const host = this.host();
        const [principals, groups] = await Promise.all([
            host.choices(await this.#principals.get(() => host.principals()), localization),
            host.groups(localization),
        ]);

        return [...principals, ...groups];
    }

    /** Take the host of the mount's clients, space and person as they are now. */
    host(): ActionHost {
        const { clients, open, context } = this.mount;

        return new ActionHost({
            clients: clients(),
            open,
            scope: context.space,
            installation: context.installation.id,
            person: context.user,
        });
    }

    /** Write the address of an object's file version, which the page loads with its own cookie. */
    address(object: LookupObject, field: string, file: ObjectFile): string {
        // address the field's file below the package storing its type
        const reference = object.type.reference(object.row.scope, object.row.id);
        const path = ScopePath.package(reference.scope, object.type.package.id);

        return ObjectFile.address(this.url(path), reference, field, file);
    }

    /** Write the address of a path that the page loads with its own cookie. */
    url(path: string): string {
        // read the shell's origin for a mounted view, as the page it renders in has that origin
        const { host, origin } = this.mount;

        return host?.kind === "mount"
            ? new URL(path, host.origin).href
            : schema.string().parse(origin(path).url);
    }

    /** Follow an object by reference until the scope ends. */
    follow(reference: ObjectReference): LookupSubscription {
        return this.#group(reference, "id").subscribe(reference.id);
    }

    /** Follow the object of a type at an address until the scope ends. */
    followAddress(type: LookupType, address: string): LookupSubscription {
        return this.#group(type, "address").subscribe(address);
    }

    /** Follow the addressable types of the person's spaces, asking each space once per page. */
    addressable(telemetry: TelemetryScope): Accessor<readonly LookupType[]> {
        // reuse the types of the first call
        if (this.#addressable !== undefined) {
            return this.#addressable;
        }

        // add the types of each space once it answers
        //  NOTE #Incomplete: a space that joins or answers again later shows after a reload
        const [types, setTypes] = createSignal<readonly LookupType[]>([], { ownedWrite: true });
        this.#addressable = types;
        const record = (error: unknown) => {
            if (!this.mount.signal.aborted) {
                ViewState.record(error, telemetry);
            }
        };
        const add = async (scope: string) => {
            const found = await this.#addressableIn(scope);
            setTypes((known) => [...known, ...found]);
        };
        this.host()
            .spaces()
            .then((spaces) => {
                for (const { id } of spaces) {
                    add(id).catch(record);
                }
            })
            .catch(record);

        return types;
    }

    /** List the addressable types of a space, each once. */
    async #addressableIn(scope: string): Promise<LookupType[]> {
        // read the types the space serves
        const { packages } = await this.mount.describe(scope);
        const types = packages
            .flatMap((each) => each.types)
            .filter((each) => each.isAddressable === true)
            .map(({ packageId, type }) => ({ packageId, type, scope }));

        return [...new Map(types.map((type) => [ObjectTypeReference.key(type), type])).values()];
    }

    /** Report whether a followed object is as its home has it, or its home is offline. */
    isComplete(reference: ObjectReference): boolean {
        return this.#group(reference, "id").answer(reference.id).isComplete;
    }

    /** Report whether a followed object is settled only because its home is offline. */
    isOffline(reference: ObjectReference): boolean {
        return this.#group(reference, "id").answer(reference.id).isOffline;
    }

    /** Read an object by reference once, failing when it is missing. */
    async read(reference: ObjectReference, signal: AbortSignal): Promise<LookupObject> {
        // read the row by id in the type's scope, in any phase
        const replica = await openTypes(this.mount, reference.scope, [reference], signal);
        const type = replica.$type(reference);
        const read = { ...readOf(type, reference.scope), where: { id: reference.id }, limit: 1 };
        const rows = await abortable(replica.$collection(type).findMany(read), signal);

        // fail loudly on a missing object
        const [row] = rows;
        if (row === undefined) {
            throw ViewError.of("OBJECT_NOT_FOUND", `${reference.type} '${reference.id}' not found`);
        }

        return { type, row: ObjectRow.of(row) };
    }

    /** Read why the page lacks one of some objects: the first refusal of their homes. */
    async absence(references: readonly [ObjectReference, ...ObjectReference[]]): Promise<unknown> {
        // ask each home in turn
        const [first] = references;
        for (const reference of references) {
            // read each at its home, whose refusal tells whether it exists
            const { signal } = this.mount;
            const replica = await openTypes(this.mount, reference.scope, [reference], signal);
            const type = replica.$type(reference);
            const { field } = type.route;
            const target = {
                id: reference.id,
                ...(field === undefined ? {} : { [field]: reference.scope }),
            };
            const refusal = await replica.$ask(type, "get", target).then(
                () => undefined,
                (error: unknown) => error,
            );
            if (refusal !== undefined) {
                return refusal;
            }
        }

        // tell that the page alone lacks them where their homes have each
        const { type, id } = first;

        return ViewError.of(
            "QUERY_UNAVAILABLE",
            `${type} '${id}' is unavailable: only its home has it`,
        );
    }

    /** Reference the object a text addresses, by its id, key or number. */
    async resolve(type: ObjectType, text: string, signal: AbortSignal): Promise<ObjectReference> {
        // look a type published to the universe up there, another where it lives
        const isUniversal = Published.is(type) && Published.of(type).to === "universe";
        const scope = isUniversal ? Scope.universe.id : scopeOf(this.mount.context, type, {});

        // read the identifier the address ends in, refusing a text of no address
        const address = type.address.parsePath(text);
        if (address === undefined) {
            throw ViewError.of("OBJECT_NOT_FOUND", `${type.name} '${text}' not found`);
        } else if (type.identifies(address)) {
            return type.reference(type.scopeOf(address, scope), address);
        }

        // read the row a number or a key names in the type's scope of the view
        const replica = await openTypes(this.mount, scope, [type.typeReference], signal);
        const replicaType = replica.$type(type.typeReference);
        const rows = await abortable(
            replica
                .$collection(replicaType)
                .findMany({ where: replicaType.address.match(scope, address), limit: 1 }),
            signal,
        );

        // ask the home for a former key where the page has none, failing loudly on none
        const { field } = replicaType.route;
        const target = { id: address, ...(field === undefined ? {} : { [field]: scope }) };
        const row =
            rows[0] ??
            (await abortable(CallError.found(replica.$ask(replicaType, "get", target)), signal));
        if (row === undefined) {
            throw ViewError.of("OBJECT_NOT_FOUND", `${type.name} '${text}' not found`);
        }

        return type.reference(scope, schema.looseObject({ id: schema.string() }).parse(row).id);
    }

    /** Read the group of a type, scope and lookup key, creating it under the view's owner. */
    #group(type: LookupType, by: LookupKey): LookupGroup {
        // reuse the group of the same type, scope and key
        const key = JSON.stringify([type.packageId, type.type, type.scope, by]);
        const group =
            this.#groups.get(key) ??
            runWithOwner(this.#owner, () => new LookupGroup(this.mount, type, by));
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

/** What a view reads of objects, and whether each is there or missing at its home. */
export type ObjectAccessor<Value> = Accessor<Value> & {
    /** Whether each object is there, missing at its home, or its home is offline. */
    readonly isComplete: Accessor<boolean>;
};

/** Follow an object by its reference, pending until it is there or missing at its home. */
export function useObject(
    reference: Accessor<ObjectReference | undefined>,
): Accessor<LookupObject | undefined> {
    // track the reference
    const target = createMemo(reference, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });

    // follow it in the view's lookup
    const read = createMemo(() => {
        const current = target();

        return current === undefined ? undefined : useLookup().follow(current);
    });

    // read the object, waiting for its home while the device lacks it
    return createMemo(() => {
        // stop waiting once the answer changes
        const followed = read();
        const answer = followed?.answer();
        const stop = new AbortController();
        onCleanup(() => stop.abort());

        return answer?.isSettled === false ? followed?.settled(stop.signal) : answer?.object;
    });
}

/** Follow the objects of references that exist, in order, read with the view's others. */
export function useObjects(references: Accessor<readonly ObjectReference[]>): ObjectAccessor<
    readonly LookupObject[]
> & {
    /** The objects the device has so far, never pending. */
    readonly loaded: Accessor<readonly LookupObject[]>;
} {
    // track the references
    const targets = createMemo(references, {
        equals: (one, other) =>
            one.length === other.length &&
            one.every((each, index) => ObjectReference.isSame(each, other[index])),
    });

    // follow each in the view's lookup, once while others come and go
    const reads = mapArray(targets, (reference) => useLookup().follow(reference()), {
        keyed: (reference: ObjectReference) => ObjectReference.key(reference),
    });

    // read each once for all readers
    const options = { equals: isSameList, lazy: true };
    const objects = createMemo(
        () => reads().flatMap(({ answer }) => answer().object ?? []),
        options,
    );
    const isComplete = createMemo(() => reads().every(({ answer }) => answer().isSettled), {
        lazy: true,
    });
    const loaded = createMemo(() => reads().flatMap((read) => read.loaded() ?? []), options);

    return Object.assign(() => objects(), { isComplete, loaded });
}

/** Follow the object at an address in the person's spaces, or its parent when nested. */
export function useObjectAt(address: Accessor<string>): Accessor<LookupObject | undefined> {
    // follow the address in each type of each space
    const mount = useMount();
    const lookup = useLookup();
    const telemetry = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    const places = createMemo(() => {
        const value = address();

        return lookup
            .addressable(telemetry)()
            .map((type) => ({ type, value }));
    });
    const reads = mapArray(
        places,
        (place) => {
            const { type, value } = place();

            return lookup.followAddress(type, value);
        },
        {
            keyed: ({ type, value }) =>
                JSON.stringify([ObjectTypeReference.key(type), type.scope, value]),
        },
    );

    // follow the parent of each nested object
    const found = useObjects(() =>
        reads()
            .flatMap(({ loaded }) => loaded() ?? [])
            .map((each) => each.type.parentReference(each.row) ?? LookupObject.reference(each)),
    );

    // choose one of the person's home first, then the oldest
    return createMemo(() => {
        // find the person's home, which a visitor does not have
        const { user } = mount().context;
        const home = principal.user.is(user) ? Account.home(Account.personal(user.id)) : undefined;

        // order the objects
        const [first] = found.loaded().toSorted((one, other) => {
            const isHome = Number(other.row.scope === home) - Number(one.row.scope === home);

            return isHome === 0 ? compareText(one.row.id, other.row.id) : isHome;
        });

        return first;
    });
}

/** Follow which objects allow new ones in them, unlike one in the trash. */
export function useUnlocked(
    references: Accessor<readonly ObjectReference[]>,
): Accessor<readonly ObjectReference[]> {
    // allow all outside a mounted view
    if (useContext(ObjectLookupContext) === null) {
        return references;
    }
    const { clock } = useEnvironment();
    const { loaded } = useObjects(references);

    return () => {
        const locked = loaded().filter(
            ({ type, row }) => !type.lifecycle.allowsChild(type.lifecycle.phase(row, clock.now())),
        );

        return references().filter(({ id }) => !locked.some(({ row }) => row.id === id));
    };
}

/** The objects of one type in one scope a view shows, in one query per task they join in. */
class LookupGroup {
    /** The mount whose replicas read the objects. */
    readonly #mount: ViewMount;
    /** The type and scope of the objects. */
    readonly #type: LookupType;
    /** What the queries find the objects by. */
    readonly #by: LookupKey;
    /** How many readers follow each object, by id or address. */
    readonly #readers = new Map<string, number>();
    /** The query following each object, by id. */
    readonly #queries = new Map<string, LookupQuery>();
    /** The query the objects joining in this task go into, until it starts. */
    #open: LookupQuery | undefined;
    /** The objects of the last reads, by id, which the next read reuses for unchanged rows. */
    readonly #objects = new Map<string, LookupObject>();
    /** The owner the group starts under, which owns its queries and the reads of its objects. */
    readonly #owner: Owner | null = getOwner();
    /** The one read of each followed object, with what ends it. */
    readonly #reads = new Map<
        string,
        { readonly read: Accessor<LookupAnswer>; readonly dispose: () => void }
    >();

    /** Follow the objects of a type and scope through a mount's replicas. */
    constructor(mount: ViewMount, type: LookupType, by: LookupKey) {
        this.#mount = mount;
        this.#type = type;
        this.#by = by;
    }

    /** Follow an object until the scope ends. */
    subscribe(id: string): LookupSubscription {
        this.follow(id);
        onCleanup(() => this.unfollow(id));

        return {
            answer: () => this.answer(id),
            loaded: () => this.loaded(id),
            settled: async (signal) => await this.settled(id, signal),
        };
    }

    /** Follow an object for a reader, adding it to this task's query for the first. */
    follow(id: string): void {
        // count the reader, adding the object to the open query for the first
        const count = this.#readers.get(id) ?? 0;
        this.#readers.set(id, count + 1);
        if (count === 0) {
            const query = this.#open ?? this.#start();
            query.ids.add(id);
            this.#queries.set(id, query);
        }
    }

    /** Unfollow an object for a reader, ending its query after its last object. */
    unfollow(id: string): void {
        // keep the object while another reader follows it
        const count = (this.#readers.get(id) ?? 0) - 1;
        if (count > 0) {
            this.#readers.set(id, count);

            return;
        }

        // drop the object and its read, and end its query once it follows nothing
        this.#readers.delete(id);
        this.#objects.delete(id);
        this.#reads.get(id)?.dispose();
        this.#reads.delete(id);
        const query = this.#queries.get(id);
        this.#queries.delete(id);
        query?.ids.delete(id);
        if (query !== undefined && query.ids.size === 0) {
            query.dispose();

            // start a new query for the next object
            if (query === this.#open) {
                this.#open = undefined;
            }
        }
    }

    /** Wait until a followed object is there or missing at its home. */
    async settled(id: string, signal: AbortSignal): Promise<LookupObject | undefined> {
        // wait for the first settled answer
        const query = present(this.#queries.get(id), `the query of object '${id}'`);
        for await (const { object, isSettled } of answers(query.states, id, signal)) {
            if (isSettled) {
                return object;
            }
        }

        return undefined;
    }

    /** Read what a followed object's query has for it, pending until its first read. */
    answer(id: string): LookupAnswer {
        // read it through its one read, starting that for the first reader
        let entry = this.#reads.get(id);
        if (entry === undefined) {
            const query = present(this.#queries.get(id), `the query of object '${id}'`);
            entry = runWithOwner(this.#owner, () =>
                createRoot((dispose) => {
                    // wait for the first read
                    const read = createStream(() => {
                        const stop = new AbortController();
                        onCleanup(() => stop.abort());

                        return answers(query.states, id, stop.signal);
                    });

                    return { read, dispose };
                }),
            );
            this.#reads.set(id, entry);
        }

        return entry.read();
    }

    /** Read a followed object, absent until its query first reads it. */
    loaded(id: string): LookupObject | undefined {
        const state = this.#queries.get(id)?.latest();

        return state?.kind === "read" ? state.objects.get(id) : undefined;
    }

    /** Open a query for the objects joining in this task, which starts once the task ends. */
    #start(): LookupQuery {
        // close the query to joiners at the end of the task
        const ids = new Set<string>();
        const started = new Promise<void>((resolve) => {
            queueMicrotask(() => {
                this.#open = undefined;
                resolve();
            });
        });

        // follow the joined objects until the query ends or the view does
        const stop = new AbortController();
        const signal = AbortSignal.any([stop.signal, this.#mount.signal]);
        const states = new Observable<LookupState>({ kind: "pending" });
        const [latest, setLatest] = createSignal<LookupState>(states.value);
        states.listen((state) => setLatest(state));
        const reads = followJoined(
            this.#mount,
            this.#type,
            this.#by,
            ids,
            started,
            signal,
            (id, object) => this.#reuse(id, object),
        );
        publish(reads, states).catch(reportError);

        // stop it with its root or the view
        const query = runWithOwner(this.#owner, () =>
            createRoot((dispose) => {
                onCleanup(() => stop.abort());

                return { ids, states, latest, dispose };
            }),
        );
        this.#open = query;

        return query;
    }

    /** Reuse the last read's object for an unchanged row, so readers follow only changes. */
    #reuse(id: string, object: LookupObject): LookupObject {
        // compare the row with the last read's, by its canonical JSON
        const last = this.#objects.get(id);
        const isSame =
            last !== undefined &&
            last.type === object.type &&
            canonicalize(last.row) === canonicalize(object.row);
        const next = isSame ? last : object;
        this.#objects.set(id, next);

        return next;
    }
}

/** One query of a group, following the objects that joined it in one task. */
interface LookupQuery {
    /** The ids or addresses it follows that readers still follow. */
    readonly ids: Set<string>;
    /** How far it is, with its latest read. */
    readonly states: Observable<LookupState>;
    /** The same as a signal, for readers that wait for nothing. */
    readonly latest: Accessor<LookupState>;
    /** End the query. */
    readonly dispose: () => void;
}

/** One read of a group's objects. */
interface LookupRead {
    /** The read's objects, by id or address. */
    readonly objects: ReadonlyMap<string, LookupObject>;
    /** Whether the replica has the whole query or is offline, so absent ids are settled. */
    readonly isComplete: boolean;
    /** Whether the replica is offline without the whole query. */
    readonly isOffline: boolean;
}

/** How far a query is: before its first read, with its latest, or failed. */
type LookupState =
    | { readonly kind: "pending" }
    | ({ readonly kind: "read" } & LookupRead)
    | { readonly kind: "failed"; readonly error: unknown };

/** Publish each read of a query, and its failure, to those waiting for its objects. */
async function publish(
    reads: AsyncIterable<LookupRead>,
    states: Observable<LookupState>,
): Promise<void> {
    try {
        for await (const read of reads) {
            states.set({ kind: "read", ...read });
        }
    } catch (error) {
        states.set({ kind: "failed", error });
    }
}

/** What a query's read has for one object. */
interface LookupAnswer {
    /** The object, absent when missing to the reader. */
    readonly object: LookupObject | undefined;
    /** Whether the read is complete. */
    readonly isComplete: boolean;
    /** Whether the read is complete only because its home is offline. */
    readonly isOffline: boolean;
    /** Whether the object is or was there, or the read is complete without it. */
    readonly isSettled: boolean;
}

/** One object a view follows. */
interface LookupSubscription {
    /** Read what the device has of it, pending until the first read. */
    readonly answer: Accessor<LookupAnswer>;
    /** Read the object, absent until the first read. */
    readonly loaded: Accessor<LookupObject | undefined>;
    /** Wait until it is there or missing at its home. */
    readonly settled: (signal: AbortSignal) => Promise<LookupObject | undefined>;
}

/** Yield what each read of a query has for one object, once for equal answers. */
async function* answers(
    states: Observable<LookupState>,
    id: string,
    signal: AbortSignal,
): AsyncGenerator<LookupAnswer> {
    let last: LookupAnswer | undefined;
    for await (const state of states.watch(signal)) {
        // throw the query's failure to the reader
        if (state.kind === "failed") {
            throw state.error;
        }

        // yield each answer that differs from the last
        else if (state.kind === "read") {
            const object = state.objects.get(id);
            const { isComplete, isOffline } = state;
            const isSettled = object !== undefined || isComplete || last?.isSettled === true;
            const isSame =
                object === last?.object &&
                isComplete === last?.isComplete &&
                isOffline === last.isOffline;
            if (last === undefined || !isSame) {
                last = { object, isComplete, isOffline, isSettled };
                yield last;
            }
        }
    }
}

/** Follow the objects that joined a query once it starts, until the signal aborts. */
async function* followJoined(
    mount: ViewMount,
    reference: LookupType,
    by: LookupKey,
    ids: ReadonlySet<string>,
    started: Promise<void>,
    signal: AbortSignal,
    reuse: (id: string, object: LookupObject) => LookupObject,
): AsyncGenerator<LookupRead> {
    // wait for the task's joiners, then follow them
    await started;
    yield* follow(mount, reference, by, [...ids], signal, reuse);
}

/** Follow the objects of a type and scope by id or address until the signal aborts. */
async function* follow(
    mount: ViewMount,
    reference: LookupType,
    by: LookupKey,
    ids: readonly string[],
    signal: AbortSignal,
    reuse: (id: string, object: LookupObject) => LookupObject,
): AsyncGenerator<LookupRead> {
    // take the scope's replica and the type
    const replica = await openTypes(mount, reference.scope, [reference], signal);
    const type = replica.$type(reference);

    // find nothing without ids
    if (ids.length === 0) {
        yield { objects: new Map(), isComplete: true, isOffline: false };
    }
    // follow the objects live
    else {
        const { field, options } = lookupOf(type, reference.scope, by);
        const where = { ...options.where, [field]: { in: [...ids] } };
        const read = { ...options, where };
        const query = replica.$collection(type).findMany(read);
        const live = Subscription.counted(query.subscribe(), replica.$environment.scheduler);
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
            let last: LookupRead | undefined;
            let isOffline = false;
            while (true) {
                // wake at the next snapshot, or once offline
                const step = await (isOffline ? next : Promise.race([next, offline]));

                // settle missing objects once offline
                if (step === "offline") {
                    isOffline = true;
                    if (last !== undefined && !last.isComplete) {
                        last = { objects: last.objects, isComplete: true, isOffline: true };
                        yield last;
                    }
                }
                // stop with the view
                else if (step === "stopped" || step.done === true) {
                    return;
                }
                // yield found objects immediately so present ids never wait on missing siblings
                else {
                    next = advance();
                    const { value: rows, isComplete } = step.value;
                    const found = rows.map((each) => {
                        const row = ObjectRow.of(each);
                        const id = schema.string().parse(row[field]);

                        return [id, reuse(id, { type, row })] as const;
                    });
                    last = {
                        objects: new Map(found),
                        isComplete: isComplete || isOffline,
                        isOffline: isOffline && !isComplete,
                    };
                    yield last;
                }
            }
        } finally {
            await live.close();
        }
    }
}

/** Read the field a lookup key finds a type's objects by, and how it reads them. */
function lookupOf(type: ObjectType, scope: string, by: LookupKey) {
    // find an object by its id in any phase
    const { addressKey } = type;
    if (by === "id") {
        return { field: "id", options: { ...readOf(type, scope), where: {} } };
    }
    // find one with an address in its usual phases
    else if (addressKey !== undefined) {
        const options = { with: type.extended, ...type.scopeRead(scope) };

        return { field: addressKey.field, options: { ...options, where: addressKey.where } };
    }
    // refuse a type without addresses
    else {
        throw new TypeError(`object ${type.name} is not addressable`);
    }
}

/** Compare two texts by their code units. */
function compareText(one: string, other: string): number {
    return one === other ? 0 : one < other ? -1 : 1;
}

/** Read a type's objects in any phase, with their extensions, where a reference's scope leads. */
function readOf(type: ObjectType, scope: string) {
    return { ...type.lifecycle.everyPhase, with: type.extended, ...type.scopeRead(scope) };
}
