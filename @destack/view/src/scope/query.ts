import { account, space, user } from "@destack/account/object";
import { Moment } from "@destack/db";
import {
    type ActionContext,
    type ObjectAppearance,
    type ObjectRow,
    ObjectConnectionSet,
    type ObjectConnectionState,
    type ObjectType,
} from "@destack/object";
import { mapValues, present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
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
import { t } from "@destack/locale";
import { type ContextScope, ScopePath, ViewContext } from "../declare/context.ts";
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
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";
import { isServer } from "../solid/component.ts";
import { useLocale } from "../page/locale.ts";

/** The span attribute with the items a query's value shows, one for a value of another shape. */
const ITEMS_ATTRIBUTE = "destack.view.items";
/** The message of the reason a followed query stops with. */
const STOPPED_REASON = "query is stopped: its reader built it again or went";
/** The mark a followed query takes once the replica has it whole or goes offline. */
const ANSWERED: unique symbol = Symbol("answered");

/** Where a hook reads and writes: a scope of the view's context, or a scope by its identifier. */
export interface ScopeOptions {
    /** The scope, by default the one the object type lives in for the view. */
    readonly scope?: ContextScope | Accessor<string>;
}

/** A followed query's local value, and whether the replica has the query whole. */
export type QueryAccessor<Value> = Accessor<Value> & {
    /** Whether the replica has the query from its server, so more rows may still arrive. */
    readonly isComplete: Accessor<boolean>;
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

    // know whether the replica has the query whole, anew for each query the memo builds
    const [isComplete, setComplete] = createSignal(false, { ownedWrite: true });
    let latest: Promise<void> | undefined;
    const complete = (ready: Promise<void>) => {
        latest = ready;
        setComplete(false);
        ready.then(
            () => latest === ready && setComplete(true),
            () => undefined,
        );
    };

    // build the query anew whenever what it reads changes, boxed as a memo reads a bare query once
    const built = createMemo(() => ({ query: query() }));

    // follow its plain reads until its next build, or until the component or mount goes
    const read = createMemo(
        () => {
            // follow the plain reads until the next build stops them
            const { plain } = built().query;
            const mount = mounted();
            const stopping = new AbortController();
            onCleanup(() => stopping.abort(new DOMException(STOPPED_REASON, "AbortError")));
            const signal = AbortSignal.any([stopping.signal, mount.signal]);
            const { view } = mount.context;

            return startOnRead(
                follow(plain, view, signal, render, complete, environment.scheduler),
            );
        },
        // show the server's read first, then follow the query in the browser
        { ssrSource: "hybrid" },
    );

    // shape each read into the value on its own side, as the plain read alone crosses to the page
    const value = createMemo(() => built().query.shape(read()));

    return Object.assign(value, { isComplete });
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
        // wait for the replica, then follow its connection
        const { replica } = present(replicas.get(object), `the replica of ${object.name}`)();
        const node = await replica;
        connections.add(node.$connection, mounted().signal);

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
            // box the submission, which a promise would otherwise await as the home's answer
            const called = opened(object).then((node) => ({
                submission: node.$call(object, name, input),
            }));
            const answered = called.then(async ({ submission }) => await submission);

            // tell the person of a change its home refused
            const title = object.method(name).title ?? t.context("action")`Save`;
            const key = `call-${object.package.id}/${object.name}.${name}`;
            answered.catch((error: unknown) => actions.fail({ key, title }, error));

            return new Submission(
                called.then(({ submission }) => submission.predicted),
                answered,
            );
        },
        ask: async (object, name, input) => (await opened(object)).$ask(object, name, input),
        upload: (object, body, input) => {
            // send it below the page's origin, to the store of the type's scope
            const mount = mounted();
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

    return { subject: { packageId, type, scope: home, id }, scope, moment: Moment.of(environment) };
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
        const value = await readOnce(query, view, signal);
        complete(Promise.resolve());
        yield value;
    }
    // else follow it live until aborted, counted as the world's work until its first value
    else {
        const live = Subscription.counted(query.subscribe(), scheduler);
        complete(live.ready);

        // hold an empty answer until the replica has the query whole or goes offline
        const answered = Promise.race([live.ready, query.connection.until(isOffline, signal)]);
        const answer: Promise<typeof ANSWERED> = answered.then(
            () => ANSWERED,
            () => ANSWERED,
        );
        const values = live.watch(signal);
        let isAnswered = false;
        let latest: { readonly value: Value } | undefined;

        // read each value ahead, leaving a read its reader stopped waiting for to the abort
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
            // end a follow its reader stopped, and fail any other
            if (!signal.aborted) {
                throw error;
            }
        } finally {
            // close the query
            await live.close();
        }
    }
}

/** Report whether a connection is offline. */
function isOffline(state: ObjectConnectionState): boolean {
    return state === "offline";
}

/** Report whether a query's value holds nothing: no rows, or no object. */
function isNone(value: unknown): boolean {
    return Array.isArray(value) ? value.length === 0 : value === undefined || value === null;
}

/** Start followed values at their first read, as hydration steps a generator once and leaves it. */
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

    // refuse it at the render's deadline, by what it reads
    const mount = mounted();
    const refuse = () =>
        ViewError.of(
            "RENDER_UNAVAILABLE",
            `render of view '${mount.context.view}' is unavailable: its ${read.kind} '${read.name}' is not ready after ${RENDER_DEADLINE} ms`,
        );

    return abortable(first, mount.signal, refuse);
}

/** Read a query once on the server, refusing it once the signal aborts before it is ready. */
export async function readOnce<Value>(
    query: ObjectQuery<Value>,
    view: string,
    signal: AbortSignal,
): Promise<Value> {
    // refuse the render once the deadline passes, the query's trace showing where it waited
    const live = query.subscribe();
    const refuse = () =>
        ViewError.of(
            "RENDER_UNAVAILABLE",
            `render of view '${view}' is unavailable: its query of '${query.object.name}' is not ready after ${RENDER_DEADLINE} ms`,
        );

    // read the rows once the replica has them, then close the query
    try {
        await abortable(live.ready, signal, refuse);

        return await abortable(live.read(), signal, refuse);
    } finally {
        await live.close();
    }
}
