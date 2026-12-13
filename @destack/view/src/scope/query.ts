import { account, space, user } from "@destack/account/object";
import { Moment } from "@destack/db";
import {
    type ActionContext,
    ObjectAppearance,
    type ObjectRow,
    Numbered,
    ObjectConnectionSet,
    ObjectConnectionState,
    type ObjectType,
    ScopePath,
} from "@destack/object";
import { mapValues, present, schema } from "@destack/schema";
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
import { abortable, type Scheduler } from "@destack/environment";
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
/** The mark a followed query takes once the replica has it whole or goes offline. */
const ANSWERED: unique symbol = Symbol("answered");

/** Where a hook reads and writes: a scope of the view's context, or a scope by its identifier. */
export interface ScopeOptions {
    /** The scope, by default the one the object type lives in for the view. */
    readonly scope?: ContextScope | Accessor<string>;
}

/** Whether a followed query is whole: pending, complete, or offline before it completed. */
export type QueryStatus = "pending" | "complete" | "offline";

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

    // track whether the replica has the whole query, or why it failed
    const [readiness, setReadiness] = createSignal<
        | { readonly status: "pending" | "complete" }
        | { readonly status: "failed"; readonly failure: unknown }
    >({ status: isServer || isHydrating() ? "complete" : "pending" }, { ownedWrite: true });
    let latest: Promise<void> | undefined;
    const complete = (ready: Promise<void>) => {
        latest = ready;
        setReadiness({ status: "pending" });
        ready.then(
            () => latest === ready && setReadiness({ status: "complete" }),
            (failure: unknown) => latest === ready && setReadiness({ status: "failed", failure }),
        );
    };

    // build the query in a box, as a memo awaits a bare thenable
    const built = createMemo(() => ({ query: query() }));

    // follow its plain reads until the next build or the mount's end
    const read = createMemo(
        () => {
            // stop a browser's follow at the next build, a server's read with the render
            const { plain } = built().query;
            const mount = mounted();
            const signal = isServer ? mount.signal : stopAtCleanup(plain, mount.signal);
            const { view } = mount.context;

            return startOnRead(
                follow(plain, view, signal, render, complete, environment.scheduler),
            );
        },
        // show the server's read first, then follow the query in the browser
        { ssrSource: "hybrid" },
    );

    // follow whether the query's remote answers, in the browser only
    const connection = createMemo(
        () => {
            const followed = built().query;
            const signal = stopAtCleanup(followed, mounted().signal);

            return followed.connection.watch(signal);
        },
        { ssrSource: "client", loadingValue: ObjectConnectionState.connecting },
    );

    // read why the query cannot complete: a failed readiness, or a lasting refusal of its remote
    const failure = createMemo((): { readonly failure: unknown } | undefined => {
        const ready = readiness();
        const state = connection();

        // the follow failed
        if (ready.status === "failed") {
            return ready;
        }
        // the remote refuses for good
        else if (state.status === "offline" && !Failure.isTransient(state.failure)) {
            return { failure: Failure.error(state.failure) };
        }
        // no failure
        else {
            return undefined;
        }
    });

    // read the status, throwing a failure to the reader's boundary
    const status = (): QueryStatus => {
        const failed = failure();

        // throw a failure
        if (failed !== undefined) {
            throw failed.failure;
        }
        // complete once the replica has the query
        else if (readiness().status === "complete") {
            return "complete";
        }
        // else offline or pending as its remote is
        else {
            return ObjectConnectionState.isOffline(connection()) ? "offline" : "pending";
        }
    };

    // shape each read on its own side, as only plain reads cross to the page, throwing a failure
    const value = createMemo(() => {
        const failed = failure();
        if (failed !== undefined) {
            throw failed.failure;
        }

        return built().query.shape(read());
    });

    // wait for the follow of the query as built now
    const ready = () => present(latest, "the follow of the query");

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

/** Read the identifiers people use for a type's objects, such as LAUNCH-214, with live keys. */
export function useIdentifier(type: ObjectType): (row: ObjectRow) => string {
    // follow the objects giving the keys, such as projects, when identifiers have a key
    const keyType = type.numbering === undefined ? undefined : Numbered.keyType(type);
    const client = keyType === undefined ? undefined : useClient({ key: keyType });
    const keys = client === undefined ? undefined : useQuery(() => client.key.findMany({}));
    const byId = createMemo(
        () => new Map(keys?.().map((row) => [schema.string().parse(row["id"]), row]) ?? []),
    );

    return (row) => {
        // read the key from the row's key object up through its parents, else the default
        const key = type.numbering === undefined ? undefined : Numbered.keyOf(type, row, byId());

        return ObjectAppearance.identifier(type, row, key);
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
        connections.add(node.$connection, mount.signal);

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
    // observe a refused open, which the subscription's reader takes
    opening.catch(() => undefined);
    const ready = opening.then((opened) => opened.ready);
    ready.catch(() => undefined);

    return {
        ready,
        read: async () => await (await opening).read(),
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

/** Follow one query until the signal aborts, or read it once complete in a server render. */
export async function* follow<Value>(
    query: ObjectQuery<Value>,
    view: string,
    signal: AbortSignal,
    render: (value: Value) => void,
    complete: (ready: Promise<void>) => void,
    scheduler: Scheduler,
): AsyncGenerator<Value> {
    // render one complete snapshot on the server, which ends the page's stream
    if (isServer) {
        yield await readOnce(query, view, signal);
    }
    // else follow it live until aborted, counted as the world's work until its first value
    else {
        const live = Subscription.counted(query.subscribe(), scheduler);
        complete(live.ready);

        // hold an empty answer until the replica has the query whole or goes offline
        const answered = Promise.race([
            live.ready,
            query.connection.until((state) => ObjectConnectionState.isOffline(state), signal),
        ]);
        const answer: Promise<typeof ANSWERED> = answered.then(
            () => ANSWERED,
            () => ANSWERED,
        );
        const values = Subscription.values(live, signal);
        let isAnswered = false;
        let latest: { readonly value: Value } | undefined;

        // read ahead, catching a read left pending at a stop
        const read = () => {
            const reading = values.next();
            reading.catch(() => undefined);

            return reading;
        };
        let next = read();
        try {
            // take each value, and the answer once it comes
            for (;;) {
                const step = await (isAnswered ? next : Promise.race([next, answer]));

                // show the held value once answered
                if (step === ANSWERED) {
                    isAnswered = true;
                    if (latest !== undefined) {
                        render(latest.value);
                        yield latest.value;
                    }
                }
                // fail a view still following once its replica closed
                else if (step.done === true) {
                    signal.throwIfAborted();
                    throw ViewError.of(
                        "QUERY_UNAVAILABLE",
                        `query of '${query.object.name}' is unavailable: its replica closed`,
                    );
                }
                // show rows as they arrive, and nothing only once it is known
                else {
                    next = read();
                    latest = { value: step.value };
                    if (isAnswered || !isNone(step.value)) {
                        render(step.value);
                        yield step.value;
                    }
                }
            }
        } catch (error) {
            // fail unless the reader stopped
            if (!signal.aborted) {
                throw error;
            }
        } finally {
            // close the query
            await live.close();
        }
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
