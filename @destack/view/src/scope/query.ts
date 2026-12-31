import { account, space, user } from "@destack/account/object";
import { type LogPosition, Moment } from "@destack/db";
import {
    type ActionContext,
    DEFAULT_PAGE_LIMIT,
    ObjectAppearance,
    type ObjectRow,
    ObjectConnectionSet,
    ObjectConnectionState,
    type ObjectType,
    ScopePath,
} from "@destack/object";
import { DeviceCache } from "@destack/object/device/cache";
import { Failure } from "@destack/error";
import { mapValues, present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import {
    ObjectCollection,
    type ObjectClient,
    ObjectFileClient,
    type ObjectReplica,
    ObjectSource,
    type MutationContext,
    type ObjectQuery,
    Submission,
    Subscription,
    type QuerySnapshot,
} from "@destack/object/client";
import { type ContextScope, ViewContext } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import { ViewError } from "../error/error.ts";
import type { ActionChange } from "../page/action.ts";
import { CoverCaptureContext } from "../page/cover.ts";
import {
    ActionRegistryContext,
    useEnvironment,
    type ViewMount,
    useMount,
} from "../page/context.ts";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { useContext } from "solid-js";
import { useReplica } from "./replica.ts";
import { changeOf, useReport } from "./report.ts";
import {
    type Accessor,
    createMemo,
    createSignal,
    onCleanup,
    type Setter,
    untrack,
} from "../solid/reactive.ts";
import { useLocale } from "../page/locale.ts";

/** The span attribute with the items a query's value shows, one for a value of another shape. */
const ITEMS_ATTRIBUTE = "destack.view.items";
/** The reason a followed query stops. */
const STOPPED_REASON = "its reader built it again or went";

/** Where a hook reads and writes: a scope of the view's context, or a scope by its identifier. */
export interface ScopeOptions {
    /** The scope, by default the one the object type lives in for the view. */
    readonly scope?: ContextScope | Accessor<string>;
    /** The log position the reads see, read-only and fixed, the latest when absent. */
    readonly at?: LogPosition;
    /** Who shows a refused call, the page by default. */
    readonly refusals?: "page" | "caller";
}

/** The codes of the failures that hide rows: no session, no permission, or a deleted scope. */
const HIDING_CODES: ReadonlySet<Failure["code"]> = new Set([
    "UNAUTHORIZED",
    "FORBIDDEN",
    "NOT_FOUND",
]);

/** Whether a query is whole: pending, complete, offline, or failed at its home. */
export type QueryStatus = "pending" | "complete" | "offline" | "failed";

/** The verbs of query statuses. */
export const QueryStatus = {
    /** Join the statuses of queries shown as one: pending, offline or failed while any is. */
    join(statuses: readonly QueryStatus[]): QueryStatus {
        return statuses.includes("pending")
            ? "pending"
            : statuses.includes("offline")
              ? "offline"
              : statuses.includes("failed")
                ? "failed"
                : "complete";
    },
};

/** Whether the replica has a followed query whole, or why it failed. */
type QueryReadiness =
    | { readonly status: "pending" | "complete" }
    | { readonly status: "failed"; readonly failure: unknown };

/** A followed query's local value, and whether the replica has the query whole. */
export type QueryAccessor<Value> = Accessor<Value> & {
    /** Whether the replica has the query from its server, or its remote is offline before then. */
    readonly status: Accessor<QueryStatus>;
    /** Wait until the replica has the current query whole. */
    readonly ready: () => Promise<void>;
};

/** Follow a collection's read live, pending until it has rows or the replica has it whole. */
export function useQuery<Value>(query: () => ObjectQuery<Value>): QueryAccessor<Value> {
    // measure each value the query shows until the frame that shows it
    const mounted = useMount();
    const environment = useEnvironment();
    const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const render = (value: unknown) => {
        const items = Array.isArray(value) ? value.length : 1;
        instruments
            .span("destack.view.render", { [ITEMS_ATTRIBUTE]: items }, () =>
                environment.display.frame(),
            )
            .catch(reportError);
    };

    // build the query in a box, as a memo awaits a bare thenable
    const built = createMemo(() => ({ query: query() }));

    // read the plain query anew only once it asks another question
    const question = createMemo(() => ({ plain: built().query.plain }), {
        equals: (one, other) => one.plain.isSame(other.plain),
    });

    // follow its plain reads until the next question or the mount's end
    const [attempt, setAttempt] = createSignal(0, { ownedWrite: true });
    const follow = createMemo(() => {
        // follow until the next question, retry or the mount's end
        attempt();
        const { plain } = question();
        const mount = mounted();
        const signal = stopAtCleanup(plain, mount.signal);
        const live = Subscription.counted(plain.subscribe(), environment.scheduler);
        const offline = plain.connection.until(
            (state) => ObjectConnectionState.isOffline(state),
            signal,
        );

        // log when the follow is ready, with how long it waited
        const opened = environment.clock.now();
        live.ready.then(
            () =>
                instruments.log.debug("destack.view.query.ready", {
                    "destack.object.type": plain.object.name,
                    "destack.view.wait": environment.clock.now() - opened,
                }),
            // leave a failed follow to the query, which reports it
            () => undefined,
        );

        return QueryState.of(plain, live, offline, signal);
    });

    // read whether the replica has the whole query, or why it failed
    const readiness = (): QueryReadiness => follow().readiness();

    // read each value of the follow
    let previous: object | undefined;
    const read = createMemo(() => {
        // follow again when a boundary retries the same failure
        const state = follow();
        if (state.failure !== undefined && state.failure === previous) {
            setAttempt((count) => count + 1);
        }
        previous = state.failure;

        // measure each value until the frame that shows it
        const value = state.read();
        render(value);

        return value;
    });

    // follow whether the query's remote answers
    const connection = createMemo(() => {
        const current = question().plain;
        const signal = stopAtCleanup(current, mounted().signal);

        return current.connection.watch(signal);
    });

    // read the failure of the query's replica
    const failing = () => ObjectConnectionState.failure(connection(), question().plain.object);

    // read whether the remote refuses beside the value
    const isRefused = () => ObjectConnectionState.refusal(connection()) !== undefined;

    // read the failure to throw: a refusal, or a failing home before the first value
    const refusal = createMemo((): { readonly failure: unknown } | undefined => {
        // take a refusal without a value to show, or one that hides it
        const refused = ObjectConnectionState.refusal(connection());
        if (refused !== undefined && (!follow().hasValue() || isHiding(refused))) {
            return { failure: refused };
        }

        // report a failing home before the first value
        const failure = failing();
        if (failure === undefined || follow().hasValue()) {
            return undefined;
        }

        return {
            failure: ViewError.of(
                "HOME_UNAVAILABLE",
                `query of '${question().plain.object.name}' is unavailable: its home fails`,
                { cause: Failure.error(failure) },
            ),
        };
    });

    // read the status, throwing a failure to the reader's boundary
    const status = (): QueryStatus => {
        const ready = readiness();
        const refused = refusal();

        // throw the follow's failure without a value to show
        if (ready.status === "failed" && !follow().hasValue()) {
            throw ready.failure;
        }
        // throw the remote's refusal
        else if (refused !== undefined) {
            throw refused.failure;
        }
        // failed beside the value, or while the home fails
        else if (ready.status === "failed" || failing() !== undefined || isRefused()) {
            return "failed";
        }
        // complete once the replica has the query
        else if (ready.status === "complete") {
            return "complete";
        }
        // else offline or pending as its remote is, which answers once it started
        else {
            const state = connection();
            const isAway = state.status === "offline" && ViewState.of(state.failure) !== "starting";

            return isAway ? "offline" : "pending";
        }
    };

    // lay the previews over each read
    const actions = useContext(ActionRegistryContext);
    const isCaptured = useContext(CoverCaptureContext) !== null;
    const rows = createMemo(() => {
        const stored = read();

        return isCaptured ? stored : actions.previews.over(built().query.object, stored);
    });

    // shape each read on its own side, as only plain reads cross to the page, throwing a refusal
    const value = createMemo(() => {
        const refused = refusal();
        if (refused !== undefined) {
            throw refused.failure;
        }

        return built().query.shape(rows());
    });

    // wait for the follow of the query as built now, a one-time read wherever it runs
    const ready = () => present(untrack(follow), "the follow of the query").ready;

    return Object.assign(value, { status, ready });
}

/** A followed list's first rows, and whether and how to read more of them. */
export type InfiniteQueryAccessor<Row> = QueryAccessor<readonly Row[]> & {
    /** Whether the list has more rows, or may have until they are read. */
    readonly hasNext: Accessor<boolean>;
    /** Whether the replica still reads the rows, false without a connection. */
    readonly isFetching: Accessor<boolean>;
    /** Read twice as many rows. */
    readonly fetchNext: () => void;
};

/** Where a page stores how many rows it reads, for the way back to it. */
export interface StoredLimit {
    /** Read the stored rows, absent for the first page. */
    readonly read: () => number | undefined;
    /** Store the rows. */
    readonly write: (limit: number) => void;
}

/** Read how many rows a query requires, the first ones again once its question changes. */
export function useLimit(
    query: (limit: number) => ObjectQuery<unknown>,
    stored?: StoredLimit,
): {
    /** The rows it asks for. */
    readonly limit: Accessor<number>;
    /** Ask for twice as many rows, so reading them all costs twice their number at most. */
    readonly double: () => void;
} {
    // start over once the query asks another question
    const question = createMemo(() => ({ query: query(DEFAULT_PAGE_LIMIT) }), {
        equals: (one, other) => one.query.isSame(other.query),
    });
    const first = createMemo(() => stored?.read() ?? DEFAULT_PAGE_LIMIT);
    const [limit, setLimit] = createSignal(() => {
        question();

        return first();
    });

    // store the limit with it
    const double = () => {
        const next = setLimit(2 * untrack(limit));
        stored?.write(next);
    };

    return { limit, double };
}

/** Follow a list's first rows live, as many as asked for so far. */
export function useInfiniteQuery<Row>(
    query: (limit: number) => ObjectQuery<readonly Row[]>,
): InfiniteQueryAccessor<Row> {
    // read one row more, which tells whether others follow once the read is complete
    const { limit, double } = useLimit(query);
    const read = useQuery(() => query(limit() + 1));
    const isFull = () => read().length > limit();
    const hasNext = createMemo(() => isFull() || read.status() !== "complete");
    const isFetching = () => read.status() === "pending";

    // reuse the rows of the smaller read
    const rows = createMemo((previous?: readonly Row[]): readonly Row[] =>
        reuse(previous, read().slice(0, limit())),
    );

    // read more rows where more follow
    const fetchNext = () => {
        if (untrack(isFull)) {
            double();
        }
    };

    return Object.assign(rows, {
        status: read.status,
        ready: read.ready,
        hasNext,
        isFetching,
        fetchNext,
    });
}

/** Read where the page's conditions and appearances run: for its person, in its space, now. */
export function useActionContext(): () => ActionContext {
    const actions = useContext(ActionRegistryContext);
    const environment = useEnvironment();

    return () => actions.context(environment);
}

/** Read how a type's objects look on the page, each in its own scope. */
export function useAppearance(type: ObjectType): (row: ObjectRow) => ObjectAppearance {
    // read the person once the page attaches its clients, and the locale now
    const actions = useContext(ActionRegistryContext);
    const environment = useEnvironment();
    const locale = useLocale();

    return (row) => {
        const context = { ...actions.context(environment), scope: row.scope };

        return type.appearance(row, context, locale());
    };
}

/** A client writing several calls of its types as one mutation, on the replica they share. */
export interface MutationClient {
    /** Predict several calls together and queue them as one mutation, refused as the change. */
    readonly $mutation: <Value>(
        change: ActionChange,
        run: (mutation: MutationContext) => Promise<Value>,
    ) => Submission<Value>;
}

/** Read and call some object types on their scopes' replicas, writing as one on a shared one. */
export function useClient<const Objects extends Readonly<Record<string, ObjectType>>>(
    objects: Objects,
    options: ScopeOptions = {},
): ObjectClient<Objects> & MutationClient {
    // take each type's replica, declared with the client's other types of its scope
    const mounted = useMount();
    const environment = useEnvironment();
    const types = Object.values(objects);
    const replicas = new Map(
        types.map((object) => [object, useReplica(object, options, sharing(object, types))]),
    );

    // follow the opened replicas' connections until the component goes, and tell of failed calls
    const report = useReport(options);
    const connections = new ObjectConnectionSet();
    onCleanup(() => void connections.close().catch(reportError));

    // open each type's replica on first use
    const opened = async (object: ObjectType): Promise<ObjectReplica> => {
        // wait for the replica
        const { replica } = present(replicas.get(object), `the replica of ${object.name}`)();
        const mount = mounted();
        const node = await replica;

        // follow its connection
        connections.add(node.$source.connection, mount.signal);

        return node;
    };

    // read and call on each type's node
    const source: ObjectSource = {
        clock: environment.clock,
        connection: connections.connection,
        rows: (object, read) =>
            Subscription.defer(async () => (await opened(object)).$source.rows(object, read)),
        results: (object, read) =>
            Subscription.defer(async () => (await opened(object)).$source.results(object, read)),
        find: async (object, read) => (await opened(object)).$source.find(object, read),
        get: async (object, read, references) =>
            (await opened(object)).$source.get(object, read, references),
        measure: async (object, read) => (await opened(object)).$source.measure(object, read),
        permissions: (object, target) =>
            Subscription.defer(async () =>
                (await opened(object)).$source.permissions(object, target),
            ),
        call: (object, name, input) => {
            // read the replica open now, as an action reads it once
            const node = untrack(() => opened(object));

            // box the submission, which a promise would otherwise await as the home's answer
            const called = node.then((replica) => ({
                submission: replica.$call(object, name, input),
            }));
            const answered = called.then(async ({ submission }) => await submission);

            // tell the person of a change its home refused
            report(changeOf(object, name), answered);

            return new Submission(
                called.then(({ submission }) => submission.predicted),
                answered,
            );
        },
        ask: async (object, name, input) =>
            (await untrack(() => opened(object))).$ask(object, name, input),
        upload: (object, body, input) => {
            // send it below the page's origin, to the store of the type's scope the mount has now
            const mount = untrack(mounted);
            const path = ScopePath.package(
                scopeOf(mount.context, object, options),
                object.package.id,
            );
            const cache = new DeviceCache(environment);
            const files = new ObjectFileClient({ ...mount.origin(path), environment, cache });

            return files.upload(body, input);
        },
    };

    // write several calls of the types as one mutation, on the one replica they share
    const mutation: MutationClient["$mutation"] = (change, run) => {
        // refuse a mutation of a past version
        if (options.at !== undefined) {
            throw ViewError.of(
                "MUTATION_INVALID",
                "mutation is invalid: read-only at a log position",
            );
        }

        // read the replicas open now, as a call reads its one
        const nodes = untrack(() => Promise.all([...replicas.keys()].map(opened)));
        const called = nodes.then((each) => {
            // refuse a client whose types live on several replicas, as it has no one home
            const shared = new Set(each);
            const [replica] = shared;
            if (replica === undefined || shared.size > 1) {
                const names = [...replicas.keys()].map((object) => object.name).join("', '");
                throw ViewError.of(
                    "MUTATION_INVALID",
                    `mutation of '${names}' is invalid: the types are on several replicas`,
                );
            }

            // tell the person of a mutation its home refused
            const submission = replica.$mutation(run);
            report(change, Promise.resolve(submission));

            return { submission };
        });

        return new Submission(
            called.then(({ submission }) => submission.predicted),
            called.then(async ({ submission }) => await submission),
        );
    };

    // read at the position the options ask for, refusing every call there
    const { at } = options;
    const read = at === undefined ? source : ObjectSource.at(source, at);

    // bind each type's views for the person, in the type's scope once the view mounts
    const collections = mapValues<Objects, ObjectClient<Objects>>(objects, (object) =>
        ObjectCollection.of(read, object, () => {
            const mount = mounted();

            return contextOf(mount, scopeOf(mount.context, object, options), environment);
        }),
    );

    return Object.assign(collections, { $mutation: mutation });
}

/** Read the scope a hook reads and writes: the one asked, else the one the object type lives in. */
export function scopeOf(view: ViewContext, object: ObjectType, options: ScopeOptions): string {
    // take the scope asked, a context scope by name or a scope by identifier
    const { scope } = options;
    if (typeof scope === "function") {
        return scope();
    } else if (scope !== undefined) {
        return ViewContext.scope(view, scope);
    }

    // take the view's space, which holds nested containers too
    if (object.livesInType(space)) {
        return ViewContext.scope(view, "space");
    }
    // take the account for a type living there
    else if (object.livesInType(account)) {
        return ViewContext.scope(view, "account");
    }
    // take the person for a type living there
    else if (object.livesInType(user)) {
        return ViewContext.scope(view, "user");
    }
    // refuse a type living in no scope the view has, which needs its scope given
    else {
        throw new TypeError(
            `object '${object.name}' lives in no scope of the view: must give its scope`,
        );
    }
}

/** Read where a mount's views run in a scope: for its person, now. */
function contextOf(
    mount: ViewMount,
    scope: string,
    environment: BrowserEnvironment,
): ActionContext {
    const { packageId, type, scope: home, id } = mount.context.user;
    const { installation } = mount.context;

    return {
        subject: { packageId, type, scope: home, id },
        scope,
        installation: installation.id,
        moment: Moment.of(environment),
    };
}

/** Stop a query's follow at cleanup or on the signal. */
function stopAtCleanup(query: ObjectQuery<unknown>, signal: AbortSignal): AbortSignal {
    // abort with the query's object in the reason
    const stopping = new AbortController();
    const stopped = `query of '${query.object.name}' is stopped: ${STOPPED_REASON}`;
    onCleanup(() => stopping.abort(new DOMException(stopped, "AbortError")));

    return AbortSignal.any([stopping.signal, signal]);
}

/** A followed query's latest value, or the failure that stopped its follow. */
type QueryRead<Value> =
    | { readonly status: "read"; readonly value: Value }
    | { readonly status: "failed"; readonly failure: unknown };

/** A query a view follows in the browser: its values, and how it failed. */
export class QueryState<Value> {
    /** Settles once the replica has the query whole. */
    readonly ready: Promise<void>;
    /** Whether the replica has the query whole, or why it failed. */
    readonly readiness: Accessor<QueryReadiness>;
    /** Set whether the replica has the query whole. */
    readonly #setReadiness: Setter<QueryReadiness>;
    /** Whether the query has a value. */
    readonly hasValue: Accessor<boolean>;
    /** Set whether the query has a value. */
    readonly #setHasValue: Setter<boolean>;
    /** The arrival of the first value or the failure. */
    readonly #arrival = Promise.withResolvers<void>();
    /** Wait for the arrival. */
    readonly #waiting: Accessor<void>;
    /** The latest value, or the failure that stopped the follow, absent before the first. */
    #latest: QueryRead<Value> | undefined;
    /** Follow the latest value, which changes with the readiness in one update. */
    readonly #followed: Accessor<QueryRead<Value> | undefined>;
    /** Set the latest value to follow. */
    readonly #setFollowed: Setter<QueryRead<Value> | undefined>;

    /** Start pending without a value. */
    private constructor(ready: Promise<void>) {
        // follow the readiness and the latest value
        this.ready = ready;
        [this.readiness, this.#setReadiness] = createSignal<QueryReadiness>(
            { status: "pending" },
            { ownedWrite: true },
        );
        [this.hasValue, this.#setHasValue] = createSignal(false, { ownedWrite: true });
        [this.#followed, this.#setFollowed] = createSignal<QueryRead<Value> | undefined>(
            undefined,
            { ownedWrite: true },
        );

        // wait once, however often the readers run
        this.#waiting = createMemo(() => this.#arrival.promise);
    }

    /** How the follow failed its readers, absent while they have a value or wait. */
    get failure(): object | undefined {
        return this.#latest?.status === "failed" ? this.#latest : undefined;
    }

    /** Read the latest value, waiting for the first and throwing the failure. */
    read(): Value {
        // wait for the first value
        if (this.#latest === undefined) {
            this.#waiting();
        }
        // follow the later ones
        else {
            this.#followed();
        }

        // read the latest itself, as its signal changes at the next update
        const latest = present(this.#latest, "the value of the query");
        if (latest.status === "failed") {
            throw latest.failure;
        }

        return latest.value;
    }

    /** Set the latest value or the failure. */
    #set(latest: QueryRead<Value>): void {
        // end the wait for the first one
        const isFirst = this.#latest === undefined;
        this.#latest = latest;
        if (isFirst) {
            this.#arrival.resolve();
        }
        // follow each later one
        else {
            this.#setFollowed(latest);
        }
    }

    /** Follow a query's subscription until aborted. */
    static of<Value>(
        query: ObjectQuery<Value, Value>,
        live: Subscription<Value>,
        offline: Promise<unknown>,
        signal: AbortSignal,
    ): QueryState<Value> {
        // start from the value the browser has, else from the first one watched
        const state = new QueryState<Value>(live.ready);

        // take a new value as the latest, reusing the parts equal to the latest's
        const take = (next: Value) => {
            // reuse the parts of the value before
            const latest = state.#latest;
            const before = latest?.status === "read" ? latest : undefined;
            const value = before === undefined ? next : reuse(before.value, next);

            // set a changed value
            if (before === undefined || before.value !== value) {
                state.#set({ status: "read", value });
                state.#setHasValue(true);
            }
        };

        // withhold an absent first value until it is complete or the remote goes offline
        let held: { readonly value: Value } | undefined;
        let isOffline = false;
        const offer = (snapshot: QuerySnapshot<Value>) => {
            // show the value unless held
            const { value, isComplete } = snapshot;
            const isFirst = state.#latest === undefined;
            const isWithheld = isFirst && !isComplete && !isOffline && query.isAbsent(value);
            held = isWithheld ? { value } : undefined;
            if (held === undefined) {
                take(value);
            }

            // complete with a complete value, also after a failure beside the one before
            if (isComplete && state.readiness().status !== "complete") {
                state.#setReadiness({ status: "complete" });
            }
        };
        const release = () => {
            isOffline = true;
            if (held !== undefined) {
                take(held.value);
            }
        };
        offline.then(release, () => undefined);

        // fail the status, and the readers without a value or with one the failure hides
        const fail = (error: unknown) => {
            // skip a stopped follow
            if (signal.aborted) {
                return;
            }

            // fail the readers
            if (state.#latest === undefined || isHiding(error)) {
                state.#set({ status: "failed", failure: error });
            }
            state.#setReadiness({ status: "failed", failure: error });
        };

        // fail a follow that never gets whole, only its status beside a value
        const end = (error: unknown) => {
            if (state.#latest === undefined) {
                fail(error);
            } else if (!signal.aborted && state.readiness().status === "pending") {
                state.#setReadiness({ status: "failed", failure: error });
            }
        };
        live.ready.catch(end);

        // read each value, the last one also after the follow ends
        const stop = live.listen({
            next: offer,
            error: fail,
            complete: () =>
                end(
                    ViewError.of(
                        "QUERY_UNAVAILABLE",
                        `query of '${query.object.name}' is unavailable: its follow ended`,
                    ),
                ),
        });

        // stop listening and close the query once stopped
        signal.addEventListener(
            "abort",
            () => {
                stop();
                live.close().catch(reportError);
            },
            { once: true },
        );

        return state;
    }
}

/** Report whether a failure hides the rows on the device: one about access, or a deleted scope. */
function isHiding(error: unknown): boolean {
    return HIDING_CODES.has(Failure.of(error).code);
}

/** List a client's types living in an object type's scope, whose relations its reads include. */
function sharing(object: ObjectType, types: readonly ObjectType[]): ObjectType[] {
    return object.isGlobal
        ? [object]
        : types.filter(
              (each) => !each.isGlobal && object.scopes.every((scope) => each.livesInType(scope)),
          );
}

/** Reuse the parts of a new value equal to the previous one's, plain objects and arrays deeply. */
function reuse<Value>(previous: unknown, next: Value): Value {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the shared value has the shape of the new one
    return share(previous, next) as Value;
}

/** Reuse the equal parts of a value of any shape. */
function share(previous: unknown, next: unknown): unknown {
    // reuse the same value
    if (Object.is(previous, next)) {
        return previous;
    }
    // share rows by id and other items by position, reusing the array when all are the same
    else if (Array.isArray(previous) && Array.isArray(next)) {
        const rows = new Map(previous.map((item: unknown) => [idOf(item), item]));
        const items = next.map((item: unknown, index) => {
            const id = idOf(item);

            return share(id === undefined ? previous[index] : rows.get(id), item);
        });
        const isSame =
            items.length === previous.length &&
            items.every((item, index) => item === previous[index]);

        return isSame ? previous : items;
    }
    // share each field by key, reusing the previous object when every field is the same
    else if (isPlain(previous) && isPlain(next)) {
        const keys = Object.keys(next);
        const fields = keys.map((key) => [key, share(previous[key], next[key])] as const);
        const isSame =
            keys.length === Object.keys(previous).length &&
            fields.every(([key, field]) => Object.hasOwn(previous, key) && field === previous[key]);

        return isSame ? previous : Object.fromEntries(fields);
    }
    // take any other value anew
    else {
        return next;
    }
}

/** Read the id of a row, none for any other value. */
function idOf(value: unknown): unknown {
    return isPlain(value) ? value["id"] : undefined;
}

/** Check whether a value is a plain object, which a value shares field by field. */
function isPlain(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
}
