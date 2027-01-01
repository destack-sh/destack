import { UserAgent } from "@destack/account/object";
import { BrowserClient } from "@destack/account/browser";
import { none, Policy, principal, relation, through, union } from "@destack/access";
import { broadcastChannel } from "@destack/db/channel";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Package } from "@destack/object";
import { ElevatedError, ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { BrowserDevice } from "@destack/object/device/browser";
import { defineServer, serveObject } from "@destack/object/server";
import { TestObjectStore } from "@destack/object/test";
import { Failure } from "@destack/error";
import { PackageVersion } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { defineView } from "../declare/view.ts";
import { ViewModule } from "../page/context.ts";
import { activate } from "../test/activation.ts";
import { testMount } from "../test/frame.ts";
import { BrowserMount, mount } from "./browser.ts";
import { PageAuthorization } from "./authorization.ts";
import { PageDevice } from "./device.ts";
import { CatalogCache } from "./localization.ts";
import { Reload } from "./reload.ts";
import { ActionRegistry } from "../page/action.ts";
import { DeviceRole } from "./request.ts";

/** A logs export, read down to each record's event name. */
const LogsExport = schema.looseObject({
    resourceLogs: schema.array(
        schema.looseObject({
            scopeLogs: schema.array(
                schema.looseObject({
                    logRecords: schema.array(schema.looseObject({ eventName: schema.string() })),
                }),
            ),
        }),
    ),
});

/** List the events of a logs export. */
function eventsOf(body: unknown): string[] {
    return LogsExport.parse(body).resourceLogs.flatMap(({ scopeLogs }) =>
        scopeLogs.flatMap(({ logRecords }) => logRecords.map(({ eventName }) => eventName)),
    );
}

test("send a leaving page's records to its origin", async () => {
    // record the logs the origin receives
    const simulation = testSimulation({ start: Math.ceil(performance.timeOrigin) });
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const browser = new BrowserSimulation(simulation).environment("page");
    const received: string[][] = [];
    const network = {
        ...browser.network,
        fetch: async (request: Request) => {
            if (request.url.endsWith("/v1/logs")) {
                received.push(eventsOf(await request.json()));
            }

            return Response.json({});
        },
    };
    const environment = { ...browser, network };

    // read whether each request outlives the page
    const requests = vi.spyOn(globalThis, "Request");
    onTestFinished(() => requests.mockRestore());

    // mount a visitor's page whose device never answers
    const context = {
        ...testMount(null).context,
        user: principal.anonymous.reference(Scope.universe.id, "anonymous"),
    };
    const worker = new URL("https://app.test/worker.js");
    simulation.workers.define(worker, () => undefined);
    const authorization = { root: "https://app.test", session: null };
    const device = PageDevice.of(
        worker,
        context,
        authorization,
        Promise.resolve(undefined),
        environment,
    );
    const view = defineView({
        name: "main",
        title: t`Main`,
        component: async () => ({ default: () => <main>Notes</main> }),
    });
    const module = new ViewModule(view, { package: null, actions: [], icons: [] }, worker);
    mount(module, device, environment).catch(reportError);
    await simulation.sleep(100);

    // leave it, as a browser tells its listeners and its window
    const before = received.length;
    browser.display.leave();
    window.dispatchEvent(new Event("pagehide"));
    await simulation.sleep(100);
    const sent = requests.mock.calls.filter(
        ([url]) => typeof url === "string" && url.endsWith("/v1/logs"),
    );

    // expect every record to reach the origin as the page leaves, the session's end last
    expect({
        before,
        received,
        isKeepalive: sent.map(([, options]) => options?.keepalive),
    }).toEqual({
        before: 0,
        received: [
            ["session.start", "destack.device.persisted", "destack.view.visited", "session.end"],
        ],
        isKeepalive: [true],
    });
});

/** The mutation a page stores until its person confirms it. */
const StoredConfirmation = schema.looseObject({
    sending: schema.looseObject({ mutation: schema.uuidv7() }),
});

/** The package declaring the meters. */
const METERS = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e1",
        name: "@example/meters",
        version: "2026.10.0",
    }),
};

/** Meters under a policy of another package, which their owners reset after a recent sign-in. */
const meter = defineObject(
    {
        name: "meter",
        plural: "meters",
        title: t`${plural(argument("count"), { one: "meter", other: "meters" })}`,
        scope: [principal.space],
        fields: { owner: field.subject().caller(), resets: field.integer().default(0) },
        access: {
            represents: new Policy(principal.space.package, { name: "meter", permissions: {} }),
            permissions: {
                read: relation("owner"),
                write: union(relation("owner"), through("scope", "manage")),
                reset: union(relation("owner"), through("scope", "manage")),
                delete: none(),
            },
            elevated: { reset: { assurance: 2, maxAge: 900_000 } },
        },
    },
    (method) => ({
        create: method.create(),
        reset: method.mutation({ title: t`Reset`, permission: "reset" }),
    }),
    METERS,
);

test("send a confirmed call of a represented type once", async () => {
    // serve a meter whose home counts its resets
    const simulation = testSimulation({ skew: { offset: 0, drift: 0 } });
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const world = simulation.environment("space");
    const { context: shown } = testMount(null);
    const context = { ...shown, space: Identifier.create("space", world) };
    const owner = context.user;
    const meters = Package.of(meter.package, { objects: [meter] });
    const served = await TestObjectStore.open({
        scope: principal.space.reference(Scope.universe.id, context.space),
        packages: [
            serveObject(),
            defineServer(meters, {
                objects: {
                    meter: {
                        methods: {
                            reset: (call) => call.update({ resets: call.target.resets + 1 }),
                        },
                    },
                },
            }),
        ],
        simulation,
        node: "space",
        owners: [owner],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());
    const home = served.as(owner).client(meters);
    const { id } = await home.meter.create({ scope: context.space });

    // serve the person's device, whose pushes the home answers by the person's sign-in
    const environment = new BrowserSimulation(simulation, {
        url: "https://app.test/meters",
    }).environment("page");
    const device = principal.device.reference("universe", Identifier.create("device", environment));
    const root = "https://app.test";
    const worker = new URL(`${root}/worker.js`);
    const objects = DeviceRole.objects([meter], DeviceRole.played(device));
    const pushed: string[] = [];
    let isConfirmed = false;
    const database = connectWasmSqlite(
        await WasmClient.memory(environment),
        DeviceReplica.tables(objects),
        { name: "meters", environment },
    );
    await DeviceReplica.migrate(database, owner.id, objects);
    const remote = (scope: string) => {
        // leave every other scope without a home
        if (scope !== context.space) {
            return ObjectConnection.open({
                scope,
                url: ObjectConnection.url(`${root}/${scope}`),
                environment,
            });
        }

        // answer the space's pushes
        const refusing = served.as(owner).connect(meters).at(scope);
        const confirmed = served.as(owner).stepUp().connect(meters).at(scope);
        const push = refusing.push.bind(refusing);
        vi.spyOn(refusing, "push").mockImplementation((...sent) => {
            pushed.push(...sent[1].mutations.map((mutation) => mutation.id));

            return isConfirmed ? confirmed.push(...sent) : push(...sent);
        });

        return refusing;
    };
    simulation.workers.define(worker, (scope) => {
        const name = `destack:${context.installation.id}.${owner.id}`;
        const open = () =>
            BrowserDevice.open({
                database,
                channel: broadcastChannel(name, environment),
                objects,
                scope: owner.id,
                caller: owner,
                device,
                remote: remote(owner.id),
                publisher: remote,
                deliver: async () => {},
                environment,
            });
        scope.addEventListener(
            "message",
            ({ data }) => void BrowserDevice.start(scope, open, data),
            {
                once: true,
            },
        );
    });

    // open the page of a view that resets the meter, as its mount does before it renders
    const view = defineView({
        name: "main",
        title: t`Main`,
        objects: [meter],
        component: async () => ({ default: () => <main>Meters</main> }),
    });
    const module = new ViewModule(view, { package: null, actions: [], icons: [] }, worker);
    const load = async () => {
        const subject = Promise.resolve(device);
        const authorization = new PageAuthorization(root, null, "meters", environment);
        authorization.navigate();
        const closing = new AbortController();
        const page = BrowserMount.open(
            module,
            PageDevice.of(worker, context, { root, session: null }, subject, environment),
            context,
            authorization,
            null,
            true,
            closing.signal,
            new Reload(environment),
            new CatalogCache(environment),
            environment,
        );
        const { open } = await page.follow(new ActionRegistry({ environment }), closing.signal);
        const replica = await open(context.space, closing.signal);
        await replica.$ready;
        const close = async () => {
            closing.abort();
            await page.close();
        };

        return { page, replica, close };
    };

    // reset the meter without a recent sign-in, which leaves the page
    activate(true);
    const first = await simulation.wait(load());
    const error = await simulation.wait(
        first.replica
            .$collection(meter)
            .reset({ id })
            .then(
                () => undefined,
                (refused: unknown) => refused,
            ),
    );
    const isLeaving = first.page.mount.consent(Failure.of(error), ElevatedError.mutation(error));
    const { searchParams } = new URL(environment.navigation.currentEntry.url);
    const { sending } = StoredConfirmation.parse(
        JSON.parse(environment.storage.session.getItem("destack.confirmation.meters") ?? "{}"),
    );
    const { resets: before } = await home.meter.get({ id, scope: context.space });
    await simulation.wait(first.close());

    // return from the sign-in, then open the same address again
    isConfirmed = true;
    pushed.length = 0;
    const address = `${root}/meters?confirmation=${searchParams.get("confirmation")}`;
    for (const url of [address, address]) {
        environment.navigation.navigate(url);
        const { close } = await simulation.wait(load());
        await simulation.sleep(1000);
        await simulation.wait(close());
    }

    // expect the home to receive the stored mutation once
    const { resets } = await home.meter.get({ id, scope: context.space });
    expect({ isLeaving, before, resets, pushed }).toEqual({
        isLeaving: true,
        before: 0,
        resets: 1,
        pushed: [sending.mutation],
    });
});

test("register the browser from Home alone", async () => {
    // register the browser without a server
    const simulation = testSimulation({ start: Math.ceil(performance.timeOrigin) });
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const environment = new BrowserSimulation(simulation).environment("page");
    const id = Identifier.create("client", environment);
    const register = vi.spyOn(BrowserClient.prototype, "bind").mockResolvedValue(id);
    onTestFinished(() => register.mockRestore());

    // open a screen of Home mounted in the shell, then one of another app
    const root = "https://app.test";
    const worker = new URL(`${root}/worker.js`);
    const { context: home } = testMount(null);
    const view = defineView({
        name: "main",
        title: t`Main`,
        component: async () => ({ default: () => <main>Notes</main> }),
    });
    const open = (installation: string) => {
        const closing = new AbortController();
        onTestFinished(() => closing.abort());
        const context = { ...home, installation: { ...home.installation, name: installation } };
        const { port1: port } = new MessageChannel();
        const element = document.createElement("main");

        return BrowserMount.open(
            new ViewModule(view, { package: null, actions: [], icons: [] }, worker),
            PageDevice.of(
                worker,
                context,
                { root, session: null },
                Promise.resolve(undefined),
                environment,
            ),
            context,
            new PageAuthorization(root, null, installation, environment),
            {
                kind: "mount",
                origin: root,
                port,
                element,
                url: root,
                category: "main",
                panel: null,
            },
            false,
            closing.signal,
            new Reload(environment),
            new CatalogCache(environment),
            environment,
        ).mount;
    };
    const own = open("home");
    const app = open("notes");

    // expect the client in Home, and a refusal in the app
    const bound = await own.registerClient();
    const refused = await app.registerClient().then(String, (error: unknown) => Failure.of(error));
    const { title, platform } = new UserAgent(navigator.userAgent);
    expect({
        bound,
        refused: typeof refused === "string" ? refused : [refused.reason, refused.message],
        registered: register.mock.calls,
    }).toEqual({
        bound: id,
        refused: ["SHELL_REQUIRED", "shell is required: 'notes' cannot register the browser"],
        registered: [[{ name: title, ...(platform === undefined ? {} : { platform }) }]],
    });
});

test("register the service worker after the first frame", async () => {
    // record render and service worker registration order
    const simulation = testSimulation({ start: Math.ceil(performance.timeOrigin) });
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const browser = new BrowserSimulation(simulation).environment("page");
    const events: string[] = [];
    const frame = Promise.withResolvers<number>();
    const frameSpy = vi.spyOn(browser.display, "frame").mockReturnValue(frame.promise);
    onTestFinished(() => frameSpy.mockRestore());
    const register = browser.serviceWorker.register.bind(browser.serviceWorker);
    const registerSpy = vi
        .spyOn(browser.serviceWorker, "register")
        .mockImplementation(async (script, scope) => {
            events.push(`register:${script}:${scope}`);

            return await register(script, scope);
        });
    onTestFinished(() => registerSpy.mockRestore());
    const environment = {
        ...browser,
        network: {
            ...browser.network,
            fetch: async () => Response.json({}),
        },
    };

    // mount a public view
    const context = {
        ...testMount(null).context,
        user: principal.anonymous.reference(Scope.universe.id, "anonymous"),
    };
    const worker = new URL("https://app.test/worker.js");
    simulation.workers.define(worker, () => undefined);
    const device = PageDevice.of(
        worker,
        context,
        { root: "https://app.test", session: null },
        Promise.resolve(undefined),
        environment,
    );
    const view = defineView({
        name: "sign-in",
        title: t`Sign in`,
        audience: "anyone",
        component: async () => ({
            default: () => {
                events.push("render");

                return <main>Sign in</main>;
            },
        }),
    });
    const module = new ViewModule(view, { package: null, actions: [], icons: [] }, worker);
    const unmount = await simulation.wait(mount(module, device, environment));
    onTestFinished(() => simulation.wait(unmount()));

    // expect registration only after the first frame resolves
    const beforeFrame = [...events];
    frame.resolve(0);
    await simulation.sleep(10);
    expect(beforeFrame).toEqual(["render"]);
    expect(events).toEqual(["render", "register:/.destack/service.js:/"]);
});
