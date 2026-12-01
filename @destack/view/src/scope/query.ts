import { account, space, user } from "@destack/account/object";
import { Moment } from "@destack/db";
import type { ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import {
    ObjectCollection,
    type ObjectClient,
    type ObjectNode,
    ObjectSource,
    type ObjectQuery,
    Submission,
    type Subscription,
} from "@destack/object/client";
import { type ContextScope, ViewContext } from "../declare/context.ts";
import { RENDER_DEADLINE } from "../declare/render.ts";
import { abortable } from "@destack/environment";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount } from "../page/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";
import { isServer } from "../solid/component.ts";

/** The span attribute with the items a query's value shows, one for a value of another shape. */
const ITEMS_ATTRIBUTE = "destack.view.items";

/** Where a hook reads and writes: a scope of the view's context, or a scope by its identifier. */
export interface ScopeOptions {
    /** The scope, by default the one the object type lives in for the view. */
    readonly scope?: ContextScope | Accessor<string>;
}

/** A followed query's local value, and whether the replica has the query whole. */
export type QueryAccessor<Value> = Accessor<Value> & {
    /** Whether the replica has the query from its server, so an empty value means none. */
    readonly isComplete: Accessor<boolean>;
};

/** Follow a collection's read live, anew whenever what it reads changes. */
export function useQuery<Value>(query: () => ObjectQuery<Value>): QueryAccessor<Value> {
    // measure each value the query shows until the frame that shows it
    const environment = useEnvironment();
    const instruments = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const render = (value: Value) => {
        const items = Array.isArray(value) ? value.length : 1;
        void instruments.span("destack.view.render", { [ITEMS_ATTRIBUTE]: items }, () =>
            environment.display.frame(),
        );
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

    // follow the query anew whenever it or what it reads changes, until the component or mount goes
    const value = createMemo(() => {
        // build the query, tracking what it reads, and stop following it on its next build
        const built = query();
        const mount = useMount();
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const signal = AbortSignal.any([stopping.signal, mount.signal]);

        return follow(built, mount.context.view, signal, render, complete);
    });

    return Object.assign(value, { isComplete });
}

/** Read and call some object types on the view's nodes of their scopes, opening any as needed. */
export function useClient<const Objects extends Readonly<Record<string, ObjectType>>>(
    objects: Objects,
    options: ScopeOptions = {},
): ObjectClient<Objects> {
    // take each type's node, using it once it is open
    const environment = useEnvironment();
    const moment = () => Moment.of(environment);
    const nodes = new Map(
        Object.values(objects).map((object) => [object, useNode(object, options)]),
    );
    const opened = async (object: ObjectType): Promise<ObjectNode> => {
        const node = present(nodes.get(object), `the node of ${object.name}`)();

        return node.kind === "open" ? node.node : await node.node;
    };

    // read and call on each type's node, following a query once its node opens
    const source: ObjectSource = {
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

            return new Submission(
                called.then(({ submission }) => submission.predicted),
                called.then(async ({ submission }) => await submission),
            );
        },
        ask: async (object, name, input) => (await opened(object)).$ask(object, name, input),
    };

    return ObjectCollection.each(source, objects, moment);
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
            yield* (await opening).watch(signal);
        },
        close: async () => {
            await (await opening).close();
        },
    };
}

/** A scope's node for a hook, held in an object since a memo of a promise awaits it. */
type ScopeNode = (
    | {
          /** The node is open. */
          readonly kind: "open";
          /** The node. */
          readonly node: ObjectNode;
      }
    | {
          /** The node is opening. */
          readonly kind: "opening";
          /** The node once it opened. */
          readonly node: Promise<ObjectNode>;
      }
) & {
    /** Aborts once the scope changes or the component goes. */
    readonly signal: AbortSignal;
};

/** Read the view's node of an object type's scope, opening a scope outside the view's context. */
export function useNode(object: ObjectType, options: ScopeOptions): Accessor<ScopeNode> {
    return createMemo(() => nodeOf(object, options, useMount()));
}

/** Take the mount's node of an object type's scope, opening one outside the view's context. */
function nodeOf(
    object: ObjectType,
    options: ScopeOptions,
    mount: ReturnType<typeof useMount>,
): ScopeNode {
    // refuse a node that does not hold the type, on first read as every read of the mount
    const held = (node: ObjectNode) => {
        if (!node.$objects.some((type) => type.same(object))) {
            throw new TypeError(`the node has no object ${object.name}`);
        }

        return node;
    };

    // stop once the scope changes, the component goes or the mount ends
    const stopping = new AbortController();
    onCleanup(() => stopping.abort());
    const signal = AbortSignal.any([stopping.signal, mount.signal]);

    // take an opened node of the scope, else open it
    const scope = scopeOf(mount.context, object, options);
    const opened = mount.clients().get(scope);
    if (opened !== undefined) {
        return { kind: "open", node: held(opened), signal };
    }

    // observe a refused open, which each reader of the node takes
    const node = mount.open(scope, signal).then(held);
    node.catch(() => undefined);

    return { kind: "opening", node, signal };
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
        return view.user.id;
    } else {
        return ViewContext.scope(view, "space");
    }
}

/** Follow one query until the signal aborts, or read it once complete in a server render. */
async function* follow<Value>(
    query: ObjectQuery<Value>,
    view: string,
    signal: AbortSignal,
    render: (value: Value) => void,
    complete: (ready: Promise<void>) => void,
): AsyncGenerator<Value> {
    // render one complete snapshot on the server, which ends the page's stream
    if (isServer) {
        const value = await readOnce(query, view, signal);
        complete(Promise.resolve());
        yield value;
    }
    // else follow it live from the local replica until aborted, complete once the replica has it
    else {
        const live = query.subscribe();
        complete(live.ready);
        try {
            for await (const value of live.watch(signal)) {
                render(value);
                yield value;
            }
        } finally {
            await live.close();
        }
    }
}

/** Read a query once on the server, refusing it once the signal aborts before it is ready. */
async function readOnce<Value>(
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
