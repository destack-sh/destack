import { type Environment, MemoryWebSocket } from "@destack/environment";
import { principal } from "@destack/access";
import { account, space } from "@destack/account/object";
import { WasmClient } from "@destack/db/browser";
import { SqliteDatabase } from "@destack/db/sqlite";
import { CallStep, ObjectType } from "@destack/object";
import { ObjectConnection, ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, type JsonValue, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { Scope } from "@destack/sync";
import { CONTEXT_SCOPES, type ViewContext } from "../declare/context.ts";
import type { View } from "../declare/view.ts";
import { type Component, type JSX, createComponent } from "../solid/component.ts";
import { Loading } from "../solid/flow.ts";
import { createMemo, onCleanup } from "../solid/reactive.ts";
import { useEnvironment, type ViewMount, ViewMountContext } from "../page/context.ts";
import { type ActionRegistry, useActions } from "../page/action.ts";
import type { ActionDeclaration } from "../palette/keybinding.ts";

/** The sample space a sample view opens in. */
const SAMPLE_SPACE = "space-01996ab0-0000-7000-8000-00000000e001";

/** The sample person's home. */
const SAMPLE_HOME = "space-01996ab0-0000-7000-8000-00000000e002";

/** The sample universe's origin, the platform's own. */
const SAMPLE_UNIVERSE = "https://destack.app";

/** The image of the sample page's build: the SHA-256 digest of no bytes. */
const SAMPLE_BUILD = Digest.parse(
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);

/** The account of the sample space. */
const SAMPLE_ACCOUNT = "account-01996ab0-0000-7000-8000-00000000e003";

/** The sample person. */
const SAMPLE_USER = "user-01996ab0-0000-7000-8000-00000000e004";

/** The installation serving the sample view. */
const SAMPLE_INSTALLATION = "installation-01996ab0-0000-7000-8000-00000000e005";

/** The address of the sample space's packages, which never answer. */
const OFFLINE = { url: "https://sample.invalid", fetch: () => new Promise<Response>(() => {}) };

/** What a sample view renders. */
interface ViewSampleProperties {
    /** The view to render. */
    readonly view: View;
    /** The object types of the packages the view opens, which its scopes store. */
    readonly objects: readonly ObjectType[];
    /** The calls made in its scopes once they open, each the person's own local change. */
    readonly calls: readonly CallStep[];
    /** The actions its package declares, offered on the types it opens. */
    readonly actions: readonly ActionDeclaration[];
}

/** Render a view offline over its scopes, each in memory, after the calls its scenario makes. */
export function ViewSample(properties: ViewSampleProperties): JSX.Element {
    // open the scopes and load the view's component as the world's work, closing the scopes on unmount
    const environment = useEnvironment();
    const actions = useActions();
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const opened = createMemo(() =>
        environment.scheduler.task(() =>
            openSample(properties, actions, environment, closing.signal),
        ),
    );

    return createComponent(Loading, {
        get children() {
            const { component, mount } = opened();

            return createComponent(ViewMountContext, {
                value: mount,
                get children() {
                    return createComponent(component, {});
                },
            });
        },
    });
}

/** Open a view's scopes in memory and load its component. */
async function openSample(
    properties: ViewSampleProperties,
    actions: ActionRegistry,
    environment: Environment,
    signal: AbortSignal,
): Promise<{ readonly component: Component; readonly mount: ViewMount }> {
    // name the sample person in the sample space
    const { view } = properties;
    const context: ViewContext = {
        installation: SAMPLE_INSTALLATION,
        space: SAMPLE_SPACE,
        account: SAMPLE_ACCOUNT,
        home: SAMPLE_HOME,
        view: view.name,
        build: SAMPLE_BUILD,
        base: "",
        universe: SAMPLE_UNIVERSE,
        catalogs: [],
        user: principal.user.reference(Scope.universe.id, SAMPLE_USER),
    };

    // open each scope the context opens
    const clients = new Map<string, DeviceReplica>();
    const types = new Map<string, readonly ObjectType[]>();
    for (const name of CONTEXT_SCOPES) {
        const lives = name === "account" ? account : space;
        const opened = properties.objects.filter((object) => object.livesInType(lives));
        const scope = context[name];
        if (opened.length > 0 && scope !== undefined) {
            clients.set(scope, await openScope(scope, opened, context.user, environment, signal));
            types.set(scope, opened);
        }
    }

    // make each call in the scope holding its type, binding its output, as the sample person
    const outputs = new Map<string, JsonValue[]>();
    for (const call of properties.calls) {
        const { type, method } = CallStep.target(call.call);
        const [scope, object] = present(
            [...types].flatMap(([key, opened]) => {
                const found = opened.find((each) => each.name === type);
                return found === undefined ? [] : [[key, found] as const];
            })[0],
            `the scope of view '${view.name}' holding '${type}'`,
        );
        const input = CallStep.input(call.input, outputs, () => context.user);
        const client = present(clients.get(scope), `the client of scope '${scope}'`);
        const output = schema.json().parse(await client.$call(object, method, input).predicted);
        if (call.bind !== undefined) {
            outputs.set(call.bind, [...(outputs.get(call.bind) ?? []), output]);
        }
    }

    // open the person's scope with their settings, which the view's components read and write, without a device's
    const person = await openScope(context.user.id, [setting], context.user, environment, signal);
    clients.set(context.user.id, person);

    // offer the package's actions on the view's types until it closes
    for (const declaration of properties.actions) {
        const action = view.action(declaration);
        if (action !== undefined) {
            signal.addEventListener("abort", actions.offer(action), { once: true });
        }
    }
    actions.attach({ clients, scope: SAMPLE_SPACE });

    // mount the declared packages offline beside the scopes
    const packages = new Map(view.packages.map((handle) => [handle.id, OFFLINE]));
    const { FALLBACKS } = await import("../page/fallback.tsx");
    const component = await view.load(FALLBACKS);

    return {
        component,
        mount: {
            context,
            clients: () => clients,
            signal,
            open: (scope, closing) =>
                openScope(
                    scope,
                    properties.objects.filter((object) => object.livesInType(space)),
                    context.user,
                    environment,
                    closing,
                ),
            packages,
            origin: () => OFFLINE,
            connect: (path, scope) =>
                ObjectConnection.open({
                    scope,
                    url: ObjectConnection.url(`${OFFLINE.url}${path}`),
                    websocket: (url) =>
                        new MemoryWebSocket(
                            url,
                            () => {},
                            () => {},
                        ),
                    environment,
                }),
        },
    };
}

/** Open one scope's objects in an in-memory database whose service never answers. */
async function openScope(
    scope: string,
    objects: readonly ObjectType[],
    caller: ViewContext["user"],
    environment: Environment,
    signal: AbortSignal,
): Promise<DeviceReplica> {
    // keep the objects in memory, keyed by their package-qualified types
    const named = ObjectType.keyed(objects);
    const memory = await WasmClient.memory(environment);
    const database = new SqliteDatabase(memory, DeviceReplica.tables(named), "embedded", "writer", {
        environment,
        name: "memory",
    });

    // call a service that never answers
    const client = await DeviceReplica.open({
        database,
        objects: named,
        scope,
        caller,
        environment,
        remote: ObjectRemote.unanswered(),
    });
    signal.addEventListener("abort", () => {
        void client.$close().then(() => memory.close());
    });

    return client;
}
