import { DeviceRequest } from "@destack/view/browser/request";
import { BUILD_PARAMETER, PageHead, ViewAddress } from "@destack/view/declare";
import { Failure } from "@destack/error";
import { describedBuild, testIdentity } from "@destack/object/test";
import { type Crypto, type Environment } from "@destack/environment";
import { KeyPair, Proof, PROOF_HEADER, type ProofRequest } from "@destack/identity";
import { TEST_UNIVERSE } from "@destack/universe/test";
import accountPackage from "@destack/account/package";
import { APPROVING, authenticatorCode, TestBrowser, type TestPerson } from "@destack/account/test";
import { space } from "@destack/account/object";
import {
    type PermissionReference,
    principal,
    relation,
    Role,
    through,
    union,
} from "@destack/access";
import type { Session, UserIdentity } from "@destack/account/client";
import { InstallationOrigin, SpaceAddress, SpaceOrigin } from "@destack/account/address";
import type { ComputerDevice } from "../../computer/device/index.ts";
import {
    defineObject,
    type ObjectType,
    field,
    definePackage,
    Bookmark,
    presentable,
    shareable,
    tracked,
    Address,
    ScopePath,
} from "@destack/object";
import { comment } from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import { describeObject, describePackage } from "@destack/object/inspect";
import { OriginPath, PackageVersion, SessionToken } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import objectDefinition from "@destack/object/destack.json" with { type: "json" };
import { Scope } from "@destack/sync";
import { Identifier, type JsonObject, nth, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import * as stackObject from "@destack/installation/object";
import objectPackage from "@destack/object/package";
import installationPackage from "@destack/installation/package";
import { expect, refusal } from "@destack/test";
import viewPackage from "@destack/view/destack.json" with { type: "json" };
import { OWNER_EMAIL, TestComputer } from "../../computer/test/index.ts";
import { OriginCookie } from "../cookie.ts";
import { SESSION_COOKIE } from "../origin.ts";
import { TestViewBuild } from "./view.ts";
import { argument, plural, t } from "@destack/locale";
import { HOME, TestWorld } from "../../test/world.ts";
import * as scenarios from "../../scenario/home.ts";

/** The address of a second person signing in on the owner's computer. */
export const MEMBER_EMAIL = "member@example.test";

/** How long a change at the universe takes to a computer: 2 s, far above one page. */
export const ARRIVAL_MILLISECONDS = 2000;

/** The installations of a space: the forge, the fixture Home and the services they require. */
export const SPACE_INSTALLATIONS = [
    "connection",
    "forge",
    "home",
    "message",
    "notification",
    "observability",
    "vault",
];

/** The greeting package, its view reading its own catalogs and its widget library's. */
export const GREETING = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d2",
    name: "@example/greeting",
    version: "2026.9.0",
});

/** The widget library the greeting package requires as a release, with catalogs of its own. */
export const WIDGETS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d3",
    name: "@example/widgets",
    version: "2026.9.0",
});

/** An app a space has beside the greeting, with a catalog of its own. */
export const BOARD = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d4",
    name: "@example/board",
    version: "2026.9.0",
});

/** The notes package whose views the launches open. */
export const notes = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e1",
    name: "@example/notes",
    version: "2026.9.0",
});

/** A note in a space, listed and edited by the notes package's views. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        key: "slug",
        fields: {
            /** The person who wrote the note. */
            owner: field.subject().caller(),
            /** The name its address writes. */
            slug: field.string(schema.string().min(1)),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: {
            permissions: {
                read: union(relation("owner"), through("scope", "manage")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
    },
    (method) => ({
        get: method.get(),
        create: method.create({ permission: "manage", fields: ["slug", "title"] }),
    }),
    { package: notes },
);

/** The notes package: it reads the person's settings, writes them once asked, and scans notes. */
export const notesPackage = definePackage(
    {
        ...testIdentity,
        objects: [note],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: {
                    user: {
                        home: [setting.permission("read")],
                        space: [note.permission("read"), note.permission("manage")],
                    },
                },
            },
            {
                name: "settings",
                reason: t`Change its settings`,
                on: "use",
                grants: {
                    user: {
                        home: [
                            {
                                permission: setting.permission("write"),
                                where: { installation: { placeholder: "installation" } },
                            },
                        ],
                    },
                },
            },
            { name: "camera", reason: t`Scan notes`, on: "use", sandbox: { camera: {} } },
        ],
    },
    { package: notes },
);

/** A notes package that opens the space's other views. */
export const openingNotesPackage = definePackage(
    {
        ...testIdentity,
        objects: [note],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: {
                    user: {
                        space: [
                            stackObject.installation.permission("list"),
                            stackObject.installation.permission("open"),
                        ],
                    },
                },
            },
        ],
    },
    { package: notes },
);

/** The drafts package, its editor view also opening notes. */
export const drafts = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e2",
    name: "@example/drafts",
    version: "2026.9.0",
});

/** The drafts package, declaring no objects of its own. */
export const draftsPackage = definePackage({ ...testIdentity, objects: [] }, { package: drafts });

/** The tasks package, its objects served by its own installation: tasks their owner completes. */
export const tasks = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c4",
    name: "@example/tasks",
    version: "2026.10.0",
});

/** A task its owner completes. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            /** The person who created the task. */
            owner: field.subject().caller().hidden(),
            /** The title. */
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
            /** The photo. */
            photo: field
                .file({ accept: ["image/*"] })
                .optional()
                .labeled(t.context("label")`photo`),
            /** Whether the task is open or done. */
            status: field
                .state({
                    initial: "open",
                    final: ["done"],
                    transitions: { complete: { from: ["open"], to: "done", permission: "manage" } },
                })
                .labeled(t.context("label")`status`),
        },
        access: {
            permissions: {
                read: union(relation("owner"), through("scope", "manage")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [presentable({})],
    },
    (method) => ({
        get: method.get(),
        create: method.create({ permission: "manage", fields: ["title", "photo"] }),
    }),
    { package: tasks },
);

/** The tasks package's handle: its board reads and manages the person's tasks in the space. */
export const tasksPackage = definePackage(
    {
        ...testIdentity,
        objects: [task],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: { user: { space: [task.permission("read"), task.permission("manage")] } },
            },
        ],
    },
    { package: tasks },
);

/** The tasks package asking to read tasks in the account, with no task ever read. */
export const misplacedTasksPackage = definePackage(
    {
        ...testIdentity,
        objects: [task],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: { user: { account: [task.permission("read")] } },
            },
        ],
    },
    { package: tasks },
);

/** The tasks package asking each user to change its own settings, as every built view asks. */
export const configuredTasksPackage = definePackage(
    {
        ...testIdentity,
        objects: [task],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: {
                    user: {
                        space: "*",
                        home: [
                            {
                                permission: setting.permission("write"),
                                where: { installation: { placeholder: "installation" } },
                            },
                        ],
                    },
                },
            },
        ],
    },
    { package: tasks },
);

/** The tasks package asking each user for every permission they have in the space. */
export const delegatedTasksPackage = definePackage(
    {
        ...testIdentity,
        objects: [task],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: { user: { space: "*" } },
            },
        ],
    },
    { package: tasks },
);

/** A row's identifier. */
export const Identified = schema.looseObject({ id: schema.string() });

/** A row's title. */
export const Titled = schema.looseObject({ title: schema.string() });

/** The headers a browser sends with a person's own page load. */
export const DOCUMENT = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

/** The headers a browser sends with a frame's page load. */
export const FRAME = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };

/** The launch in a view's document, in the parts a scenario reads. */
export const Launched = schema.looseObject({ view: schema.string() });

/** Write a notes build with a home view listing notes and an editor presenting them. */
export function notesBuild(
    crypto: Crypto,
    built: PackageVersion = notes,
    described: typeof notesPackage = notesPackage,
): Promise<BuildReader> {
    return TestViewBuild.of(
        built,
        {
            home: {
                entrypoint: "browser/home.js",
                stylesheets: [],
                sandbox: { camera: {} },
                routes: [
                    {
                        path: "/",
                        search: "view",
                        objects: {},
                        priority: "default",
                        collection: null,
                        title: null,
                    },
                    {
                        path: "/:note",
                        search: "view",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "option",
                        collection: null,
                        title: null,
                    },
                ],
                panels: [],
                actions: [],
                opens: [],
                categories: ["main"],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/home-module.js" },
            },
            editor: {
                entrypoint: "browser/editor.js",
                stylesheets: [],
                sandbox: {},
                routes: [
                    {
                        path: "/:note",
                        search: "view",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "default",
                        collection: null,
                        title: null,
                    },
                ],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/editor-module.js" },
            },
        },
        { package: described },
        crypto,
    );
}

/** Write a drafts build with an editor view of notes, named as the notes build's editor. */
export function draftsBuild(crypto: Crypto): Promise<BuildReader> {
    return TestViewBuild.of(
        drafts,
        {
            editor: {
                entrypoint: "browser/editor.js",
                stylesheets: [],
                sandbox: {},
                routes: [
                    {
                        path: "/:note",
                        search: "view",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "default",
                        collection: null,
                        title: null,
                    },
                ],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/editor-module.js" },
            },
        },
        { package: draftsPackage },
        crypto,
    );
}

/** Write the tasks build with its board view, declaring the stack service. */
export function tasksBuild(
    crypto: Crypto,
    described: typeof tasksPackage = tasksPackage,
): Promise<BuildReader> {
    // describe the board view
    const board = {
        entrypoint: "browser/board.js",
        stylesheets: [],
        sandbox: {},
        routes: [],
        panels: [],
        actions: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [installationPackage.id],
        render: { mode: "client" as const, module: "browser/board-module.js" },
    };

    // declare the task object, package and board view
    const declared = [
        {
            kind: "object",
            kindPackageId: objectDefinition.id,
            name: "task",
            description: describeObject(task),
        },
        {
            kind: "package",
            kindPackageId: objectDefinition.id,
            name: "default",
            description: describePackage(described),
        },
        {
            kind: "view",
            kindPackageId: viewPackage.id,
            name: "board",
            description: {
                name: "board",
                title: t`Board`,
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [installationPackage.id],
                render: { mode: "client", module: "browser/board-module.js" },
            },
        },
    ];

    // serve the board from the browser output
    const outputs = {
        browser: {
            runtime: "browser" as const,
            emit: true,
            workloads: {},
            views: { board },
            directory: "browser",
            exports: {},
            peers: {},
        },
    };

    return MemoryBuild.of(tasks, declared, crypto, {
        files: new Map([
            [board.entrypoint, new TextEncoder().encode("export {};\n")],
            [board.render.module, new TextEncoder().encode('export const view = "board";\n')],
        ]),
        ...describedBuild(declared, outputs),
        outputs,
    });
}

/** The articles package, its articles published by their owner through links. */
export const articles = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c5",
    name: "@example/articles",
    version: "2026.10.0",
});

/** An article its owner shares, publicly through a link. */
export const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
        scope: space,
        fields: {
            /** The title. */
            title: field.string(schema.string().min(1)).labeled(t.context("label")`title`),
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [presentable({}), shareable({ isPublic: true }), tracked({ by: "read" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({
            limits: { rate: { count: 1, every: { hours: 1 } }, key: "caller" },
        }),
    }),
    { package: articles },
);

/** The articles package's handle: its reader reads, writes and shares the person's articles. */
export const articlesPackage = definePackage(
    {
        ...testIdentity,
        objects: [article],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: {
                    user: {
                        space: [
                            article.permission("read"),
                            article.permission("comment"),
                            article.permission("write"),
                            article.permission("manage"),
                        ],
                    },
                },
            },
        ],
    },
    { package: articles },
);

/** Write the articles build with its reader view. */
export function articlesBuild(crypto: Crypto): Promise<BuildReader> {
    // describe the reader view
    const reader = {
        entrypoint: "browser/reader.js",
        stylesheets: [],
        sandbox: {},
        routes: [],
        panels: [],
        actions: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "client" as const, module: "browser/reader-module.js" },
    };

    // declare the article object, package and reader view
    const declared = [
        {
            kind: "object",
            kindPackageId: objectDefinition.id,
            name: "article",
            description: describeObject(article),
        },
        {
            kind: "package",
            kindPackageId: objectDefinition.id,
            name: "default",
            description: describePackage(articlesPackage),
        },
        {
            kind: "view",
            kindPackageId: viewPackage.id,
            name: "reader",
            description: {
                name: "reader",
                title: t`Reader`,
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/reader-module.js" },
            },
        },
    ];

    // emit the browser output
    const outputs = {
        browser: {
            runtime: "browser" as const,
            emit: true,
            workloads: {},
            views: { reader },
            directory: "browser",
            exports: {},
            peers: {},
        },
    };

    return MemoryBuild.of(articles, declared, crypto, {
        files: new Map([
            [reader.entrypoint, new TextEncoder().encode("export {};\n")],
            [reader.render.module, new TextEncoder().encode("export {};\n")],
        ]),
        ...describedBuild(declared, outputs),
        outputs,
    });
}

/** A space a computer serves, with the owner signed in on the computer's device. */
export interface Served {
    /** The computer serving the space. */
    readonly computer: TestComputer;
    /** The region's cloud computer, serving the forge of its home. */
    readonly cloud: TestComputer;
    /** The owner's login on the computer's device. */
    readonly login: Identifier<"login">;
    /** The space. */
    readonly spaceId: Identifier<"space">;
    /** The space's address: its name and its account's handle. */
    readonly address: string;
}

/** Serve the owner's home on its cloud computer, with the organization publishing the packages. */
export async function openHome(): Promise<Served> {
    // open the home world and its cloud computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { login } = world;
    const { owner } = home.world;
    const address = `@${owner.handle}`;

    return { computer: home, cloud: home, login, spaceId: owner.home, address };
}

/** Serve a second space of the owner's account on the home's computer, with its Home. */
export async function openSecond(home: Served): Promise<Served> {
    const { owner } = home.computer.world;
    const spaceId = await home.computer.space(home.login, owner.account, "second");

    return { ...home, spaceId, address: `@${owner.handle}/second` };
}

/** Serve a work space of the owner's account on their own computer in the home's world. */
export async function openWork(home: Served): Promise<Served> {
    // enroll the owner's computer through the relay in their account, and create the space on it
    const relay = home.computer.relay();
    const computer = await TestComputer.open({
        world: home.computer.world,
        relay: { kind: "url", url: relay.url },
    });
    const { owner } = computer.world;
    const signedIn = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(signedIn, owner.account);
    const spaceId = await computer.space(signedIn.id, owner.account, "work");
    const address = `@${owner.handle}/work`;

    return {
        computer,
        cloud: home.cloud,
        login: signedIn.id,
        spaceId,
        address,
    };
}

/** Serve the owner's work space shared with a second person by invitation. */
export async function openShared(
    home: Served,
): Promise<Served & { readonly member: Identifier<"login"> }> {
    // serve the work space, and sign the second person in on its computer
    const opened = await openWork(home);
    const { computer, spaceId } = opened;
    const member = await computer.signIn(MEMBER_EMAIL);

    // invite them to own the space with the owner, and accept as them from their own listing
    const object = space.reference(computer.world.owner.account, spaceId);
    const inviting = await computer.device.session(opened.login);
    const invitation = await inviting.client(objectPackage).invitation.create({
        object,
        role: Role.OWNER,
        subject: principal.user.reference(Scope.universe.id, member.subject.id),
    });
    const accepting = await computer.device.session(member.id);
    const { items } = await accepting
        .client(accountPackage)
        .user.invitations({ id: member.subject.id });
    expect(items.map((each) => each.id)).toEqual([invitation.id]);
    await accepting.client(objectPackage).invitation.accept({
        scope: computer.world.owner.account,
        id: invitation.id,
    });

    return { ...opened, member: member.id };
}

/** Publish a build as the owner of its scope and install it in a served space, until applied. */
export async function install(
    served: Served,
    build: BuildReader,
    name: string,
    builds: readonly BuildReader[] = [],
) {
    // make an image of the build with the builds it runs with
    const { world } = served.computer;
    await served.cloud.publish(await world.distribution.image(build, builds), world.owner);

    return served.computer.install(served.login, served.spaceId, build, name);
}

/** Install tasks in a machine's space, applied with its objects served. */
export async function installTasks(served: Served) {
    return install(served, await tasksBuild(served.computer.environment.crypto), "tasks");
}

/** Open a view as the signed-in owner, like a browser opening its launch. */
export async function openPage(served: Served, address: Address) {
    // launch it, then exchange its token
    const { device, computer } = served.computer;
    const listener = computer;
    const session = await device.session(served.login);
    const signedIn = await device.signedIn(served.login);
    const launched = await launch(device, session, address);
    const grant = present(
        await session.granted(principal.installation.reference(launched.space, launched.target)),
        "the owner's grant to the view's installation",
    );
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const origin = new URL(launched.url).origin;

    // send from the page's own origin with its cookie
    const fetch = (request: Request) => {
        // attach the session cookie and same-origin header
        const headers = new Headers(request.headers);
        headers.set("cookie", cookie);
        headers.set("sec-fetch-site", "same-origin");

        return listener.fetch(new Request(request, { headers }));
    };

    // connect from the page to its space's store
    const connect = (scope: string, options: PageConnection = {}) =>
        connectPage(served, { origin, fetch }, scope, options);

    return { session, signedIn, grant, launched, exchanged, cookie, origin, fetch, connect };
}

/** How a page connects to a store. */
interface PageConnection {
    /** Send the upgrade another way than the page's requests. */
    readonly send?: (request: Request) => Promise<Response>;
    /** The positions the page read so far. */
    readonly bookmark?: Bookmark;
    /** The path of the store, the scope's own by default. */
    readonly mount?: string;
}

/** Call over a connection's socket with a session. */
export function callAs(connection: ObjectConnection, session: string): ObjectConnection {
    return connection.as(async (request) => {
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${session}`);

        return new Request(request, { headers });
    });
}

/** Connect to a home through its tasks installation, built from a package. */
export async function connectTasks(described: typeof tasksPackage) {
    // install notes and tasks
    const opened = await openHome();
    const { crypto } = opened.computer.environment;
    await install(opened, await notesBuild(crypto), "notes");
    await install(opened, await tasksBuild(crypto, described), "tasks");
    const connect = async (installation: string, path: string) => {
        const address = ViewAddress.of({ space: opened.address, installation, path });
        const page = await openPage(opened, address);

        return { page, store: page.connect(opened.spaceId) };
    };

    // write a note as the owner through notes
    const written = await connect("notes", "/");
    await written.store.run(note, "create", { slug: "groceries", title: "Groceries" });

    return { opened, tasks: await connect("tasks", "/board") };
}

/** Connect from a page to a scope's store, the upgrade sent like the page's other requests. */
export function connectPage(
    { computer }: Served,
    page: {
        /** The page's origin. */
        readonly origin: string;
        /** Send a request as the page. */
        readonly fetch: (request: Request) => Promise<Response>;
    },
    scope: string,
    options: PageConnection = {},
) {
    const host = computer.machine.sockets;

    return ObjectConnection.open({
        scope,
        url: ObjectConnection.url(`${page.origin}${options.mount ?? ScopePath.of(scope)}`),
        network: host.network(options.send ?? page.fetch),
        ...(options.bookmark === undefined ? {} : { bookmark: options.bookmark }),
        environment: computer.device.environment,
    });
}

/** Describe the refusal an origin answers with in its JSON body. */
export function answered(
    code: string,
    reason: string,
    status: number,
    message: string,
    domain = "@destack/machine",
): [number, string] {
    return [
        status,
        JSON.stringify({
            defined: true,
            code,
            status,
            message,
            reason,
            domain,
        }),
    ];
}

/** Describe a response by its status and text. */
export async function summary(response: Response): Promise<[number, string]> {
    return [response.status, await response.text()];
}

/** Read a header a response must have, failing when it is missing. */
export function header(response: Response, name: string): string {
    return present(
        response.headers.get(name),
        `the ${name} header of the ${response.status} answer`,
    );
}

/** Register a browser client from a page's origin. */
export function registerClient(
    page: Pick<Awaited<ReturnType<typeof openPage>>, "origin" | "fetch">,
    id: Identifier<"client">,
): Promise<Response> {
    return page.fetch(
        new Request(`${page.origin}${OriginPath.session}`, {
            method: "POST",
            body: JSON.stringify({ id, name: "Firefox", platform: "macOS" }),
        }),
    );
}

/** Register a browser client with a key from a page's origin, and bind the page to it. */
export async function bindClient(
    page: Pick<Awaited<ReturnType<typeof openPage>>, "origin" | "fetch">,
    environment: Environment,
): Promise<Identifier<"client">> {
    // register the client with a key
    const client = Identifier.create("client", environment);
    const { pair } = await KeyPair.generate(environment.crypto);
    const prove = (request?: ProofRequest) =>
        Proof.sign(
            pair.privateKey,
            pair.publicKey,
            client,
            environment.clock.now(),
            environment,
            request,
        );
    const registered = await registerClient(page, client);
    const keyed = await page.fetch(
        new Request(`${page.origin}${OriginPath.key}`, {
            method: "POST",
            body: JSON.stringify({ client, publicKey: pair.publicKey, proof: await prove() }),
        }),
    );

    // bind the page by a proof of the request
    const url = `${page.origin}${OriginPath.bind}`;
    const proof = await prove({ method: "POST", url });
    const bound = await page.fetch(
        new Request(url, { method: "POST", headers: { [PROOF_HEADER]: proof } }),
    );
    expect([registered.status, keyed.status, bound.status]).toEqual([201, 200, 200]);

    return client;
}

/** The most redirects a page load follows, as browsers do. */
const REDIRECTS = 20;

/** A person's browser at a space's Home and its apps, signed in through the issuer's pages. */
export class TestVisit {
    /** The browser, with its session at the issuer. */
    readonly browser: TestBrowser;
    /** The space's origin. */
    readonly origin: string;
    /** The space Home serves. */
    readonly #served: Served;
    /** The person's email address. */
    readonly #email: string;
    /** The cookies of each of the space's origins, by origin and name. */
    readonly #cookies = new Map<string, Map<string, string>>();
    /** The URI of the authenticator the person enrolled, absent before. */
    #authenticator: string | undefined;

    /** Describe a person's browser at a space's origin. */
    constructor(served: Served, browser: TestBrowser, origin: string, email: string) {
        // store the browser, the space and the person
        this.#served = served;
        this.browser = browser;
        this.origin = origin;
        this.#email = email;
    }

    /** Open a space's Home in a new browser of a person. */
    static async open(served: Served, email: string): Promise<TestVisit> {
        // connect a new browser to the issuer
        const { simulation } = served.computer.world;
        const environment = simulation.environment("browser");
        const browser = new TestBrowser(
            TEST_UNIVERSE.issuer,
            (request) => environment.network.fetch(request),
            "en",
            environment,
            simulation,
        );
        const visit = new TestVisit(served, browser, await spaceOriginOf(served), email);
        await visit.navigate(`${visit.origin}/`);

        return visit;
    }

    /** Enroll an authenticator in the browser's session. */
    async enroll(): Promise<void> {
        this.#authenticator = (await this.browser.enroll()).uri;
    }

    /** Load a page, answering the issuer's pages, and read the address it ends at. */
    async navigate(address: string): Promise<string> {
        // load each page the answers lead to
        let last = address;
        let next: string | undefined = address;
        for (let passed = 0; next !== undefined; passed += 1) {
            // refuse a page that never loads
            if (passed >= REDIRECTS) {
                throw new TypeError(`the page redirected more than ${String(REDIRECTS)} times`);
            }

            // sign in and consent at the issuer or its pages until it returns to the space
            const { origin } = new URL(next);
            if (origin === TEST_UNIVERSE.origin || origin === TEST_UNIVERSE.pages) {
                next = await this.browser.authorize(
                    next,
                    {
                        email: this.#email,
                        code: () => this.#code(),
                        authenticator: () => this.#factor(),
                    },
                    ({ origin: target }) =>
                        target !== TEST_UNIVERSE.origin && target !== TEST_UNIVERSE.pages,
                );
            }
            // follow a page of the space
            else {
                const answer: Response = await this.fetch(new Request(next, { headers: DOCUMENT }));
                await answer.body?.cancel();
                last = next;
                next = TestVisit.#next(answer, next);
            }
        }

        return last;
    }

    /** Send a request from its own origin with the origin's cookies, storing the answer's. */
    readonly fetch = async (request: Request): Promise<Response> => {
        // attach the origin's cookies and the same-origin header
        const { origin } = new URL(request.url);
        const cookies = this.#cookies.get(origin) ?? new Map<string, string>();
        const headers = new Headers(request.headers);
        headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
        headers.set("sec-fetch-site", "same-origin");
        const answer = await this.#served.computer.computer.fetch(
            new Request(request, { headers }),
        );

        // store the cookies it sets and forget the ones it clears
        for (const cookie of answer.headers.getSetCookie()) {
            const [assignment = "", ...attributes] = cookie.split(";");
            const [name = "", ...value] = assignment.split("=");
            const isCleared = attributes.some((each) => /^\s*max-age=0$/iu.test(each));
            if (isCleared) {
                cookies.delete(name);
            } else {
                cookies.set(name, value.join("="));
            }
        }
        this.#cookies.set(origin, cookies);

        return answer;
    };

    /** Store Home's session cookie. */
    store(token: string): void {
        const { name } = new OriginCookie(SESSION_COOKIE, new URL(this.origin));
        this.#cookies.set(this.origin, new Map([[name, token]]));
    }

    /** Load Home before and after an end, once the space received it. */
    async end(end: () => PromiseLike<unknown>): Promise<[before: string, after: string]> {
        // load it, end it and wait for the space
        const before = await this.load();
        await end();
        await this.#served.computer.world.simulation.sleep(ARRIVAL_MILLISECONDS);

        return [before, await this.load()];
    }

    /** Load Home again: "open" while signed in, else where the page goes or why it fails. */
    async load(): Promise<string> {
        // load it as a document
        const address = `${this.origin}/`;
        const answer = await this.fetch(new Request(address, { headers: DOCUMENT }));
        await answer.body?.cancel();
        const next = TestVisit.#next(answer, address);

        // read where it goes, else its refusal
        if (next !== undefined) {
            return new URL(next).pathname;
        } else {
            return answer.ok ? "open" : `failed ${String(answer.status)}`;
        }
    }

    /** Run a call of a scope from a page's origin, "done" or why it is refused. */
    async run(
        origin: string,
        scope: string,
        type: ObjectType,
        name: string,
        input: JsonObject,
    ): Promise<string> {
        const page = { origin, fetch: this.fetch };
        const refused = await refusal(
            connectPage(this.#served, page, scope).run(type, name, input),
        );

        return typeof refused === "string" ? refused : refused[1];
    }

    /** Read the page an answer sends the browser to, absent for a page that loads. */
    static #next(answer: Response, address: string): string | undefined {
        const next =
            answer.headers.get("location") ?? answer.headers.get("refresh")?.split("; url=")[1];

        return next === undefined ? undefined : new URL(next, address).href;
    }

    /** Read the code the issuer mailed last. */
    async #code(): Promise<string> {
        const { mail } = this.#served.computer.world.universe;

        return present((await mail.codes()).at(-1), "the mailed code").otp;
    }

    /** Read the code the person's authenticator shows some steps from now. */
    #factor(): Promise<string> {
        const { environment } = this.#served.computer.world.universe;

        return authenticatorCode(
            present(this.#authenticator, "the person's authenticator"),
            environment,
        );
    }
}

/** Read the first cookie a response sets. */
export function firstCookie(response: Response): string {
    return nth(header(response, "set-cookie").split(";"), 0);
}

/** List the events of a server-sent event stream by name, skipping its comments. */
export function eventsOf(stream: string): string[] {
    return stream
        .split("\n\n")
        .flatMap((frame) => frame.split("\n").filter((line) => line.startsWith("event: ")))
        .map((line) => line.slice("event: ".length));
}

/** Read the data of each event of a stream. */
export function dataOf(stream: string): string[] {
    return stream
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice("data: ".length));
}

/** Read the context in a view's document, else the body of a response without one. */
export async function contextOf(document: Response): Promise<unknown> {
    const text = await document.text();
    const embedded = /id="destack-view">(.*?)<\/script>/u.exec(text);

    return embedded === null ? text : JSON.parse(nth(embedded, 1));
}

/** Read a document's view, or its text when it embeds no view. */
export async function viewOf(document: Response): Promise<string> {
    const context = await contextOf(document);

    return typeof context === "string" ? context : Launched.parse(context).view;
}

/** Write the origin of a space's installation at the scenario's listener. */
export async function originOf(served: Served, name: string): Promise<string> {
    const label = InstallationOrigin.format({ ...SpaceAddress.origin(served.address), name });
    const { port } = new URL(await served.computer.device.origin());

    return `http://${label}.space.localhost:${port}`;
}

/** Write the origin of a space at the scenario's listener. */
export async function spaceOriginOf(served: Served): Promise<string> {
    const label = SpaceOrigin.format(SpaceAddress.origin(served.address));
    const { port } = new URL(await served.computer.device.origin());

    return `http://${label}.space.localhost:${port}`;
}

/** A person's shell in a served space: signed in, calling its origin and framing its apps. */
export class TestHome {
    /** The space Home serves. */
    readonly served: Served;
    /** The space's origin. */
    readonly origin: string;
    /** The shell's session cookie. */
    readonly cookie: string;

    /** Address the shell of a space with its session cookie. */
    constructor(served: Served, origin: string, cookie: string) {
        this.served = served;
        this.origin = origin;
        this.cookie = cookie;
    }

    /** Sign a person in at a space's origin through the issuer. */
    static async signIn(served: Served, person: TestPerson): Promise<TestHome> {
        // load the shell, approving each issuer redirect until it answers its page
        const { universe } = served.computer.world;
        const listener = served.computer.computer;
        const origin = await spaceOriginOf(served);
        let response = await listener.fetch(new Request(`${origin}/`, { headers: DOCUMENT }));
        while (URL.canParse(header(response, "location"))) {
            const approved = await universe.approve(header(response, "location"), person);
            const cookie = firstCookie(response);
            response = await listener.fetch(new Request(approved, { headers: { cookie } }));
        }

        return new TestHome(served, origin, firstCookie(response));
    }

    /** Fetch a path of the space's origin as the shell. */
    fetch(path: string, init: RequestInit = {}): Promise<Response> {
        return this.send(new Request(`${this.origin}${path}`, init));
    }

    /** Send a request as the shell, with its cookie. */
    send(request: Request): Promise<Response> {
        // add the cookie
        const headers = new Headers(request.headers);
        headers.set("cookie", this.cookie);
        headers.set("sec-fetch-site", "same-origin");

        return this.served.computer.computer.fetch(new Request(request, { headers }));
    }

    /** Call over a connection of Home as a mounted installation, as the page's worker does. */
    callAs(connection: ObjectConnection, installation: string): ObjectConnection {
        // sign with the session its worker exchanges
        const { clock } = this.served.computer.environment;
        const signing = DeviceRequest.signing(
            { root: this.origin, session: null },
            { network: { fetch: (request) => this.send(request) }, clock },
        );
        const actor = principal.installation.reference(this.served.spaceId, installation);

        return connection.as(signing({ actors: [actor] }));
    }

    /** Exchange the person's session for that of a mounted installation. */
    async sessionOf(installation: string): Promise<string> {
        return await DeviceRequest.exchange({ root: this.origin, session: null }, installation, {
            network: { fetch: (request) => this.send(request) },
        });
    }

    /** Exchange the person's session for an app's page at the space's token endpoint (RFC 8693). */
    async exchange(name: string, path = "/"): Promise<string> {
        // ask for the view's URL as the resource
        const form = new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
            resource: `${await originOf(this.served, name)}${path}`,
        });
        const response = await this.fetch(OriginPath.token, { method: "POST", body: form });
        if (!response.ok) {
            throw Failure.error(await Failure.read(response));
        }

        return SessionToken.parse(await response.json()).access_token;
    }

    /** Exchange the person's session for an app's mount head, from a page of a link. */
    async mount(name: string, path: string, link: string): Promise<PageHead | "blocked"> {
        // ask for the view's URL beside the page's link
        const form = new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
            resource: `${await originOf(this.served, name)}${path}`,
            [BUILD_PARAMETER]: link,
        });
        const response = await this.fetch(OriginPath.token, { method: "POST", body: form });
        const token: unknown = await response.json();

        return "mount_blocked" in schema.looseObject({}).parse(token)
            ? "blocked"
            : schema.looseObject({ head: PageHead }).parse(token).head;
    }

    /** Load an app's page in a frame of the shell. */
    async frame(name: string, path = "/") {
        // load the view signed out
        const listener = this.served.computer.computer;
        const origin = await originOf(this.served, name);
        const asked = await listener.fetch(new Request(`${origin}${path}`, { headers: FRAME }));
        const attempt = firstCookie(asked);

        // authorize at the space's origin and return the code
        const authorized = await listener.fetch(
            new Request(header(asked, "location"), { headers: { cookie: this.cookie, ...FRAME } }),
        );
        const returned = await listener.fetch(
            new Request(header(authorized, "location"), { headers: { cookie: attempt, ...FRAME } }),
        );

        // load the view with the app's session
        const cookie = firstCookie(returned);
        const loaded = new URL(header(returned, "location"), origin);
        const document = await listener.fetch(
            new Request(loaded.href, { headers: { cookie, ...FRAME } }),
        );

        return { origin, cookie, document };
    }
}

/** Write the hostname label of the notes installation of a space. */
export function notesLabel(address: SpaceAddress): string {
    return InstallationOrigin.format({ ...SpaceAddress.origin(address), name: "notes" });
}

/** Open the view an address locates as a person from a device. */
export async function launch(
    device: Pick<ComputerDevice, "launch" | "locate">,
    session: Session<UserIdentity>,
    address: Address,
    further: readonly PermissionReference[] = [],
): ReturnType<ComputerDevice["launch"]> {
    const location = await session.resolve(address, undefined, (each) => device.locate(each));

    return await device.launch(session, location, further, APPROVING);
}

/** The prefix of a module URL. */
export const MODULE_PREFIX = /^\/\.destack\/module\/[0-9a-f]{64}\.[0-9a-f]{16}\//u;

/** The path of a bundle's chunk at an origin. */
export const CHUNK_PATH =
    /^\/\.destack\/(?:chunk|bundle\.[0-9a-f]{64}\.[0-9a-f]{64})\/[0-9a-f]{64}\.js$/u;
