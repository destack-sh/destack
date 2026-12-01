import { account, space, user } from "@destack/account/object";
import { type Method, type MutationName, type ObjectType } from "@destack/object";
import { type JsonObject, mapValues, present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import {
    type Mutator,
    type ObjectNode,
    type ObjectQueries,
    ObjectQueryBuilder,
    type RelationalQuery,
    type Subscriber,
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

/** Follow a query of some object types live, on the view's node of the queried type's scope. */
export function useQuery<const Objects extends Readonly<Record<string, ObjectType>>, Value>(
    objects: Objects,
    query: (builders: ObjectQueries<Objects>) => RelationalQuery<Value>,
    options: ScopeOptions = {},
): QueryAccessor<Value> {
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

    // follow the query anew whenever it or what it reads changes
    const value = createMemo(() => {
        // build the query over the node it reads on, tracking what it reads
        let node: ObjectNode | undefined;
        const current = () => present(node, "the query's node");
        const subscriber: Subscriber = {
            rows: (object, read, live) => current().subscriber.rows(object, read, live),
            results: (object, read, live) => current().subscriber.results(object, read, live),
        };
        const built = query(ObjectQueryBuilder.of(subscriber, objects));

        // follow it on its type's node until it or what it reads changes, or the component goes
        const mount = useMount();
        const scoped = nodeOf(built.object, options, mount);
        const { view } = mount.context;
        if (scoped.kind === "open") {
            node = scoped.node;

            return follow(built, { node, view }, scoped.signal, render, complete);
        }

        // else follow it once the node opens, as the mount's clients replace the opening node
        const opening = scoped.node.then((opened) => {
            node = opened;

            return opened;
        });

        // observe a refused open, which a rerun of the memo may abandon
        opening.catch(() => undefined);

        return following(opening, built, view, scoped.signal, render, complete);
    });

    return Object.assign(value, { isComplete });
}

/** Follow a query once its node opens. */
async function* following<Value>(
    opening: Promise<ObjectNode>,
    query: RelationalQuery<Value>,
    view: string,
    signal: AbortSignal,
    render: (value: Value) => void,
    complete: (ready: Promise<void>) => void,
): AsyncGenerator<Value, void> {
    const node = await opening;
    yield* follow(query, { node, view }, signal, render, complete);
}

/** Call an object type's mutating method on the view's node of its scope, predicted there first. */
export function useMutation<Object extends ObjectType, Name extends MutationName<Object>>(
    object: Object,
    name: Name,
    options: ScopeOptions = {},
): Mutator<Object>[Name] {
    // call on the current node, once it opened where it opens later
    const nodes = useNode(object, options);
    const run = async (input: JsonObject) => {
        const node = await nodes().node;

        return node.call(object, name, input);
    };

    // build the method's mutator, as a node's mutate does
    const method = present(object.methods[name], `the method '${name}' of '${object.name}'`);

    return mapValues<Readonly<Record<string, Method>>, Mutator<Object>>(
        { [name]: method },
        () => (input: JsonObject) => {
            // take the node's prediction and confirmation once the call reached it
            const submitted = run(input);
            const confirmed = submitted.then((submission) => submission.confirmed);
            confirmed.catch(() => {});

            return { predicted: submitted.then((submission) => submission.predicted), confirmed };
        },
    )[name];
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
        if (!node.objects.some((type) => type.same(object))) {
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

    return { kind: "opening", node: mount.open(scope, signal).then(held), signal };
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
    query: RelationalQuery<Value>,
    read: { readonly node: ObjectNode; readonly view: string },
    signal: AbortSignal,
    render: (value: Value) => void,
    complete: (ready: Promise<void>) => void,
): AsyncGenerator<Value> {
    // render one complete snapshot on the server, which ends the page's stream
    if (isServer) {
        const value = await readOnce(query, read, signal);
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

/** Read a query once on the server, refusing it at the step it is at once the signal aborts. */
async function readOnce<Value>(
    query: RelationalQuery<Value>,
    { node, view }: { readonly node: ObjectNode; readonly view: string },
    signal: AbortSignal,
): Promise<Value> {
    // step past access once the node holds the caller's access rows
    const live = query.subscribe();
    let step = "read access";
    node.ready.then(
        () => {
            step = step === "read access" ? "replicate query" : step;
        },
        () => undefined,
    );

    // refuse the read at its step once the signal aborts
    const refuse = () =>
        ViewError.of(
            "RENDER_UNAVAILABLE",
            `render of view '${view}' is unavailable: its query of '${query.object.name}' in scope '${node.scope}' is still at step '${step}' after ${RENDER_DEADLINE} ms`,
        );

    // read the rows once the replica has them, then close the query
    try {
        await abortable(live.ready, signal, refuse);
        step = "read rows";

        return await abortable(live.read(), signal, refuse);
    } finally {
        await live.close();
    }
}
