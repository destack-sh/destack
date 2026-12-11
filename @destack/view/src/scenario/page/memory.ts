import { type Environment, TaskGroup } from "@destack/environment";
import { MemoryMachine } from "./machine.ts";
import { MemoryPort } from "./port.ts";
import { type BrowserEnvironment, MemoryNavigation } from "@destack/environment/browser";
import { ViewScreen } from "@destack/package/manifest";
import { AccessContext, Authorization, Caller, type Creation, principal } from "@destack/access";
import { account, claim, space, User, user } from "@destack/account/object";
import { SOURCE_LOCALE } from "@destack/locale";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { LocalKeyring } from "@destack/identity";
import objectPackage from "@destack/object/package";
import {
    EphemeralStorage,
    implementPackage,
    ObjectPackage,
    ObjectStore,
    type PackageServer,
    RemoteStore,
} from "@destack/object/server";
import { PackageVersion } from "@destack/package";
import settingPackage from "@destack/setting/package";
import { WasmClient } from "@destack/db/browser";
import { BlobStore } from "@destack/db/database";
import { MemoryBlobStorage } from "@destack/resource";
import { SqliteDatabase } from "@destack/db/sqlite";
import { call, CallKey, CallStep, ObjectType, Package, Published } from "@destack/object";
import { ObjectConnection, ObjectRemote, ObjectStoreDescription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Digest, type JsonValue, nth, present, schema } from "@destack/schema";
import {
    type ObjectReference,
    type ObjectTypeReference,
    ReplicaSet,
    Scope,
    Subject,
} from "@destack/sync";
import { DeviceRole } from "../../browser/request.ts";
import { CONTEXT_SCOPES, SCENARIO_ADDRESS, type ViewContext } from "../../declare/context.ts";
import type { View, ViewProperties } from "../../declare/view.ts";
import { ViewError } from "../../error/error.ts";
import { type Component, type JSX, createComponent } from "../../solid/component.ts";
import { Loading } from "../../solid/loading.ts";
import { createMemo, onCleanup } from "../../solid/reactive.ts";
import { useContext } from "solid-js";
import { useEnvironment, ViewHost, ViewMount } from "../../page/context.ts";
import { useLocale } from "../../page/locale.ts";
import { ViewRoot } from "../../page/mount.ts";
import { mountPackages } from "../../page/view.ts";
import type { Endpoint } from "@destack/object/client";
import { ComponentDefaultsContext } from "../../declare/component.ts";
import { IconSpriteContext } from "../../declare/icon.ts";
import { type ActionRegistry, useActions } from "../../page/action.ts";
import type { ActionDeclaration } from "../../palette/declaration.ts";
import { PackageId } from "@destack/package";

/** The call installing an app in the space, which a machine answers by serving its package. */
const INSTALL_CALL = "installation.create";

/** The input of an installing call, as far as the space reads it. */
const InstallInput = schema.looseObject({ packageId: PackageId });

/** The node name of the person's device in a memory space, which steps take offline. */
const MEMORY_DEVICE = "device";

/** What a memory view renders. */
interface MemoryViewProperties {
    /** The view to render. */
    readonly view: View;
    /** The object types of the packages the view opens, which its scopes' homes serve. */
    readonly objects: readonly ObjectType[];
    /** The object types of the fixture apps its calls install, by package. */
    readonly fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** The calls made in its scopes once they open, each the person's own local change. */
    readonly calls: readonly CallStep[];
    /** The actions its package declares, offered on the types it opens. */
    readonly actions: readonly ActionDeclaration[];
    /** Where the view opens, its root and its default state for what is left out. */
    readonly location: Partial<ViewProperties<schema.Object>>;
    /** Render a part of the view in its place, in the view's world, the whole view when absent. */
    readonly render?: () => JSX.Element;
    /** Take the memory space once it opens, for the steps that cut its link or call in it. */
    readonly opened: (memory: MemorySpace) => void;
    /** The framing page's space the view joins, null where the view homes its own. */
    readonly space: MemoryPort | null;
}

/** Render a view in a memory space, after the calls its scenario makes. */
export function MemoryView(properties: MemoryViewProperties): JSX.Element {
    // open the view at its location in a history of its own, at its root with its defaults by default
    const { view } = properties;
    const location = view.properties.parse({ path: "/", state: {}, ...properties.location });
    const host = useEnvironment();
    const state = view.writeState(view.state.parse(location.state));
    const query = new URLSearchParams(state).toString();

    // open a static view at its path below the origin, as it reads its location, else below its name
    const path = view.render.mode === "static" ? location.path : `/${view.name}${location.path}`;
    const url = new URL(query === "" ? path : `${path}?${query}`, host.navigation.currentEntry.url);
    const environment = { ...host, navigation: new MemoryNavigation(url.href) };

    // connect to Home where it frames the page, as a framed app does
    const frame = ViewHost.read(new URL(host.navigation.currentEntry.url));

    // open the memory space and load the view's component as the world's work, closing it on unmount
    const actions = useActions();
    const localization = useLocale();
    const components = useContext(ComponentDefaultsContext);
    const sprite = useContext(IconSpriteContext);
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    const opened = createMemo(() =>
        environment.scheduler.task(() =>
            MemorySpace.mount(properties, actions, frame, environment, closing.signal),
        ),
    );

    return createComponent(Loading, {
        get children() {
            // mount the view as a page does, under its package's telemetry and the frame's locale
            const { component, mount } = opened();

            return createComponent(ViewRoot, {
                package: properties.view.package,
                environment,
                actions,
                localization,
                components,
                sprite,
                mount,
                get children() {
                    return properties.render === undefined
                        ? createComponent(component, {})
                        : properties.render();
                },
            });
        },
    });
}

/** A space in memory: the homes of the scopes a view opens, and the person's replicas of them. */
export class MemorySpace {
    /** The space a view opens in. */
    static readonly space = "space-01996ab0-0000-7000-8000-00000000e001";
    /** The person's home. */
    static readonly #userHome = "space-01996ab0-0000-7000-8000-00000000e002";
    /** The universe's origin, the platform's own. */
    static readonly #universe = "https://destack.app";
    /** The image of the scenario page's build: the SHA-256 digest of no bytes. */
    static readonly #build = Digest.parse(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    /** The space's account. */
    static readonly #account = "account-01996ab0-0000-7000-8000-00000000e003";
    /** The person. */
    static readonly user = "user-01996ab0-0000-7000-8000-00000000e004";
    /** The person's name, after the fixtures' handle. */
    static readonly #name = "Example";
    /** The person's email, the fixtures' owner's. */
    static readonly #email = "example@example.test";
    /** The person's time zone, the fixtures' people's. */
    static readonly #timeZone = "Europe/Zurich";
    /** The installation serving the view. */
    static readonly installation = "installation-01996ab0-0000-7000-8000-00000000e005";
    /** The person's device, which keeps their settings for this device. */
    static readonly #device = "device-01996ab0-0000-7000-8000-00000000e006";
    // NOTE #Performance: the page keeps each image until it unloads, as an image is a function of its stamp
    /** The images of migrated databases by stamp, which every space of the page copies. */
    static readonly #images = new Map<string, Promise<Uint8Array>>();

    /** The person, signed up in the universe's home. */
    readonly person: ViewContext["user"];
    /** The person's device, which every replica lives on and which keeps its local objects. */
    readonly device = principal.device.reference(Scope.universe.id, MemorySpace.#device);
    /** The object types of the packages the view opens. */
    readonly objects: readonly ObjectType[];
    /** The object types of the fixture apps its calls install, by package. */
    readonly #fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** The space's homes: on this page around the universe's, else on the page framing it. */
    readonly #homes: MemoryHomes | MemoryPort;
    /** The environment the replicas run in. */
    readonly #environment: Environment;
    /** The person's replicas, by scope. */
    readonly clients = new Map<string, DeviceReplica>();
    /** The connections of the person's replicas to their homes, by scope. */
    readonly #remotes = new Map<string, ObjectConnection>();
    /** The machine serving the homes to the person's device. */
    readonly machine: MemoryMachine;
    /** The answers of the scenario's calls, by the names they bind. */
    readonly outputs = new Map<string, JsonValue[]>();
    /** What the space opened, closed in reverse as it closes. */
    readonly #lifetime: MemoryLifetime;

    /** Create a memory space around the universe's home, or the homes of the page framing it. */
    private constructor(
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>,
        homes: MemoryHomes | MemoryPort,
        environment: Environment,
        lifetime: MemoryLifetime,
    ) {
        // set the person, the types and the homes
        this.person = person;
        this.objects = objects;
        this.#fixtures = fixtures;
        this.#homes = homes;
        this.#environment = environment;
        this.#lifetime = lifetime;

        // reach the homes through the framing page's machine
        if (homes instanceof MemoryPort) {
            this.machine = new MemoryMachine(person, environment, homes);
        }
        // serve the universe's home to the person's device, for the universe and the person's scope
        else {
            this.machine = new MemoryMachine(person, environment, null);
            this.machine.serve(homes.universe, [Scope.universe.id, person.id]);
            lifetime.resources.defer(async () => this.machine.close());
        }
    }

    /** Open a memory space with a person's packages and settings until a signal aborts. */
    static async open(
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>,
        environment: Environment,
        signal: AbortSignal,
    ): Promise<MemorySpace> {
        // close what the space opens once the signal aborts
        const lifetime = MemoryLifetime.on(signal);

        // open within the lifetime, which closes only once the opening ends
        return await lifetime.open(async () => {
            // serve the settings, the claims and the people, then the view's other types in the universe
            const always = [claim, user];
            const served = MemorySpace.#universal(objects).filter(
                (object) =>
                    object.package.id !== settingPackage.id &&
                    !always.some((other) => other.same(object)),
            );
            const memory = await MemorySpace.#memory(
                Scope.universe.id,
                [settingPackage, ...MemorySpace.#packages([...always, ...served])],
                environment,
                lifetime,
            );
            const universe = await ObjectStore.memory(Scope.universe, {
                ...memory,
                directory: { claim },
                policies: [account, space],
                chain: async () => undefined,
                origin: { package: PackageVersion.of(objectPackage) },
                principal: Scope.universe,
                environment,
            });

            // create the person's scope as a person is born, opening it as a browser does on its device
            const homes = { universe, scopes: new Map<string, ObjectStore>() };
            const created = new MemorySpace(
                person,
                objects,
                fixtures,
                homes,
                environment,
                lifetime,
            );
            await created.#create(person, User.creation());
            await created.#signUp();
            await created.#own();

            return created;
        });
    }

    /** Join the space of the page framing this one, through a port to it, until a signal aborts. */
    static async join(
        person: ViewContext["user"],
        objects: readonly ObjectType[],
        port: MemoryPort,
        environment: Environment,
        signal: AbortSignal,
    ): Promise<MemorySpace> {
        // open the person's scope at the framing page's home, as a second page of the same device
        const lifetime = MemoryLifetime.on(signal);

        return await lifetime.open(async () => {
            const joined = new MemorySpace(person, objects, new Map(), port, environment, lifetime);
            await joined.#own();

            return joined;
        });
    }

    /** Open the person's own scope, as a browser does on its device. */
    async #own(): Promise<void> {
        const own = Object.values(DeviceRole.objects([], ["user"]));
        this.clients.set(this.person.id, await this.replica(this.person.id, own));
    }

    /** Open a memory space with a view's scopes after its scenario's calls, and load the view. */
    static async mount(
        properties: MemoryViewProperties,
        actions: ActionRegistry,
        host: ViewHost | null,
        environment: BrowserEnvironment,
        signal: AbortSignal,
    ): Promise<{ readonly component: Component; readonly mount: ViewMount }> {
        // place the person in the space, opening no objects until the calls made them
        const { view } = properties;
        const context: ViewContext = {
            installation: MemorySpace.installation,
            space: MemorySpace.space,
            account: MemorySpace.#account,
            address: SCENARIO_ADDRESS,
            home: MemorySpace.#userHome,
            view: view.name,
            objects: {},
            build: MemorySpace.#build,
            base: "",
            universe: MemorySpace.#universe,
            catalogs: [],
            user: principal.user.reference(Scope.universe.id, MemorySpace.user),
            device: MemorySpace.#device,
        };
        // join the framing page's space, as a framed app opens its host's, else open one of its own
        const { objects: types, space: joined } = properties;
        const memory =
            joined === null
                ? await MemorySpace.open(
                      context.user,
                      types,
                      properties.fixtures,
                      environment,
                      signal,
                  )
                : await MemorySpace.join(context.user, types, joined, environment, signal);

        // hand the space to the page's steps, which cut its link and make later calls in it
        properties.opened(memory);

        // open each scope the context opens, and make the scenario's calls in them,
        //  unless the framing page's scenario makes them
        for (const name of CONTEXT_SCOPES) {
            const scope = context[name];
            if (scope !== undefined) {
                await memory.scope(scope, name === "account" ? account : space);
            }
        }
        for (const step of joined === null ? properties.calls : []) {
            await memory.call(step);
        }

        // find the objects the location's path opens, in the space's home
        const below = view.properties.parse({ path: "/", state: {}, ...properties.location }).path;
        const objects = await ViewScreen.objects(
            view.screens.map((screen) => screen.describe()),
            below,
            async (type, text) => await memory.find(type, text),
        );
        if (objects === null) {
            throw ViewError.of(
                "SCREEN_NOT_FOUND",
                `screen of '${below}' in view '${view.name}' not found`,
            );
        }

        // offer the package's actions and those the view offers until it closes
        for (const declaration of properties.actions) {
            const action = view.action(declaration);
            if (action !== undefined) {
                signal.addEventListener("abort", actions.offer(action), { once: true });
            }
        }
        for (const action of view.offered()) {
            signal.addEventListener("abort", actions.offer(action), { once: true });
        }
        actions.attach(
            {
                open: async (scope, closing) => await memory.reach(scope, closing),
                clients: memory.clients,
                scope: MemorySpace.space,
                installation: MemorySpace.installation,
                person: context.user,
            },
            signal,
        );

        // call and connect below the page's origin, as a browser's page does, its packages mounted there
        const root = new URL(environment.navigation.currentEntry.url).origin;
        const origin = (path: string): Endpoint => ({
            url: `${root}${path}`,
            fetch: async (request) => await environment.network.fetch(request),
        });
        const { FALLBACKS } = await import("../../page/fallback.tsx");
        const component = await view.load(FALLBACKS);

        return {
            component,
            mount: {
                describe: async () => await memory.describe(context.space),
                consents: new EventTarget(),
                context: { ...context, objects },
                clients: () => memory.clients,
                signal,
                open: async (scope, closing) => await memory.reach(scope, closing),
                packages: mountPackages(view.packages, context.space, origin),
                origin,
                connect: (path, scope) =>
                    ObjectConnection.open({
                        scope,
                        url: ObjectConnection.url(`${root}${path}`),
                        environment,
                    }),
                host,
                attach: null,
            },
        };
    }

    /** Open a scope's home and the person's replica, none when the view opens no types in it. */
    async scope(scope: string, lives: ObjectType): Promise<DeviceReplica | undefined> {
        // open nothing for a scope whose type the view opens no types in
        const opened = this.objects.filter((object) => object.livesInType(lives));
        if (opened.length === 0) {
            return undefined;
        }

        // open its home here, unless the framing page homes it, then the person's replica of it
        const homes = this.#homes;
        if (!(homes instanceof MemoryPort)) {
            homes.scopes.set(scope, await this.#home(homes, scope, lives, opened, this.#lifetime));
        }
        const client = await this.replica(scope, opened);
        this.clients.set(scope, client);

        return client;
    }

    /** Open the person's replica of a scope the view reaches later. */
    async reach(scope: string, closing: AbortSignal): Promise<DeviceReplica> {
        // open the universe's types at its home, else a space's types at a new home
        const reached = this.#lifetime.child(closing);
        if (scope === Scope.universe.id) {
            const opened = [
                user,
                ...MemorySpace.#universal(this.objects).filter((object) => !object.same(user)),
            ];

            return await this.replica(scope, opened, reached);
        }
        // open another space, at a new home unless the framing page homes it
        else {
            const opened = this.objects.filter((object) => object.livesInType(space));
            const homes = this.#homes;
            if (!(homes instanceof MemoryPort)) {
                await this.#home(homes, scope, space, opened, reached);
            }

            return await this.replica(scope, opened, reached);
        }
    }

    /** Take the person's device offline, refusing a node other than the device. */
    isolate(node: string): void {
        MemorySpace.#require(node);
        this.machine.isolate();
    }

    /** Bring the person's device back online, refusing a node other than the device. */
    rejoin(node: string): void {
        MemorySpace.#require(node);
        this.machine.rejoin();
    }

    /** Make a scenario's call at the home of its type's scope, as the person or the store. */
    async call(step: CallStep): Promise<void> {
        // refuse a call on a page joining a space, which the framing page's scenario makes
        const homes = this.#homes;
        if (homes instanceof MemoryPort) {
            throw new TypeError(
                `call '${step.call}' is invalid: the page framing this one homes its space and makes its calls`,
            );
        }

        // find the home of the scope holding the call's type
        const { type, method } = CallStep.target(step.call);
        const [scope, object] = present(
            [...homes.scopes].flatMap(([key, home]) => {
                const found = home.objects.find((each) => each.name === type);

                return found === undefined ? [] : [[key, found] as const];
            })[0],
            `the scope holding '${type}'`,
        );
        const home = present(homes.scopes.get(scope), `the home of scope '${scope}'`);

        // call it there as the person, or as the store without one, binding its answer under the step's name
        const { outputs } = this;
        const input = CallStep.input(step.input, outputs, () => this.person);
        const caller = step.as === undefined ? home.principal : this.person;
        const remote = home.asRemote(Caller.of(caller));
        const answer = await ObjectRemote.run(
            remote,
            object,
            method,
            input,
            scope,
            home.environment,
        );
        if (step.bind !== undefined) {
            outputs.set(step.bind, [
                ...(outputs.get(step.bind) ?? []),
                CallStep.output(object, answer),
            ]);
        }

        // serve an installed fixture app's package at the space's home, as a machine serves an installation
        const installed =
            step.call === INSTALL_CALL
                ? this.#fixtures.get(InstallInput.parse(input).packageId)
                : undefined;
        if (installed !== undefined) {
            await this.#serve(
                present(homes.scopes.get(MemorySpace.space), "the space's home"),
                installed,
            );
        }
    }

    /** Serve a package's object types at a running home beside the packages it serves. */
    async #serve(home: ObjectStore, objects: readonly ObjectType[]): Promise<void> {
        // migrate the home's database with the package's tables, as a space's home opens with them
        const served = nth(MemorySpace.#packages(objects), 0);
        const declared = ObjectStore.declare([served], []);
        await home.database.migrate(declared.tables, { scope: MemorySpace.space });

        // serve its build beside the home's servers
        const server: PackageServer = {
            kind: "builtin",
            implementation: implementPackage(served, {}),
            build: await ObjectPackage.build(served, home.environment.crypto),
        };
        home.apply([...home.servers, server], home.isolates);
    }

    /** Open the person's replica of a scope's objects in memory. */
    async replica(
        scope: string,
        objects: readonly ObjectType[],
        lifetime: MemoryLifetime = this.#lifetime,
    ): Promise<DeviceReplica> {
        // open within the lifetime, which closes only once the opening ends
        return await lifetime.open(async () => {
            // keep the replica's database in memory, closed once the replica closes
            const environment = this.#environment;
            const named = ObjectType.keyed(objects);
            const replicated = await WasmClient.memory(environment);
            const local = new SqliteDatabase(
                replicated,
                DeviceReplica.tables(named),
                "embedded",
                "writer",
                { environment, name: "replica", images: MemorySpace.#images },
            );
            lifetime.resources.defer(async () => replicated.close());

            // follow the home until the lifetime ends, then close it, on the machine's link
            const network = this.machine.network(environment.network);
            await DeviceReplica.migrate(local, scope, named);
            const remote = this.machine.connect(scope);
            this.#remotes.set(scope, remote);
            const client = await DeviceReplica.open({
                database: local,
                objects: named,
                scope,
                caller: this.person,
                device: this.device,
                environment: { ...environment, network },
                remote,
            });
            lifetime.resources.defer(async () => client.$close());
            lifetime.run((running) => client.$run(running));

            return client;
        });
    }

    /** Describe the types a scope's replica declared so far, as a browser does. */
    async describe(scope: string): Promise<ObjectStoreDescription> {
        const remote = present(this.#remotes.get(scope), `the connection of scope '${scope}'`);
        const client = present(this.clients.get(scope), `the replica of scope '${scope}'`);

        return await ObjectStoreDescription.read(remote, client.$objects.value);
    }

    /** Find the object a text names in the space, at its home here or at the framing page's. */
    async find(type: ObjectTypeReference, text: string): Promise<ObjectReference | undefined> {
        const homes = this.#homes;

        return homes instanceof MemoryPort
            ? await homes.find(type, text)
            : await present(homes.scopes.get(MemorySpace.space), "the space's home").find(
                  type,
                  text,
              );
    }

    /** Require the one node of a memory space a step can cut: the person's device. */
    static #require(node: string): void {
        if (node !== MEMORY_DEVICE) {
            throw new TypeError(
                `node '${node}' is unknown: a memory space has the person's '${MEMORY_DEVICE}' alone`,
            );
        }
    }

    /** Open the home of a scope born owned by the person, following the universe's home. */
    async #home(
        homes: MemoryHomes,
        scope: string,
        lives: ObjectType,
        objects: readonly ObjectType[],
        lifetime: MemoryLifetime,
    ): Promise<ObjectStore> {
        // open within the lifetime, which closes only once the opening ends
        return await lifetime.open(async () => {
            // create the scope at the universe's home, owned by the person
            const { universe } = homes;
            const { environment } = universe;
            const reference = lives.reference(Scope.universe.id, scope);
            await this.#create(reference, { owner: this.person });

            // receive the scope at its home, following its chain from the universe's home in process
            const memory = await MemorySpace.#memory(
                scope,
                MemorySpace.#packages(objects),
                environment,
                lifetime,
            );
            const principalOf = Subject.parse(reference);
            const home = await ObjectStore.memory(reference, {
                ...memory,
                policies: [account, space],
                chain: async () => ({ kind: "home", parent: Scope.universe.id }),
                publisher: () => universe.source.publisher(principalOf),
                directory: {
                    claim,
                    home: RemoteStore.served(universe, principalOf, Scope.universe.id),
                },
                origin: { package: PackageVersion.of(objectPackage) },
                principal: principalOf,
                environment,
            });
            const signal = lifetime.run((running) => home.run(running));
            this.machine.serve(home, [scope]);

            // wait until the universe's rows arrive, the person's ownership among them
            const head = await universe.database.log.position();
            await new ReplicaSet(home.database).wait(Scope.universe.id, head, signal);

            return home;
        });
    }

    /** Create a scope at the universe's home as the universe's principal, with its first access. */
    async #create(reference: ObjectReference, creation: Creation): Promise<void> {
        // NOTE #Architecture: this seeds access rows as the universe directly, as no caller exists yet to call for them
        const { universe } = this.#homing();
        await universe.database.commit(async (transaction) => {
            const authorization = new Authorization(
                universe.authorizer,
                transaction,
                () =>
                    AccessContext.of(
                        Caller.of(universe.principal),
                        universe.environment.clock.now(),
                    ),
                universe.environment,
            );
            await authorization.create(reference, creation);
        });
    }

    /** Sign the person up at the universe's home, writing their row. */
    async #signUp(): Promise<void> {
        // write the person's row through the universe's log, as its replicas follow
        const person = {
            id: MemorySpace.user,
            name: MemorySpace.#name,
            email: MemorySpace.#email,
            timeZone: MemorySpace.#timeZone,
            locale: SOURCE_LOCALE,
        };
        const { universe } = this.#homing();
        const now = universe.environment.clock.now();
        await universe.database.commit(
            async (transaction) =>
                await User.signUp(transaction, person, MemorySpace.#userHome, now),
        );
    }

    /** Take the homes of the space this page homes, refusing a page joining another's. */
    #homing(): MemoryHomes {
        const homes = this.#homes;
        if (homes instanceof MemoryPort) {
            throw new TypeError("space is invalid: the page framing this one homes it");
        }

        return homes;
    }

    /** Pick the types the universe holds: its own, any-scope ones, and those published to it. */
    static #universal(objects: readonly ObjectType[]): ObjectType[] {
        return objects.filter(
            (object) =>
                object.isGlobal ||
                object.scopes.length === 0 ||
                (Published.is(object) && Published.of(object).to === "universe"),
        );
    }

    /** Group object types into a handle per package declaring them, which a home serves. */
    static #packages(objects: readonly ObjectType[]): ObjectPackage[] {
        const byPackage = Map.groupBy(objects, (object) => object.package.id);

        return [...byPackage.values()].map((types) =>
            Package.of(nth(types, 0).package, { objects: types }),
        );
    }

    /** Open a scope's home servers, database and event log in memory. */
    static async #memory(
        scope: string,
        packages: readonly ObjectPackage[],
        environment: Environment,
        lifetime: MemoryLifetime,
    ): Promise<{
        readonly servers: readonly PackageServer[];
        readonly events: EventStore;
        readonly callKey: CallKey;
        readonly ephemeral?: EphemeralStorage;
    }> {
        // serve each package with its build, then migrate the database in memory with the scope types' rows
        const servers = await Promise.all(
            packages.map(async (each): Promise<PackageServer> => ({
                kind: "builtin",
                implementation: implementPackage(each, {}),
                build: await ObjectPackage.build(each, environment.crypto),
            })),
        );
        const declared = ObjectStore.declare(packages, [account.table, space.table]);
        const stored = await WasmClient.memory(environment);
        const database = new SqliteDatabase(stored, declared, "embedded", "writer", {
            environment,
            name: "memory",
            images: MemorySpace.#images,
        });
        await database.migrate(declared.tables, { scope });
        lifetime.resources.defer(async () => stored.close());

        // log its calls and events in memory once per kind, sealing personal values under a new keyring
        const storage = new MemoryBlobStorage(environment.crypto);
        const blobs = new BlobStore({ storage, database, environment });
        const keyring = await LocalKeyring.read(LocalKeyring.generate(environment), environment);
        const kinds = packages
            .flatMap((each) => Object.values(each.objects))
            .filter((type) => type.storage === "events")
            .map((type) => type.eventKind());
        const events = new EventStore({
            blobs,
            kinds: [
                ...new Map([call.eventKind(), ...kinds].map((kind) => [kind.key, kind])).values(),
            ],
            personal: new DatabasePersonalKeyring(database, keyring, environment),
            environment,
        });

        // keep the ephemeral types' rows in a database of their own, as a host does
        const objects = packages.flatMap((each) => Object.values(each.objects));
        const ephemeral = await EphemeralStorage.open(
            scope,
            objects,
            database.tracker,
            async (tables) => {
                const client = await WasmClient.memory(environment);

                return new SqliteDatabase(client, tables, "embedded", "writer", {
                    environment,
                    name: "ephemeral",
                    images: MemorySpace.#images,
                });
            },
        );
        if (ephemeral !== undefined) {
            lifetime.resources.use(ephemeral);
        }

        return {
            servers,
            events,
            callKey: (crypto) => CallKey.of(keyring, crypto),
            ...(ephemeral === undefined ? {} : { ephemeral }),
        };
    }
}

/** The homes of a space a page homes: the universe's, and each scope's the view opens. */
interface MemoryHomes {
    /** The universe's home, which homes the person's scope and creates the others. */
    readonly universe: ObjectStore;
    /** The homes of the scopes the view opens, by scope. */
    readonly scopes: Map<string, ObjectStore>;
}

/** What a memory space opens: its work, stopped first on close, then its resources. */
class MemoryLifetime {
    /** The resources, closed in reverse once the work stops. */
    readonly resources = new AsyncDisposableStack();
    /** The work, stopped before any resource closes. */
    readonly #tasks = TaskGroup.detached();
    /** The lifetimes opened within it, closed before it. */
    readonly #children = new Set<MemoryLifetime>();
    /** Its close, once started. */
    #closed: Promise<void> | undefined;

    /** Open a lifetime closed once a signal aborts, reporting a failed close. */
    static on(signal: AbortSignal): MemoryLifetime {
        const lifetime = new MemoryLifetime();
        signal.addEventListener("abort", () => void lifetime.close().catch(reportError), {
            once: true,
        });

        return lifetime;
    }

    /** Open a lifetime within this one, closed once a signal aborts or before this one closes. */
    child(signal: AbortSignal): MemoryLifetime {
        const child = MemoryLifetime.on(signal);
        this.#children.add(child);

        return child;
    }

    /** Run work until the lifetime closes, answering the signal it stops on. */
    run(work: (signal: AbortSignal) => Promise<void>): AbortSignal {
        this.#tasks.run(work);

        return this.#tasks.signal;
    }

    /** Open within the lifetime, which closes only once the opening ends. */
    async open<Value>(opening: () => Promise<Value>): Promise<Value> {
        // run the opening as the lifetime's work, handing its result or failure back
        const { promise, resolve, reject } = Promise.withResolvers<Value>();
        this.#tasks.run(async () => {
            await opening().then(resolve, reject);
        });

        return await promise;
    }

    /** Close the children, then stop the work, then close the resources in reverse. */
    async close(): Promise<void> {
        this.#closed ??= (async () => {
            // close what was opened within first, then stop the work, its failure reported by then
            await Promise.all([...this.#children].map(async (child) => await child.close()));
            await this.#tasks.close().catch(() => undefined);

            // close the resources the work used
            await this.resources.disposeAsync();
        })();

        await this.#closed;
    }
}
