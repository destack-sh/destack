import { account, space, user } from "@destack/account/object";
import { Moment } from "@destack/db";
import {
    type ActionContext,
    ObjectAppearance,
    type ObjectRow,
    ObjectConnectionSet,
    ObjectConnectionState,
    type ObjectType,
    ScopePath,
} from "@destack/object";
import { mapValues, present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { Failure } from "@destack/error";
import {
    ObjectCollection,
    type ObjectClient,
    ObjectFileClient,
    type ObjectReplica,
    ObjectSource,
    type ObjectQuery,
    Submission,
    Subscription,
} from "@destack/object/client";
import { type ContextScope, ViewContext } from "../declare/context.ts";
import { RENDER_DEADLINE } from "../declare/render.ts";
import { abortable } from "@destack/environment";
import { ViewError } from "../error/error.ts";
import {
    ActionRegistryContext,
    useEnvironment,
    type ViewMount,
    useMount,
} from "../page/context.ts";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { useContext } from "solid-js";
import { useReplica } from "./replica.ts";
import {
    type Accessor,
    createMemo,
    createSignal,
    isHydrating,
    onCleanup,
    untrack,
} from "../solid/reactive.ts";
import { isServer } from "../solid/component.ts";
import { useLocale } from "../page/locale.ts";

/** The span attribute with the items a query's value shows, one for a value of another shape. */
const ITEMS_ATTRIBUTE = "destack.view.items";
/** The reason a followed query stops. */
const STOPPED_REASON = "its reader built it again or went";

/** Where a hook reads and writes: a scope of the view's context, or a scope by its identifier. */
export interface ScopeOptions {
    /** The scope, by default the one the object type lives in for the view. */
    readonly scope?: ContextScope | Accessor<string>;
}

/** Whether a followed query is whole: pending, complete, or offline before it completed. */
export type QueryStatus = "pending" | "complete" | "offline";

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

    // follow its plain reads until the next build or the mount's end, waking the reads at each change
    const [valueChanges, setValueChanges] = createSignal(0, { ownedWrite: true });
    const [readinessChanges, setReadinessChanges] = createSignal(0, { ownedWrite: true });
    const follow = createMemo(() => {
        // read once on the server, else follow live in the browser
        const { plain } = built().query;
        const mount = mounted();
        if (isServer) {
            return undefined;
        }

        // follow until the next build or the mount's end, counted as the world's work until its first value
        const signal = stopAtCleanup(plain, mount.signal);
        const live = Subscription.counted(plain.subscribe(), environment.scheduler);
        const answered = Promise.race([
            live.ready,
            plain.connection.until((state) => ObjectConnectionState.isOffline(state), signal),
        ]);

        return QueryState.of(live, answered, plain.object, signal, isHydrating(), {
            value: () => setValueChanges((count) => count + 1),
            readiness: () => setReadinessChanges((count) => count + 1),
        });
    });

    // read whether the replica has the whole query, or why it failed, complete on the server
    const readiness = (): QueryReadiness => {
        readinessChanges();

        return follow()?.readiness() ?? { status: "complete" };
    };

    // read the value the browser has now, waiting only for its first local read, or once on the server
    const read = createMemo(
        () => {
            // read once complete on the server
            const state = follow();
            if (state === undefined) {
                const { plain } = built().query;
                const mount = mounted();

                return startOnRead(readOnServer(plain, mount.context.view, mount.signal));
            }

            // fail with the follow's failure, else take the value the browser has, else wait for the first
            valueChanges();
            const failed = state.failure();
            const latest = state.latest();
            if (failed !== undefined) {
                throw failed.error;
            }

            // measure each value until the frame that shows it
            if (latest === undefined) {
                return startOnRead(state.yieldFirst());
            }
            render(latest.value);

            return latest.value;
        },
        // show the server's read first, then the browser's
        { ssrSource: "hybrid" },
    );

    // follow whether the query's remote answers, in the browser only
    const connection = createMemo(
        () => {
            const current = built().query;
            const signal = stopAtCleanup(current, mounted().signal);

            return current.connection.watch(signal);
        },
        { ssrSource: "client", loadingValue: ObjectConnectionState.connecting },
    );

    // read the remote's lasting refusal, which the follow itself does not see
    const refusal = createMemo((): { readonly failure: unknown } | undefined => {
        const state = connection();

        return state.status === "offline" && !Failure.isTransient(state.failure)
            ? { failure: Failure.error(state.failure) }
            : undefined;
    });

    // read the status, throwing a failure to the reader's boundary
    const status = (): QueryStatus => {
        const ready = readiness();
        const refused = refusal();

        // throw the follow's failure
        if (ready.status === "failed") {
            throw ready.failure;
        }
        // throw the remote's refusal
        else if (refused !== undefined) {
            throw refused.failure;
        }
        // complete once the replica has the query
        else if (ready.status === "complete") {
            return "complete";
        }
        // else offline or pending as its remote is
        else {
            return ObjectConnectionState.isOffline(connection()) ? "offline" : "pending";
        }
    };

    // shape each read on its own side, as only plain reads cross to the page, throwing a refusal
    const value = createMemo(() => {
        const refused = refusal();
        if (refused !== undefined) {
            throw refused.failure;
        }

        return built().query.shape(read());
    });

    // wait for the follow of the query as built now
    const ready = () => present(follow(), "the follow of the query").ready;

    return Object.assign(value, { status, ready });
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

        return type.appearance(row, context, locale);
    };
}

/** Read and call some object types on the replicas of their scopes, opening any as needed. */
export function useClient<const Objects extends Readonly<Record<string, ObjectType>>>(
    objects: Objects,
    options: ScopeOptions = {},
): ObjectClient<Objects> {
    // take each type's replica, using it once it is open, and the mount once a read needs it
    const mounted = useMount();
    const environment = useEnvironment();
    const replicas = new Map(
        Object.values(objects).map((object) => [object, useReplica(object, options)]),
    );

    // follow the opened replicas' connections until the mount ends, and tell of refused calls
    const actions = useContext(ActionRegistryContext);
    const connections = new ObjectConnectionSet();

    // open each type's replica on first use
    const opened = async (object: ObjectType): Promise<ObjectReplica> => {
        // wait for the replica
        const { replica } = present(replicas.get(object), `the replica of ${object.name}`)();
        const mount = mounted();
        const node = await (isServer ? openOnce(replica, object, mount) : replica);

        // follow its connection
        connections.add(node.$source.connection, mount.signal);

        return node;
    };

    // read and call on each type's node, following a query once its node opens
    const source: ObjectSource = {
        connection: connections.connection,
        rows: (object, read, live) =>
            deferred(opened(object).then((node) => node.$source.rows(object, read, live))),
        results: (object, read, live) =>
            deferred(opened(object).then((node) => node.$source.results(object, read, live))),
        find: async (object, read, scope) =>
            (await opened(object)).$source.find(object, read, scope),
        get: async (object, read, references) =>
            (await opened(object)).$source.get(object, read, references),
        measure: async (object, read, scope) =>
            (await opened(object)).$source.measure(object, read, scope),
        call: (object, name, input) => {
            // read the replica open now, as an action reads it once
            const node = untrack(() => opened(object));

            // box the submission, which a promise would otherwise await as the home's answer
            const called = node.then((replica) => ({
                submission: replica.$call(object, name, input),
            }));
            const answered = called.then(async ({ submission }) => await submission);

            // tell the person of a change its home refused
            const title = object.methodTitle(name);
            const key = `call-${object.package.id}/${object.name}.${name}`;
            answered.catch((error: unknown) => actions.refuse({ key, title }, error));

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

    // bind each type's views for the person, in the type's scope once the view mounts
    return mapValues<Objects, ObjectClient<Objects>>(objects, (object) =>
        ObjectCollection.of(source, object, () => {
            const mount = mounted();

            return contextOf(mount, scopeOf(mount.context, object, options), environment);
        }),
    );
}

/** Follow a subscription that opens later, as one opened now. */
function deferred<Value>(opening: Promise<Subscription<Value>>): Subscription<Value> {
    // observe a refused open, which the subscription's reader takes, keeping what opened
    let open: Subscription<Value> | undefined;
    opening.then((opened) => (open = opened)).catch(() => undefined);
    const ready = opening.then((opened) => opened.ready);
    ready.catch(() => undefined);

    return {
        ready,
        read: async () => await (await opening).read(),
        latest: () => open?.latest(),
        watch: async function* (signal) {
            // watch once open, ending quietly when aborted first
            const opened = await opening.catch((error: unknown) => {
                if (signal.aborted) {
                    return undefined;
                }
                throw error;
            });
            if (opened !== undefined) {
                yield* opened.watch(signal);
            }
        },
        close: async () => {
            // close what opened
            const opened = await opening.catch(() => undefined);
            await opened?.close();
        },
    };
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

    // take the account or the person for a type living there alone, else the view's space, which holds nested containers too
    if (!object.livesInType(space) && object.livesInType(account)) {
        return ViewContext.scope(view, "account");
    } else if (!object.livesInType(space) && object.livesInType(user)) {
        return ViewContext.scope(view, "user");
    } else {
        return ViewContext.scope(view, "space");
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
        installation,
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

/** A query a view follows in the browser: its latest value, its first, and how it failed. */
export class QueryState<Value> {
    /** Settles with the first value. */
    readonly first: Promise<Value>;
    /** Settles once the replica has the query whole. */
    readonly ready: Promise<void>;
    /** Whether the replica has the query whole, or why it failed. */
    #readiness: QueryReadiness;
    /** The latest value, absent before the first. */
    #latest: { readonly value: Value } | undefined;
    /** The failure that stopped the follow, absent while it follows. */
    #failure: { readonly error: unknown } | undefined;

    /** Start without a value, pending unless the server's read is shown. */
    private constructor(first: Promise<Value>, ready: Promise<void>, isFromServer: boolean) {
        // start complete where the server's read shows, else pending
        this.first = first;
        this.ready = ready;
        this.#latest = undefined;
        this.#readiness = { status: isFromServer ? "complete" : "pending" };
    }

    /** Follow a subscription until aborted, waking its readers at each change, then close it. */
    static of<Value>(
        live: Subscription<Value>,
        answered: Promise<unknown>,
        object: ObjectType,
        signal: AbortSignal,
        isFromServer: boolean,
        wake: { readonly value: () => void; readonly readiness: () => void },
    ): QueryState<Value> {
        // start from the value the browser has, else from the first one watched
        const first = Promise.withResolvers<Value>();
        first.promise.catch(() => {});
        const state = new QueryState(first.promise, live.ready, isFromServer);

        // take a new value as the latest, waking the readers
        const take = (value: Value) => {
            if (state.#latest === undefined || state.#latest.value !== value) {
                state.#latest = { value };
                first.resolve(value);
                wake.value();
            }
        };

        // hold an empty value until the replica has the query whole or goes offline
        let held: { readonly value: Value } | undefined;
        let isAnswered = false;
        const offer = (value: Value) => {
            held = !isAnswered && isNone(value) ? { value } : undefined;
            if (held === undefined) {
                take(value);
            }
        };
        const answer = () => {
            isAnswered = true;
            if (held !== undefined) {
                take(held.value);
            }
        };
        answered.then(answer, answer);
        const known = live.latest();
        if (known !== undefined) {
            offer(known.value);
        }

        // complete once the replica has the query, or fail with why not
        live.ready.then(
            () => {
                state.#readiness = { status: "complete" };
                wake.readiness();
            },
            (failure: unknown) => {
                state.#readiness = { status: "failed", failure };
                wake.readiness();
            },
        );

        // keep each value until stopped, failing a follow whose replica closed
        const follow = async () => {
            for await (const value of Subscription.values(live, signal)) {
                offer(value);
            }
            signal.throwIfAborted();
            throw ViewError.of(
                "QUERY_UNAVAILABLE",
                `query of '${object.name}' is unavailable: its replica closed`,
            );
        };

        // keep a failure for the reader unless stopped, then close the query
        follow()
            .catch((error: unknown) => {
                // leave a stopped follow
                if (signal.aborted) {
                    return;
                }

                // fail the first read, or wake a reader of a value
                state.#failure = { error };
                if (state.#latest === undefined) {
                    first.reject(error);
                } else {
                    wake.value();
                }
            })
            .then(async () => await live.close())
            .catch(reportError);

        return state;
    }

    /** Yield the first value, as a stream hydration steps once. */
    async *yieldFirst(): AsyncGenerator<Value> {
        yield await this.first;
    }

    /** Read the latest value, absent before the first. */
    latest(): { readonly value: Value } | undefined {
        return this.#latest;
    }

    /** Read whether the replica has the query whole, or why it failed. */
    readiness(): QueryReadiness {
        return this.#readiness;
    }

    /** Read the failure that stopped the follow, absent while it follows. */
    failure(): { readonly error: unknown } | undefined {
        return this.#failure;
    }
}

/** Report whether a query's value holds nothing: no rows, or no object. */
function isNone(value: unknown): boolean {
    return Array.isArray(value) ? value.length === 0 : value === undefined || value === null;
}

/** Start followed values at their first read, as hydration steps a generator once then drops it. */
export function startOnRead<Value>(values: AsyncIterable<Value>): AsyncIterable<Value> {
    return { [Symbol.asyncIterator]: () => values[Symbol.asyncIterator]() };
}

/** Follow every value in the browser, and take the first on the server by the render's deadline. */
export function firstOnServer<Value>(
    values: AsyncIterable<Value>,
    mounted: Accessor<ViewMount>,
    read: { readonly kind: string; readonly name: string },
): AsyncIterable<Value> | Promise<Value> {
    // follow every value in the browser
    if (!isServer) {
        return startOnRead(values);
    }

    // take the first value and close the rest
    const first = (async () => {
        for await (const value of values) {
            return value;
        }

        throw new TypeError("a followed value ended without a first value");
    })();

    // report it at the render's deadline, else stop with the render's reason
    const mount = mounted();

    return abortable(first, mount.signal).catch(async (error: unknown) => {
        expire(
            mount.signal,
            error,
            `render of view '${mount.context.view}' is unavailable: its ${read.kind} '${read.name}' is not ready after ${RENDER_DEADLINE} ms`,
        );

        return await pending<Value>();
    });
}

/** Read a query once on the server, at the first read of the stream. */
async function* readOnServer<Value>(
    query: ObjectQuery<Value>,
    view: string,
    signal: AbortSignal,
): AsyncGenerator<Value> {
    yield await readOnce(query, view, signal);
}

/** Read a query once on the server. */
export async function readOnce<Value>(
    query: ObjectQuery<Value>,
    view: string,
    signal: AbortSignal,
): Promise<Value> {
    // read the rows once the replica has them
    const live = query.subscribe();
    try {
        await abortable(live.ready, signal);

        return await abortable(live.read(), signal);
    } catch (error: unknown) {
        expire(
            signal,
            error,
            `render of view '${view}' is unavailable: its query of '${query.object.name}' is not ready after ${RENDER_DEADLINE} ms`,
        );
    } finally {
        await live.close();
    }

    // leave it pending
    return await pending<Value>();
}

/** Wait for a type's replica on the server. */
async function openOnce(
    replica: Promise<ObjectReplica>,
    object: ObjectType,
    mount: ViewMount,
): Promise<ObjectReplica> {
    // take the replica once open
    try {
        return await abortable(replica, mount.signal);
    } catch (error: unknown) {
        expire(
            mount.signal,
            error,
            `render of view '${mount.context.view}' is unavailable: its replica of '${object.name}' is not open after ${RENDER_DEADLINE} ms`,
        );
    }

    // leave it pending
    return await pending<ObjectReplica>();
}

/** Report a read pending at the render's deadline, else fail. */
function expire(signal: AbortSignal, error: unknown, read: string): void {
    // fail on another reason
    if (!ViewError.is(signal.reason, "RENDER_UNAVAILABLE")) {
        throw error;
    }

    // report the read
    globalThis.reportError(ViewError.of("RENDER_UNAVAILABLE", read));
}

/** Wait forever. */
async function pending<Value>(): Promise<Value> {
    return await Promise.withResolvers<Value>().promise;
}
