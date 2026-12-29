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
import { type CallErrorCode, Failure } from "@destack/error";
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
import { ViewError } from "../error/error.ts";
import type { ActionChange } from "../page/action.ts";
import { PreviewCaptureContext } from "../page/preview.ts";
import {
    ActionRegistryContext,
    QueryRetryContext,
    useEnvironment,
    type ViewMount,
    useMount,
} from "../page/context.ts";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { from, useContext } from "solid-js";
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
/** The codes of failures that end the person's access to a query's rows. */
const DENIED_CODES: ReadonlySet<CallErrorCode> = new Set([
    "FORBIDDEN",
    "NOT_FOUND",
    "UNAUTHORIZED",
]);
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

/** Whether a query is whole: pending, complete, offline before then, or failed since. */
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

    // follow it anew once it answers after a failure
    const retry = useContext(QueryRetryContext);
    const [answers, setAnswers] = createSignal(0, { ownedWrite: true });

    // forget a question's failure with it
    const forget = (asked: ObjectQuery<unknown>) => {
        retry?.fault.forget(asked);
        retry?.denial.forget(asked);
    };
    createMemo(() => {
        const { plain } = question();
        onCleanup(() => forget(plain));
    });

    // follow its plain reads until the next question or the mount's end
    const follow = createMemo((previous?: QueryState<unknown>) => {
        // follow until the next question or the mount's end, as the world's work until its first value
        const { plain } = question();
        answers();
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

        // open it again after a failure, among those that failed alike
        const state = QueryState.of(plain, live, offline, signal, previous);
        const reopen = (failure: Failure) => {
            // move to the others once the failure ends or gives access
            const isDenial = isDenied(failure);
            const moving = new AbortController();
            const waiting = isDenial ? retry?.denial : retry?.fault;
            const reader = {
                answer: () => void setAnswers((count) => count + 1),
                fail: (next: Failure) => {
                    state.fail(Failure.error(next));
                    if (isDenied(next) !== isDenial) {
                        moving.abort();
                        reopen(next);
                    }
                },
                hasValue: () => untrack(state.hasValue),
            };
            waiting?.add(plain, failure, reader, AbortSignal.any([signal, moving.signal]));
        };
        state.failure.then(reopen).catch(reportError);

        // forget the failure once the follow is whole
        state.whole.then(() => forget(plain)).catch(reportError);

        return state;
    });

    // read whether the replica has the whole query, or why it failed
    const readiness = (): QueryReadiness => follow().readiness();

    // follow whether the query's remote answers
    const connection = createMemo(() => {
        const current = question().plain;
        const signal = stopAtCleanup(current, mounted().signal);

        return current.connection.watch(signal);
    });

    // read why the query has nothing to show: the follow's failure without a value, or the
    //  remote's lasting refusal, also of a replica that does not fail on it
    const refusal = createMemo((): { readonly failure: unknown } | undefined => {
        // take the failure of the follow, else of its remote
        const { readiness: followed, hasValue } = follow();
        const ready = followed();
        const refused = ObjectConnectionState.refusal(connection());
        const failure = ready.status === "failed" ? ready.failure : refused;

        // leave a value the person may still read
        const isShown = failure === undefined || (hasValue() && !isDenied(Failure.of(failure)));

        // tell the boundaries of a failure that ends by itself
        if (!isShown && ready.status === "failed" && failure instanceof Error) {
            retry?.errors.add(failure);
        }

        return isShown ? undefined : { failure };
    });

    // read each value of the follow
    const read = createMemo(() => {
        // throw a failure to who reads the rows
        const state = follow();
        const refused = refusal();
        if (refused !== undefined) {
            throw refused.failure;
        }

        // measure each value until the frame that shows it
        return from({
            subscribe: (observer: QueryObserver<unknown>) =>
                state.subscribe({
                    next: (value) => {
                        render(value);
                        observer.next(value);
                    },
                    // leave a failure to the refusal, which keeps the rows a fault leaves
                    error: () => undefined,
                }),
        });
    });

    // read the status, leaving the failure to who reads the rows
    const status = (): QueryStatus => {
        // failed while its rows, if any, wait for the next answer
        const { status: ready } = readiness();
        if (ready === "failed" || refusal() !== undefined) {
            return "failed";
        }
        // complete once the replica has the query
        else if (ready === "complete") {
            return "complete";
        }
        // else offline or pending as its remote is
        else {
            return ObjectConnectionState.isOffline(connection()) ? "offline" : "pending";
        }
    };

    // lay the previews over each read
    const actions = useContext(ActionRegistryContext);
    const isCaptured = useContext(PreviewCaptureContext);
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

/** Read how many rows a query asks for: the first page's again for each question it asks. */
export function useLimit(query: (limit: number) => ObjectQuery<unknown>): {
    /** The rows it asks for. */
    readonly limit: Accessor<number>;
    /** Ask for twice as many rows, so reading them all costs twice their number at most. */
    readonly double: () => void;
} {
    // start over once the query asks another question
    const question = createMemo(() => ({ query: query(DEFAULT_PAGE_LIMIT) }), {
        equals: (one, other) => one.query.isSame(other.query),
    });
    const [limit, setLimit] = createSignal(() => {
        question();

        return DEFAULT_PAGE_LIMIT;
    });

    return { limit, double: () => void setLimit(2 * untrack(limit)) };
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
        connection: connections.connection,
        rows: (object, read) =>
            Subscription.defer(async () => (await opened(object)).$source.rows(object, read)),
        results: (object, read) =>
            Subscription.defer(async () => (await opened(object)).$source.results(object, read)),
        find: async (object, read) => (await opened(object)).$source.find(object, read),
        get: async (object, read, references) =>
            (await opened(object)).$source.get(object, read, references),
        measure: async (object, read) => (await opened(object)).$source.measure(object, read),
        check: (object, check) =>
            Subscription.defer(async () => (await opened(object)).$source.check(object, check)),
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
            const files = new ObjectFileClient({ ...mount.origin(path), environment });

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
    const read =
        at === undefined
            ? source
            : ObjectSource.moment(ObjectSource.at(source, at), () => Moment.of(environment));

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

/** The observer of a query's values and its failure. */
interface QueryObserver<Value> {
    /** Take the next value. */
    readonly next: (value: Value) => void;
    /** Take the failure that stopped the follow. */
    readonly error: (error: unknown) => void;
}

/** A query a view follows in the browser: its values, and how it failed. */
export class QueryState<Value> {
    /** Settles once the replica has the query whole. */
    readonly ready: Promise<void>;
    /** Whether the replica has the query whole, or why it failed. */
    readonly readiness: Accessor<QueryReadiness>;
    /** Set whether the replica has the query whole. */
    readonly #setReadiness: Setter<QueryReadiness>;
    /** Whether it has a value to show. */
    readonly hasValue: Accessor<boolean>;
    /** Set whether it has a value to show. */
    readonly #setValue: Setter<boolean>;
    /** Settles once the follow fails, also while its value stays. */
    readonly failure: Promise<Failure>;
    /** Settles once the follow has its whole value, never for one that fails before. */
    readonly whole: Promise<void>;
    /** Settle the whole value. */
    readonly #complete: () => void;
    /** Settle the failure. */
    readonly #settle: (failure: Failure) => void;
    /** The query. */
    readonly #query: ObjectQuery<Value, Value>;
    /** Aborts once its reader goes. */
    readonly #signal: AbortSignal;
    /** Whether its reader shows a value: its own, or the last question's until then. */
    #isShown: boolean;
    /** The latest value, absent before the first. */
    #latest: { readonly value: Value } | undefined;
    /** The observers of each next value and the failure. */
    readonly #observers = new Set<QueryObserver<Value>>();
    /** The failure its readers take in place of a value, absent while they have one. */
    #failure: { readonly error: unknown } | undefined;

    /** Start without a value, pending unless the server's read is shown. */
    private constructor(
        query: ObjectQuery<Value, Value>,
        ready: Promise<void>,
        isShown: boolean,
        signal: AbortSignal,
    ) {
        // start complete where the server's read shows, else pending
        this.#query = query;
        this.ready = ready;
        this.#signal = signal;
        this.#isShown = isShown;
        [this.readiness, this.#setReadiness] = createSignal<QueryReadiness>(
            { status: "pending" },
            { ownedWrite: true },
        );
        [this.hasValue, this.#setValue] = createSignal(false, { ownedWrite: true });
        const whole = Promise.withResolvers<void>();
        this.whole = whole.promise;
        this.#complete = whole.resolve;
        const failure = Promise.withResolvers<Failure>();
        this.failure = failure.promise;
        this.#settle = failure.resolve;
    }

    /** Subscribe to each value and the failure, until the returned stop. */
    subscribe(observer: QueryObserver<Value>): () => void {
        // tell the latest value or the failure, then each next one
        const latest = this.#latest;
        const failed = this.#failure;
        if (failed !== undefined) {
            observer.error(failed.error);
        } else if (latest !== undefined) {
            observer.next(latest.value);
        }
        this.#observers.add(observer);

        return () => void this.#observers.delete(observer);
    }

    /** Take a failure of the follow or of a later opening, unless stopped. */
    fail(error: unknown): void {
        // leave a stopped one, and one that failed without a value
        if (this.#signal.aborted || this.#failure !== undefined) {
            return;
        }

        // take away a value the person may no longer read, or its absence
        const isReadable = this.#latest !== undefined && !isDenied(Failure.of(error));
        if (!isReadable) {
            this.#latest = undefined;
            this.#setValue(false);
            this.#failure = { error };
            this.#observers.forEach((observer) => observer.error(error));
        }

        // tell the status
        this.#setReadiness({ status: "failed", failure: error });
        this.#settle(Failure.of(error));
    }

    /** Follow a query's subscription until aborted, in place of the last question's. */
    static of<Value>(
        query: ObjectQuery<Value, Value>,
        live: Subscription<Value>,
        offline: Promise<unknown>,
        signal: AbortSignal,
        previous?: QueryState<Value>,
    ): QueryState<Value> {
        // start from the value the browser has, else from the first one watched
        const state = new QueryState<Value>(
            query,
            live.ready,
            previous !== undefined && previous.#isShown,
            signal,
        );

        // start from the last value of the same question
        if (previous !== undefined && previous.#query.isSame(query)) {
            state.#latest = previous.#latest;
            state.#setValue(state.#latest !== undefined);
        }

        // take a new value as the latest, reusing the parts equal to the latest's
        let isFollowed = false;
        const take = (next: Value) => {
            // tell a value of its own from the last follow's
            isFollowed = true;

            // show it where it changed
            const latest = state.#latest;
            const value = latest === undefined ? next : reuse(latest.value, next);
            if (latest === undefined || latest.value !== value) {
                state.#latest = { value };
                state.#isShown = true;
                state.#setValue(true);
                state.#observers.forEach((observer) => observer.next(value));
            }
        };

        // withhold an empty first value until it is complete or the remote goes offline
        let held: { readonly value: Value } | undefined;
        let isOffline = false;
        const offer = (snapshot: QuerySnapshot<Value>) => {
            // show the value unless held
            const { value, isComplete } = snapshot;
            const isWithheld = !state.#isShown && !isComplete && !isOffline && query.isEmpty(value);
            held = isWithheld ? { value } : undefined;
            if (held === undefined) {
                take(value);
            }

            // complete with the first complete value
            if (isComplete && state.readiness().status === "pending") {
                state.#setReadiness({ status: "complete" });
                state.#complete();
            }
        };
        const release = () => {
            isOffline = true;
            if (held !== undefined) {
                take(held.value);
            }
        };
        offline.then(release, () => undefined);

        // fail a follow that never gets whole while it has no value of its own
        live.ready.catch((error: unknown) => {
            if (!isFollowed) {
                state.fail(error);
            }
        });

        // take the latest value and each next one as the client takes it, failing a closed replica
        const stop = live.listen({
            next: offer,
            error: (error) => state.fail(error),
            complete: () =>
                state.fail(
                    ViewError.of(
                        "QUERY_UNAVAILABLE",
                        `query of '${query.object.name}' is unavailable: its replica closed`,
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

/** Report whether a failure ends the person's access to the rows. */
function isDenied({ code }: Failure): boolean {
    return DENIED_CODES.has(code);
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
