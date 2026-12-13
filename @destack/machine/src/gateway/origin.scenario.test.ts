import { HOME_INSTALLATION } from "@destack/account/object";
import { PLAN_PACKAGE, TEST_UNIVERSE } from "@destack/universe/test";
import { describedBuild, testIdentity } from "@destack/object/test";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { type Crypto, Pipe, WebSocketUpgrade } from "@destack/environment";
import { testHost } from "@destack/test/host";
import accountPackage from "@destack/account/package";
import { APPROVING, TestDns, type TestPerson } from "@destack/account/test";
import { KeyPair, Proof, PROOF_HEADER } from "@destack/identity";
import * as accountObject from "@destack/account/object";
import { space, user } from "@destack/account/object";
import {
    ANONYMOUS,
    anyone,
    LinkSecret,
    type PermissionReference,
    principal,
    relation,
    Role,
} from "@destack/access";
import type { Session, UserIdentity } from "@destack/account/client";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import type { ComputerDevice } from "../computer/device/index.ts";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import {
    defineObject,
    field,
    definePackage,
    PackageMount,
    PART_BYTES,
    ObjectFile,
    ObjectFilePart,
    EDITION_HEADER,
    VERSION_HEADER,
    Bookmark,
    CallError,
    presentable,
    shareable,
    Address,
    ScopePath,
} from "@destack/object";
import { comment } from "@destack/social/object";
import { ObjectCollection, ObjectFileClient, ObjectConnection } from "@destack/object/client";
import { describeObject, describePackage } from "@destack/object/inspect";
import { eq } from "@destack/db";
import type { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { OriginPath, PackageId, PackageVersion, Sandbox } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import objectDefinition from "@destack/object/destack.json" with { type: "json" };
import { RequestId, ObjectReference, Scope } from "@destack/sync";
import { Digest, Identifier, nth, present, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import * as stackObject from "@destack/installation/object";
import objectPackage from "@destack/object/package";
import installationPackage from "@destack/installation/package";
import { expect, refusal, test } from "@destack/test";
import {
    BUILD_PARAMETER,
    SCENARIO_VIEW,
    OpenPath,
    RELOAD_EVENT,
    TOKEN_PARAMETER,
    ViewAddress,
    ViewContext,
    ViewState,
} from "@destack/view/declare";
import viewPackage from "@destack/view/destack.json" with { type: "json" };
import { HEAD_PLACEHOLDER, PageHead } from "@destack/view/declare";
import { LINK_COOKIE, SESSION_COOKIE } from "./origin.ts";
import { OWNER_EMAIL, TestComputer } from "../computer/test/index.ts";
import { TestViewBuild } from "./test/view.ts";
import { argument, plural, t } from "@destack/locale";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** The address of a second person signing in on the owner's computer. */
const MEMBER_EMAIL = "member@example.test";

/** The installations of a space: the fixture Home and the services it requires. */
const SPACE_INSTALLATIONS = ["home", "message", "notification", "observability", "social", "vault"];

/** The greeting package, whose view reads its own catalogs and its widget library's. */
const GREETING = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d2",
    name: "@example/greeting",
    version: "2026.9.0",
});

/** The widget library the greeting package requires as a release, with catalogs of its own. */
const WIDGETS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d3",
    name: "@example/widgets",
    version: "2026.9.0",
});

/** The notes package whose views the launches open. */
const notes = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e1",
    name: "@example/notes",
    version: "2026.9.0",
});

/** A note in a space, which the notes package's views list and edit. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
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
            permissions: { read: relation("owner"), manage: relation("owner") },
        },
    },
    (method) => ({
        get: method.get(),
        create: method.create({ permission: "manage", fields: ["slug", "title"] }),
    }),
    { package: notes },
);

/** The notes package: it reads the person's settings, writes them once asked, and scans notes. */
const notesPackage = definePackage(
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
                reason: t`Change your settings`,
                on: "use",
                grants: { user: { home: [setting.permission("write")] } },
            },
            { name: "camera", reason: t`Scan notes`, on: "use", sandbox: { camera: {} } },
        ],
    },
    { package: notes },
);

/** A notes package that opens the space's other views. */
const openingNotesPackage = definePackage(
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

/** The drafts package, whose editor view also opens notes. */
const drafts = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000e2",
    name: "@example/drafts",
    version: "2026.9.0",
});

/** The drafts package, declaring no objects of its own. */
const draftsPackage = definePackage({ ...testIdentity, objects: [] }, { package: drafts });

/** The tasks package, whose objects its own installation serves: tasks their owner completes. */
const tasks = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c4",
    name: "@example/tasks",
    version: "2026.10.0",
});

/** A task its owner completes. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: space,
        fields: {
            /** The person who created the task. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** The photo. */
            photo: field.file({ accept: ["image/*"] }).optional(),
            /** Whether the task is open or done. */
            status: field.state({
                initial: "open",
                final: ["done"],
                transitions: { complete: { from: ["open"], to: "done", permission: "manage" } },
            }),
        },
        access: {
            permissions: { read: relation("owner"), manage: relation("owner") },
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
const tasksPackage = definePackage(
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

/** The tasks package asking to read tasks in the account, where tasks are never read. */
const misplacedTasksPackage = definePackage(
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

/** The tasks package asking each user for every permission they have in the space. */
const delegatedTasksPackage = definePackage(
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
const Identified = schema.looseObject({ id: schema.string() });

/** A row's title. */
const Titled = schema.looseObject({ title: schema.string() });

/** The headers a browser sends with a person's own page load. */
const DOCUMENT = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

/** The headers a browser sends with a frame's page load. */
const FRAME = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };

/** The launch in a view's document, in the parts a scenario reads. */
const Launched = schema.looseObject({
    view: schema.string(),
    objects: schema.record(schema.string(), ObjectReference),
});

/** Write a notes build with a home view listing notes and an editor presenting them. */
function notesBuild(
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
                sandbox: { "clipboard-write": {} },
                screens: [
                    { path: "/", objects: {}, priority: "default" },
                    {
                        path: "/:note",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "option",
                    },
                ],
                panels: [],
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
                screens: [
                    {
                        path: "/:note",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "default",
                    },
                ],
                panels: [],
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
function draftsBuild(crypto: Crypto): Promise<BuildReader> {
    return TestViewBuild.of(
        drafts,
        {
            editor: {
                entrypoint: "browser/editor.js",
                stylesheets: [],
                sandbox: {},
                screens: [
                    {
                        path: "/:note",
                        objects: { note: { packageId: notes.id, type: "note" } },
                        priority: "default",
                    },
                ],
                panels: [],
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

/** Write the tasks build with its board view, which declares the stack service. */
function tasksBuild(
    crypto: Crypto,
    described: typeof tasksPackage = tasksPackage,
): Promise<BuildReader> {
    const board = {
        entrypoint: "browser/board.js",
        stylesheets: [],
        sandbox: {},
        screens: [],
        panels: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [installationPackage.id],
        render: { mode: "client" as const, module: "browser/board-module.js" },
    };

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
                screens: [],
                panels: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [installationPackage.id],
                render: { mode: "client", module: "browser/board-module.js" },
            },
        },
    ];

    // render the board in the view workload a view build derives
    const rendering = TestViewBuild.views(tasks);

    const outputs = {
        ...rendering.outputs,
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
            [board.render.module, new TextEncoder().encode("export {};\n")],
            ...rendering.files,
        ]),
        ...describedBuild(declared, tasks.id, KNOWN_TYPES, outputs),
        outputs,
    });
}

/** The articles package, whose articles their owner publishes through links. */
const articles = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c5",
    name: "@example/articles",
    version: "2026.10.0",
});

/** An article its owner shares, publicly through a link. */
const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "Article", other: "Articles" })}`,
        scope: space,
        fields: {
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        attachments: [comment.attach({ by: "comment" })],
        traits: [presentable({}), shareable({ isPublic: true })],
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
const articlesPackage = definePackage(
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
function articlesBuild(crypto: Crypto): Promise<BuildReader> {
    const reader = {
        entrypoint: "browser/reader.js",
        stylesheets: [],
        sandbox: {},
        screens: [],
        panels: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "client" as const, module: "browser/reader-module.js" },
    };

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
                screens: [],
                panels: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/reader-module.js" },
            },
        },
    ];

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
        ...describedBuild(
            declared,
            articles.id,
            [...KNOWN_TYPES, ...article.attachments.map((attachment) => attachment.object)],
            outputs,
        ),
        outputs,
    });
}

/** A space a computer serves, with the owner signed in on the computer's device. */
interface Served {
    /** The computer serving the space. */
    readonly computer: TestComputer;
    /** The region's cloud computer, which serves the forge of its home. */
    readonly cloud: TestComputer;
    /** The owner's login on the computer's device. */
    readonly login: Identifier<"login">;
    /** The space. */
    readonly spaceId: Identifier<"space">;
    /** The space's address: its name and its account's handle. */
    readonly address: string;
}

/** Serve the owner's home on its cloud computer, with the organization publishing the packages. */
async function openHome(): Promise<Served> {
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { login } = world;
    const { owner } = home.world;
    const address = `@${owner.handle}`;

    return { computer: home, cloud: home, login, spaceId: owner.home, address };
}

/** Serve a second space of the owner's account on the home's computer, with its Home. */
async function openSecond(home: Served): Promise<Served> {
    const { owner } = home.computer.world;
    const spaceId = await home.computer.space(home.login, owner.account, "second");

    return { ...home, spaceId, address: `@${owner.handle}/second` };
}

/** Serve a work space of the owner's account on their own computer in the home's world. */
async function openWork(home: Served): Promise<Served> {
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
async function openShared(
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
        scope: computer.world.owner.account,
        object,
        relationship: {
            role: Role.OWNER,
            subject: principal.user.reference(Scope.universe.id, member.subject.id),
        },
    });
    const accepting = await computer.device.session(member.id);
    const { items } = await accepting
        .client(accountPackage)
        .user.invited({ id: member.subject.id });
    expect(items.map((each) => each.id)).toEqual([invitation.id]);
    await accepting.client(objectPackage).invitation.accept({
        scope: computer.world.owner.account,
        id: invitation.id,
    });

    return { ...opened, member: member.id };
}

/** Publish a build as the owner of its scope and install it in a served space, until applied. */
async function install(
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
async function installTasks(served: Served) {
    return install(served, await tasksBuild(served.computer.environment.crypto), "tasks");
}

/** Open a view as the signed-in owner, as a browser opens its launch. */
async function openPage(served: Served, address: Address) {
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
        const headers = new Headers(request.headers);
        headers.set("cookie", cookie);
        headers.set("sec-fetch-site", "same-origin");

        return listener.fetch(new Request(request, { headers }));
    };

    // connect from the page to its space's store, the upgrade sent like the page's other requests
    const host = present(computer.machine.hibernation, "the computer's sockets");
    const connect = (
        scope: string,
        options: {
            readonly send?: typeof fetch;
            readonly bookmark?: Bookmark;
            readonly mount?: string;
        } = {},
    ) =>
        ObjectConnection.open({
            scope,
            url: ObjectConnection.url(`${origin}${options.mount ?? ScopePath.of(scope)}`),
            websocket: (url, protocols) =>
                host.open(options.send ?? fetch, WebSocketUpgrade.to(url, protocols)),
            ...(options.bookmark === undefined ? {} : { bookmark: options.bookmark }),
            environment: device.environment,
        });

    return { session, signedIn, grant, launched, exchanged, cookie, origin, fetch, connect };
}

/** Describe the refusal an origin answers with, as its JSON body states it. */
function answered(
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
async function summary(response: Response): Promise<[number, string]> {
    return [response.status, await response.text()];
}

/** Read a header a response must have, failing when it is missing. */
function header(response: Response, name: string): string {
    return present(
        response.headers.get(name),
        `the ${name} header of the ${response.status} answer`,
    );
}

/** Register a browser client from a page's origin. */
function registerClient(
    page: Awaited<ReturnType<typeof openPage>>,
    id: Identifier<"client">,
): Promise<Response> {
    return page.fetch(
        new Request(`${page.origin}${OriginPath.session}`, {
            method: "POST",
            body: JSON.stringify({ id, name: "Firefox", platform: "macOS" }),
        }),
    );
}

/** Read the first cookie a response sets, as a browser sends it back. */
function firstCookie(response: Response): string {
    return nth(header(response, "set-cookie").split(";"), 0);
}

/** List the events of a server-sent event stream by name, skipping its comments. */
function eventsOf(stream: string): string[] {
    return stream
        .split("\n\n")
        .flatMap((frame) => frame.split("\n").filter((line) => line.startsWith("event: ")))
        .map((line) => line.slice("event: ".length));
}

/** Read the context in a view's document, else the body of a response without one. */
async function contextOf(document: Response): Promise<unknown> {
    const text = await document.text();
    const embedded = /id="destack-view">(.*?)<\/script>/u.exec(text);

    return embedded === null ? text : JSON.parse(nth(embedded, 1));
}

/** Read a document's view, or its text when it embeds no view. */
async function viewOf(document: Response): Promise<string> {
    const context = await contextOf(document);

    return typeof context === "string"
        ? context
        : Launched.pick({ view: true }).parse(context).view;
}

/** Write the origin of a space's installation at the scenario's listener. */
async function originOf(served: Served, name: string): Promise<string> {
    const label = InstallationOrigin.format({ ...SpaceAddress.origin(served.address), name });
    const { port } = new URL(await served.computer.device.origin());

    return `http://${label}.space.localhost:${port}`;
}

/** Sign a person in at a space's Home, answering its origin and session cookie. */
async function signInHome(served: Served, person: TestPerson) {
    // load Home's start signed out, then approve at the issuer until Home answers its own page
    const { universe } = served.computer.world;
    const listener = served.computer.computer;
    const origin = await originOf(served, HOME_INSTALLATION);
    let response = await listener.fetch(new Request(`${origin}/`, { headers: DOCUMENT }));
    while (URL.canParse(header(response, "location"))) {
        const approved = await universe.approve(header(response, "location"), person);
        const cookie = firstCookie(response);
        response = await listener.fetch(new Request(approved, { headers: { cookie } }));
    }

    return { origin, cookie: firstCookie(response) };
}

/** Load a view Home launched in a frame, answering its origin, cookie and document. */
async function loadFrame(served: Served, location: string) {
    // exchange the launch at the view's origin on the listener, then load the page it sends to
    const listener = served.computer.computer;
    const launched = new URL(location);
    const [label] = launched.hostname.split(".");
    const { port } = new URL(await served.computer.device.origin());
    const origin = `http://${label}.space.localhost:${port}`;
    const exchanged = await listener.fetch(
        new Request(`${origin}${launched.pathname}${launched.search}`, { headers: FRAME }),
    );
    const cookie = firstCookie(exchanged);
    const loaded = new URL(header(exchanged, "location"), origin);
    const document = await listener.fetch(
        new Request(loaded.href, { headers: { cookie, ...FRAME } }),
    );

    return { origin, cookie, document };
}

/** Write the hostname label of the notes installation of a space. */
function notesLabel(address: SpaceAddress): string {
    return InstallationOrigin.format({ ...SpaceAddress.origin(address), name: "notes" });
}

/** Open the view an address locates as a person from a device. */
async function launch(
    device: Pick<ComputerDevice, "launch" | "locate">,
    session: Session<UserIdentity>,
    address: Address,
    further: readonly PermissionReference[] = [],
): ReturnType<ComputerDevice["launch"]> {
    const location = await session.resolve(address, undefined, (each) => device.locate(each));

    return await device.launch(session, location, further, APPROVING);
}

test("reload pages on a new build", async () => {
    // install notes and load its page as a visitor, from the build it serves
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { world } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const port = new URL(await computer.device.origin()).port;
    const origin = `http://${notesLabel(opened.address)}.space.localhost:${port}`;
    const loaded = ViewContext.parse(
        await contextOf(await listener.fetch(new Request(`${origin}/home`))),
    );

    // follow the page's reload stream while notes moves to its next release, then load the page again
    const reload = `${origin}${OriginPath.reload}?${BUILD_PARAMETER}=${loaded.build}`;
    const reloading = listener.fetch(new Request(reload)).then((response) => response.text());
    const next = await notesBuild(computer.environment.crypto, { ...notes, version: "2026.9.1" });
    await opened.cloud.publish(await world.distribution.image(next, []), world.owner);
    await computer.update(opened.login, spaceId, "notes", next);
    const event = await reloading;
    const reloaded = ViewContext.parse(
        await contextOf(await listener.fetch(new Request(`${origin}/home`))),
    );

    // end the stream with one change event, the page loading the next release's build after it
    expect([eventsOf(event), reloaded.build]).toEqual([
        [RELOAD_EVENT],
        await world.distribution.image(next),
    ]);
});

test("refuse a frame's stale session", async () => {
    // install notes in the owner's home and launch its view onto a session cookie
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device, world } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const page = new URL(header(exchanged, "location"), launched.url).href;
    const navigate = { cookie, ...FRAME };
    const before = await listener.fetch(new Request(page, { headers: navigate }));
    const loaded = ViewContext.parse(await contextOf(before));

    // move notes to its next release, whose package may ask for more, and load the page once it serves it
    const origin = new URL(page).origin;
    const reload = `${origin}${OriginPath.reload}?${BUILD_PARAMETER}=${loaded.build}`;
    const reloading = listener.fetch(new Request(reload)).then((response) => response.text());
    const next = await notesBuild(computer.environment.crypto, { ...notes, version: "2026.9.1" });
    await opened.cloud.publish(await world.distribution.image(next, []), world.owner);
    await computer.update(opened.login, spaceId, "notes", next);
    await reloading;
    const after = await listener.fetch(new Request(page, { headers: navigate }));

    // serve the frame under the launched revision, then refuse it for the next one, which its host launches again
    expect({
        before: before.status,
        after: after.status,
    }).toEqual({
        before: 200,
        after: 401,
    });
});

test("open an address signed in at Home's origin", async () => {
    // resolve Home's start view to its page at Home's origin, signed in from the device's login
    const opened = await openHome();
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const session = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        view: "start",
        path: "/",
    });
    const { url } = await device.url(session, address);

    // visit it without any cookie, then load the page it sends to with the cookie it sets
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const document = await listener.fetch(
        new Request(page.href, { headers: { cookie, ...DOCUMENT } }),
    );

    // expect Home's origin to sign the visit in, drop the token from the address and serve the page
    expect({
        origin: page.origin,
        token: page.searchParams.has(TOKEN_PARAMETER),
        statuses: [exchanged.status, document.status],
    }).toEqual({
        origin: await originOf(opened, HOME_INSTALLATION),
        token: false,
        statuses: [303, 200],
    });
});

test("open Home in a second space at its origin", async () => {
    // resolve Home's start view in a second space, signed in from the device's login
    const opened = await openSecond(await openHome());
    const { device } = opened.computer;
    const listener = opened.computer.computer;
    const session = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: HOME_INSTALLATION,
        view: "start",
        path: "/",
    });
    const { url } = await device.url(session, address);
    const { telemetry } = opened.computer.world.simulation;
    const before = telemetry.logs.length;

    // visit it, then load the page it sends to with the cookie it sets
    const exchanged = await listener.fetch(new Request(url, { headers: DOCUMENT }));
    const cookie = firstCookie(exchanged);
    const page = new URL(header(exchanged, "location"), url);
    const document = await listener.fetch(
        new Request(page.href, { headers: { cookie, ...DOCUMENT } }),
    );
    const body = await document.text();
    const heading = /<h1[^>]*>(.*?)<\/h1>/su.exec(body)?.[1]?.replaceAll(/<!--.*?-->/gu, "");

    // read the view failures the render recorded, each with its reason and message
    const failed = telemetry.logs
        .slice(before)
        .filter((record) => record.eventName === "destack.view.failed")
        .map((record) => [
            record.attributes["destack.failure.reason"],
            record.attributes["destack.failure.message"],
        ]);

    // expect the second space's Home origin to sign the visit in and render the page without failures
    expect({
        origin: page.origin,
        statuses: [exchanged.status, document.status],
        heading,
        failed,
    }).toEqual({
        origin: await originOf(opened, HOME_INSTALLATION),
        statuses: [303, 200],
        heading: "Start: 0",
        failed: [],
    });
});

test("launch a view", async () => {
    // install notes in the owner's home
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device, world } = computer;
    const listener = computer.computer;
    const { owner } = world;
    const build = await notesBuild(computer.environment.crypto);
    const installation = await install(opened, build, "notes");
    const image = await world.distribution.image(build);
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });

    // launch it with the view's grant, then exchange its token
    const launched = await launch(device, login, address);
    const granted = await login.granted(principal.installation.reference(spaceId, installation.id));
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const page = new URL(header(exchanged, "location"), launched.url).href;
    const document = await listener.fetch(new Request(page, { headers: { cookie } }));
    const policy = document.headers.get("permissions-policy");
    const context = await contextOf(document);

    // open the origin's root, which serves the main view
    const port = new URL(await device.origin()).port;
    const root = await listener.fetch(
        new Request(`http://${notesLabel(opened.address)}.space.localhost:${port}/`),
    );
    // write a note from the home view, then open it in the view presenting notes most strongly and in the view asked for
    const writer = await openPage(opened, address);
    const written = Identified.parse(
        await writer
            .connect(spaceId)
            .run(note, "create", { slug: "groceries", title: "Groceries" }),
    );
    const groceries = ObjectReference.parse(note.reference(spaceId, written.id));

    // open the note at a path no view names, which the main view serves
    const unnamed = await listener.fetch(
        new Request(`http://${notesLabel(opened.address)}.space.localhost:${port}/groceries`, {
            headers: { cookie, ...FRAME },
        }),
    );

    const openIn = async (view?: string) => {
        const object = await device.launch(login, {
            object: groceries,
            view: view ?? null,
            path: "/",
            state: {},
        });
        const objectTraded = await listener.fetch(new Request(object.url));
        const objectCookie = nth(header(objectTraded, "set-cookie").split(";"), 0);
        const location = new URL(header(objectTraded, "location"), object.url);
        const objectDocument = await listener.fetch(
            new Request(location.href, { headers: { cookie: objectCookie } }),
        );
        const objectContext = Launched.parse(await contextOf(objectDocument));

        return [location.pathname, objectContext.view, objectContext.objects];
    };
    const strongest = await openIn();
    const asked = await openIn("home");

    // refuse the editor view once drafts serves an editor of notes too
    await install(opened, await draftsBuild(computer.environment.crypto), "drafts");
    const ambiguous = await refusal(
        device.launch(login, { object: groceries, view: "editor", path: "/", state: {} }),
    );

    // refuse a type no view presents
    const unpresented = await refusal(
        device.launch(login, {
            object: { ...groceries, type: "folder" },
            view: null,
            path: "/",
            state: {},
        }),
    );
    const person = principal.user.reference(Scope.universe.id, owner.id);
    const permissions = [
        { permission: note.permission("read"), scope: spaceId },
        { permission: note.permission("manage"), scope: spaceId },
        { permission: setting.permission("read"), scope: owner.id },
        { permission: setting.permission("read"), scope: spaceId },
    ];
    expect({
        granted: { ...granted, id: "grant" },
        url: launched.url.replace(/token=[^&]+/u, "token=…"),
        target: launched.target,
        exchanged: [exchanged.status, header(exchanged, "location"), cookie.split("=")[0]],
        cookie: exchanged.headers.getSetCookie(),
        document: document.status,
        context,
        policy,
        root: [root.status, Launched.pick({ view: true }).parse(await contextOf(root)).view],
        unnamed: [
            unnamed.status,
            Launched.pick({ view: true }).parse(await contextOf(unnamed)).view,
        ],
        strongest,
        asked,
        ambiguous,
        unpresented,
    }).toEqual({
        granted: { id: "grant", scope: owner.id, permissions },
        url: `http://${notesLabel(opened.address)}.space.localhost:${port}/home?token=…`,
        target: installation.id,
        exchanged: [303, "/home", SESSION_COOKIE],
        cookie: [
            expect.stringMatching(
                /^destack-session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600$/u,
            ),
            "destack-session.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        ],
        document: 200,
        context: {
            installation: installation.id,
            space: spaceId,
            account: owner.account,
            address: `@${owner.handle}`,
            home: owner.home,
            view: "home",
            objects: {},
            build: image,
            base: "",
            universe: computer.world.universe.origin,
            catalogs: [],
            user: person,
        },
        // let the page use the camera its capability declares
        policy: Sandbox.policy({ "clipboard-write": {}, camera: {} }),
        root: [200, "home"],
        unnamed: [200, "home"],
        strongest: ["/editor/groceries", "editor", { note: groceries }],
        asked: ["/home/groceries", "home", { note: groceries }],
        ambiguous: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'editor' is invalid: served by installations 'drafts', 'notes'",
        ],
        unpresented: [
            "NOT_FOUND",
            "SCREEN_NOT_FOUND",
            `screen of folder objects of '${spaceId}' not found`,
        ],
    });
});

test("serve notes' origin by session", async () => {
    // install notes in the owner's home
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const listener = computer.computer;
    const build = await notesBuild(computer.environment.crypto);
    const installation = await install(opened, build, "notes");
    const image = await computer.world.distribution.image(build);
    const port = new URL(await computer.device.origin()).port;
    const origin = `http://${notesLabel(opened.address)}.space.localhost:${port}`;
    const navigate = DOCUMENT;

    // serve the page without a cookie to an anonymous visitor, and take their telemetry
    const unopened = await listener.fetch(new Request(`${origin}/home`));
    const telemetry = await listener.fetch(
        new Request(`${origin}${OriginPath.telemetry}/v1/traces`, {
            method: "POST",
            headers: { origin, "content-type": "application/json" },
            body: "{}",
        }),
    );

    // refuse a launch with a forged token and a fetch with a session cookie the space did not sign
    const forgedToken = await listener.fetch(new Request(`${origin}/home?token=forged`));
    const forgedSession = await listener.fetch(
        new Request(`${origin}/home`, { headers: { cookie: `${SESSION_COOKIE}=forged` } }),
    );

    // send a page load with that cookie, as an earlier universe's, to the app's address in Home
    const foreign = await listener.fetch(
        new Request(`${origin}/`, {
            headers: { cookie: `${SESSION_COOKIE}=forged`, ...navigate },
        }),
    );

    // refuse a frame with that cookie
    const framed = await listener.fetch(
        new Request(`${origin}/home`, {
            headers: {
                cookie: `${SESSION_COOKIE}=forged`,
                "sec-fetch-mode": "navigate",
                "sec-fetch-dest": "iframe",
            },
        }),
    );

    // serve the page that closes a request's window, allowing its one script
    const close = await listener.fetch(new Request(`${origin}${OriginPath.close}`));
    const nonce = /nonce="([^"]+)"/u.exec(await close.clone().text())?.[1] ?? "";

    // send a page load of a view and its path with no session there too, without the launch's host
    const loaded = await listener.fetch(
        new Request(`${origin}/editor/groceries?host=x&tab=2`, { headers: navigate }),
    );

    // load Home's start with no session, and sign the owner in at the issuer
    const start = await originOf(opened, HOME_INSTALLATION);
    const signedOut = await listener.fetch(new Request(`${start}/`, { headers: navigate }));
    const authorize = new URL(header(signedOut, "location"));
    const attempt = firstCookie(signedOut);
    const back = new URL(
        await computer.world.universe.approve(authorize.href, computer.world.owner),
    );
    const asking = await listener.fetch(new Request(back.href, { headers: { cookie: attempt } }));

    // approve Home's own grant at the issuer without a consent page, as the platform's client
    const granting = new URL(
        await computer.world.universe.approve(header(asking, "location"), computer.world.owner),
    );
    const completed = await listener.fetch(
        new Request(granting.href, { headers: { cookie: firstCookie(asking) } }),
    );

    // load Home's page as the owner
    const cookie = firstCookie(completed);
    const page = await listener.fetch(
        new Request(new URL(header(completed, "location"), start).href, {
            headers: { cookie, ...navigate },
        }),
    );

    // open notes' view through the open path of an installation's origin, at its own origin
    const path = OpenPath.of(
        ViewAddress.of({ space: opened.address, installation: "notes", view: "home", path: "/" }),
    );
    const redirected = await listener.fetch(new Request(`${origin}${path}`));

    // open the space's front, and refuse an object's address, which only a person's resolver resolves
    const front = await listener.fetch(
        new Request(`${origin}${OpenPath.of(Address.parse(opened.address))}`),
    );
    const invalid = await listener.fetch(
        new Request(`${origin}${OpenPath.of(Address.parse("TRK-214"))}`),
    );
    const home = InstallationOrigin.format({
        ...SpaceAddress.origin(opened.address),
        name: HOME_INSTALLATION,
    });

    expect({
        unopened: [unopened.status, await contextOf(unopened)],
        telemetry: await summary(telemetry),
        forgedToken: forgedToken.status,
        forgedSession: [...(await summary(forgedSession)), ...forgedSession.headers.getSetCookie()],
        foreign: [foreign.status, header(foreign, "location")],
        framed: framed.status,
        close: [
            close.status,
            (await close.text()).replaceAll(nonce, "nonce"),
            close.headers.get("content-security-policy")?.replaceAll(nonce, "nonce"),
        ],
        loaded: [loaded.status, header(loaded, "location")],
        signedOut: signedOut.status,
        client: [
            authorize.origin + authorize.pathname,
            [...authorize.searchParams.keys()],
            authorize.searchParams.get("client_id"),
        ],
        back: back.origin + back.pathname,
        asking: [asking.status, new URL(header(asking, "location")).pathname],
        completed: [
            completed.status,
            header(completed, "location"),
            completed.headers.getSetCookie().slice(-2),
        ],
        page: [page.status, await viewOf(page)],
        redirected: [redirected.status, header(redirected, "location")],
        front: [front.status, header(front, "location")],
        invalid: invalid.status,
    }).toEqual({
        unopened: [
            200,
            {
                installation: installation.id,
                space: spaceId,
                account: computer.world.owner.account,
                address: `@${computer.world.owner.handle}`,
                view: "home",
                build: image,
                base: "",
                universe: computer.world.universe.origin,
                catalogs: [],
                objects: {},
                user: ANONYMOUS,
            },
        ],
        telemetry: [200, "{}"],
        forgedToken: 401,
        forgedSession: [
            ...answered(
                "UNAUTHORIZED",
                "SESSION_UNAUTHENTICATED",
                401,
                "authentication required: the origin's session is invalid or expired",
            ),
            `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            `${SESSION_COOKIE}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
        ],
        foreign: [303, `https://${home}.destack.space/notes`],
        framed: 401,
        close: [
            200,
            `<!doctype html><title>Destack</title><script nonce="nonce">opener?.postMessage({"destack":"destack-authorize"}, location.origin); close();</script>`,
            "default-src 'none'; script-src 'nonce-nonce'",
        ],
        loaded: [303, `https://${home}.destack.space/notes/editor/groceries?tab=2`],
        signedOut: 302,
        client: [
            `${computer.world.universe.origin}/oauth/oauth2/authorize`,
            ["client_id", "request_uri"],
            start,
        ],
        back: `${start}/.destack/open`,
        asking: [302, "/oauth/oauth2/authorize"],
        completed: [
            303,
            "/",
            [
                "destack-sign-in=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
                "destack-sign-in.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
            ],
        ],
        page: [200, "start"],
        // at the space's origin, with the asking origin as host
        redirected: [
            303,
            `https://${notesLabel(opened.address)}.destack.space/home?host=${encodeURIComponent(origin)}`,
        ],
        // at the root of the space's main installation, which serves its main view
        front: [303, `https://${home}.destack.space/?host=${encodeURIComponent(origin)}`],
        invalid: 400,
    });
});

test("launch a view of the page's space for its person", async () => {
    // install notes and the tasks board
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const listener = computer.computer;
    const { crypto } = computer.environment;
    await install(opened, await notesBuild(crypto, notes, openingNotesPackage), "notes");
    const board = await installTasks(opened);
    const page = await openPage(
        opened,
        ViewAddress.of({ space: opened.address, installation: "notes", view: "home", path: "/" }),
    );

    // open the board in a frame through notes, refused until its person consents to the board
    const framed = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
    const address = ViewAddress.of({
        space: opened.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const refused = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, {
            headers: { accept: "application/json" },
        }),
    );
    await launch(computer.device, page.session, address);
    const launched = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, { headers: framed }),
    );
    const location = new URL(header(launched, "location"));

    // open it through a call, as the page's frame does
    const called = await page.fetch(
        new Request(`${page.origin}${OpenPath.of(address)}`, {
            headers: { accept: "application/json" },
        }),
    );
    const located = new URL(
        schema.object({ location: schema.url() }).parse(await called.json()).location,
    );

    // exchange the launch for a cookie, then load the board
    const [label] = location.hostname.split(".");
    const local = `http://${label}.space.localhost:${new URL(page.origin).port}`;
    const exchanged = await listener.fetch(
        new Request(`${local}${location.pathname}${location.search}`, { headers: framed }),
    );
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const loaded = new URL(header(exchanged, "location"), local);
    const document = await listener.fetch(
        new Request(loaded.href, { headers: { cookie, ...framed } }),
    );
    const granted = await page.session.granted(principal.installation.reference(spaceId, board.id));

    expect({
        refused: [refused.status, (await Failure.read(refused)).reason],
        launched: [
            launched.status,
            location.pathname,
            [...location.searchParams.keys()],
            location.searchParams.get("host"),
        ],
        called: [called.status, located.origin, located.pathname, [...located.searchParams.keys()]],
        exchanged: [exchanged.status, loaded.pathname, [...loaded.searchParams.keys()]],
        document: [document.status, document.headers.get("content-security-policy")],
        granted: granted?.permissions,
    }).toEqual({
        // refuse the board before its person consents, then launch it for them
        refused: [403, "VIEW_GRANT_DENIED"],
        launched: [303, "/board", ["host", "token"], page.origin],
        called: [200, location.origin, "/board", ["host", "token"]],
        exchanged: [303, "/board", ["host"]],
        // framed by notes as host
        document: [200, `frame-ancestors 'self' ${page.origin}`],
        // grant the board's space reach
        granted: [
            { permission: { packageId: tasks.id, type: "task", name: "read" }, scope: spaceId },
            { permission: { packageId: tasks.id, type: "task", name: "manage" }, scope: spaceId },
        ],
    });
});

test("serve another origin by bearer", async () => {
    // launch notes for another origin, which asks for the session as JSON
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const origin = new URL(launched.url).origin;
    const host = "https://home.example";
    const exchanged = await listener.fetch(
        new Request(launched.url, { headers: { origin: host, accept: "application/json" } }),
    );
    const { session } = schema.object({ session: schema.string() }).parse(await exchanged.json());

    // ask whether it may call with the bearer
    const preflight = await listener.fetch(
        new Request(`${origin}${ScopePath.of(spaceId)}`, {
            method: "OPTIONS",
            headers: {
                origin: host,
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization, content-type",
            },
        }),
    );

    // write and list notes over a socket from the other origin, under the bearer
    const sockets = present(computer.computer.machine.hibernation, "the computer's sockets");
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("origin", host);

        return listener.fetch(new Request(request, { headers }));
    };
    const mounted = ObjectConnection.open({
        scope: spaceId,
        url: ObjectConnection.url(`${origin}${ScopePath.of(spaceId)}`),
        websocket: (url, protocols) => sockets.open(send, WebSocketUpgrade.to(url, protocols)),
        authorize: async (request) => {
            const headers = new Headers(request.headers);
            headers.set("authorization", `Bearer ${session}`);

            return new Request(request, { headers });
        },
        environment: device.environment,
    });
    await mounted.run(note, "create", { slug: "groceries", title: "Groceries" });
    const listed = (await mounted.list(note)).map((row) => row["title"]);

    expect({
        exchanged: [exchanged.status, exchanged.headers.get("access-control-allow-origin")],
        preflight: [
            preflight.status,
            preflight.headers.get("access-control-allow-origin"),
            preflight.headers.get("access-control-allow-methods"),
            preflight.headers.get("access-control-allow-headers"),
            preflight.headers.get("access-control-max-age"),
        ],
        listed,
    }).toEqual({
        exchanged: [200, "*"],
        preflight: [204, "*", "POST", "authorization, content-type", "7200"],
        listed: ["Groceries"],
    });
});

test("serve a mounting page the view's context and module", async () => {
    // launch notes for Home, which asks for the session as JSON
    const opened = await openHome();
    const { computer } = opened;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await computer.device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const launched = await launch(computer.device, login, address);
    const { origin } = new URL(launched.url);
    const host = "https://home.example";
    const json = { origin: host, accept: "application/json" };
    const exchanged = await listener.fetch(new Request(launched.url, { headers: json }));
    const { session } = schema.object({ session: schema.string() }).parse(await exchanged.json());

    // read the view's entry from its document under the bearer, then ask the document as JSON
    const bearer = { origin: host, authorization: `Bearer ${session}` };
    const document = await (
        await listener.fetch(new Request(`${origin}/`, { headers: bearer }))
    ).text();
    const entry = nth(
        present(/<script type="module" src="([^"]+)"/u.exec(document), "the entry"),
        1,
    );
    const authorized = { ...json, authorization: `Bearer ${session}` };
    const described = await listener.fetch(new Request(`${origin}/`, { headers: authorized }));
    const { context, module, stylesheets } = schema
        .object({
            context: ViewContext,
            module: schema.string(),
            stylesheets: schema.array(schema.string()),
        })
        .parse(await described.json());
    const loaded = await listener.fetch(new Request(`${origin}${module}`, { headers: authorized }));

    // expect the home view from chunks
    expect({
        described: described.status,
        view: context.view,
        user: context.user.id,
        chunks: [entry, module].map((path) => CHUNK_PATH.test(path)),
        loaded: [loaded.status, await loaded.text()],
        stylesheets,
    }).toEqual({
        described: 200,
        view: "home",
        user: computer.world.owner.id,
        chunks: [true, true],
        loaded: [200, ""],
        stylesheets: [],
    });
});

test("read another installation's objects with every permission", async () => {
    // connect to a home through its tasks installation, built from a package
    const connectTasks = async (described: typeof tasksPackage) => {
        // install notes and tasks
        const opened = await openHome();
        const { crypto } = opened.computer.environment;
        await install(opened, await notesBuild(crypto), "notes");
        await install(opened, await tasksBuild(crypto, described), "tasks");
        const connect = async (installation: string, view: string) => {
            const address = ViewAddress.of({
                space: opened.address,
                installation,
                view,
                path: "/",
            });
            const page = await openPage(opened, address);

            return { page, store: page.connect(opened.spaceId) };
        };

        // write a note as the owner through notes
        const written = await connect("notes", "home");
        await written.store.run(note, "create", { slug: "groceries", title: "Groceries" });

        return { opened, tasks: await connect("tasks", "board") };
    };
    const own = await connectTasks(tasksPackage);
    const every = await connectTasks(delegatedTasksPackage);

    // refuse notes outside the tasks grant, and list them under a full grant
    expect({
        own: await refusal(own.tasks.store.list(note)),
        every: (await every.tasks.store.list(note)).map((row) => row["title"]),
    }).toEqual({
        own: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'list' on note in '${own.opened.spaceId}' is forbidden: outside grant '${own.tasks.page.grant.id}'`,
        ],
        every: ["Groceries"],
    });
});

test("ask for consent at Home", async () => {
    // install notes in the owner's work space, and sign the person they shared it with in at its Home
    const opened = await openShared(await openHome());
    const { computer, spaceId } = opened;
    const { universe } = computer.world;
    const listener = computer.computer;
    const launched = await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const member = await universe.signIn(MEMBER_EMAIL);
    const home = await signInHome(opened, member);

    // open notes through Home's page, as its frame does, before the member allowed notes anything
    const notesHome = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        view: "home",
        path: "/",
    });
    const open = () =>
        listener.fetch(
            new Request(`${home.origin}${OpenPath.of(notesHome)}`, {
                headers: { accept: "application/json", cookie: home.cookie },
            }),
        );
    const opening = await open();
    const refused = await Failure.read(opening);

    // request what lifts the refusal at Home, which sends the member to the issuer signed as notes
    const lift = ViewState.request(refused);
    const query = new URLSearchParams({ return: "/notes", ...lift });
    const follow = async (from: Response, cookie: string) => {
        const approved = await universe.approve(header(from, "location"), member);

        return listener.fetch(new Request(approved, { headers: { cookie } }));
    };
    const requested = await listener.fetch(
        new Request(`${home.origin}${OriginPath.request}?${query.toString()}`, {
            headers: { cookie: home.cookie },
        }),
    );
    const location = new URL(header(requested, "location"));
    const detail = await pushedGrant(universe.storage.database, location);

    // consent at the issuer, which returns to Home, then open notes again and load it in its frame
    const consented = await follow(requested, firstCookie(requested));
    const reopened = await open();
    const reopening = schema.object({ location: schema.string() }).parse(await reopened.json());
    const frame = await loadFrame(opened, reopening.location);

    // ask for writing the member's settings, which the package declares optional, returning to the editor
    const optional = new URLSearchParams({
        package: setting.package.id,
        type: setting.name,
        name: "write",
        return: "/editor",
    });
    const asked = await listener.fetch(
        new Request(`${frame.origin}${OriginPath.request}?${optional.toString()}`, {
            headers: { cookie: frame.cookie },
        }),
    );
    const merging = await follow(asked, firstCookie(asked));

    // read the request's grant before the issuer spends it: writing alone
    const merged = await pushedGrant(
        universe.storage.database,
        new URL(header(merging, "location")),
    );
    const returned = await follow(merging, firstCookie(merging));

    // refuse, request, consent, then merge into the grant
    expect({
        refused: [opening.status, refused.reason, ViewState.of(refused), lift],
        requested: [requested.status, location.pathname],
        signed: [detail.installation, detail.title?.source, detail.delegate],
        consented: [consented.status, header(consented, "location")],
        reopened: reopened.status,
        frame: [frame.document.status, await viewOf(frame.document)],
        asked: [asked.status, new URL(header(asked, "location")).pathname],
        permissions: merged.permissions.map(({ entry }) =>
            entry.permission === "*" ? "*" : entry.permission.name,
        ),
        returned: new URL(header(returned, "location"), frame.origin).pathname,
    }).toEqual({
        refused: [403, "VIEW_GRANT_DENIED", "ungranted", { installation: "notes" }],
        requested: [302, "/oauth/oauth2/authorize"],
        signed: ["notes", "Test", principal.installation.reference(spaceId, launched.id)],
        consented: [303, "/notes"],
        reopened: 200,
        frame: [200, "home"],
        asked: [302, "/oauth/oauth2/authorize"],
        permissions: ["write", "write"],
        returned: "/editor",
    });
});

test("comment on an article under the articles grant", async () => {
    // create an article as the owner
    const home = await openHome();
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        view: "reader",
        path: "/",
    });
    const page = await openPage(home, address);
    const owner = page.connect(home.spaceId);
    const created = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));

    // list and create its comments
    const parent = { packageId: articles.id, type: article.name, id: created.id };
    const before = await refusal(owner.list(comment));
    const commented = await refusal(
        owner.run(comment, "create", { parent, body: [{ text: "Ship it" }] }),
    );

    expect({ before, commented }).toEqual({ before: "done", commented: "done" });
});

test("share articles by link and with anyone", async () => {
    // open the articles reader as the owner and create a article
    const home = await openHome();
    const { environment } = home.computer.device;
    await install(home, await articlesBuild(home.computer.environment.crypto), "articles");
    const address = ViewAddress.of({
        space: home.address,
        installation: "articles",
        view: "reader",
        path: "/",
    });
    const page = await openPage(home, address);
    const client = (send: (request: Request) => Promise<Response>) =>
        page.connect(home.spaceId, { send, bookmark: new Bookmark() });
    const owner = client(page.fetch);
    const created = Identified.parse(await owner.run(article, "create", { title: "Roadmap" }));

    // publish it to anyone holding a link's secret
    const { secret, digest } = await LinkSecret.create(environment);
    const granted = schema.looseObject({ id: schema.string() }).parse(
        await owner.run(article, "grant", {
            id: created.id,
            relation: "viewer",
            subject: anyone.reference("*", "*"),
            linkSecret: digest,
        }),
    );

    // open the reader by the link as an anonymous visitor, keeping its cookie
    const listener = home.computer.computer;
    const linked = await listener.fetch(new Request(`${page.origin}/reader?link=${secret}`));
    const cookie = nth(header(linked, "set-cookie").split(";"), 0);
    const visit = (cookies: string | undefined) =>
        client(async (request) => {
            const headers = new Headers(request.headers);
            headers.set("sec-fetch-site", "same-origin");
            if (cookies !== undefined) {
                headers.set("cookie", cookies);
            }

            return listener.fetch(new Request(request, { headers }));
        });
    const read = (visitor: ReturnType<typeof visit>) =>
        refusal(visitor.run(article, "get", { id: created.id }));
    const withLink = Titled.parse(
        await visit(cookie).run(article, "get", { id: created.id }),
    ).title;
    const without = await read(visit(undefined));

    // open the reader by a malformed secret, and by a path a browser reads as another host
    const malformed = await listener.fetch(new Request(`${page.origin}/reader?link=forged`));
    const outside = await listener.fetch(
        new Request(`${page.origin}//evil.example/reader?link=${secret}`),
    );

    // revoke the link, then read by it again
    await owner.run(article, "revoke", { id: created.id, relationshipId: granted.id });
    const revoked = await read(visit(cookie));
    // create a second article and let anyone edit it
    const draft = Identified.parse(await owner.run(article, "create", { title: "Draft" }));
    await owner.run(article, "grant", {
        id: draft.id,
        relation: "editor",
        subject: anyone.reference("*", "*"),
    });

    // edit it as two anonymous visitors, each from the address its first proxy wrote
    const editor = (from: string) =>
        client(async (request) => {
            const headers = new Headers(request.headers);
            headers.set("sec-fetch-site", "same-origin");
            headers.set("forwarded", `for=${from}`);

            return listener.fetch(new Request(request, { headers }));
        });
    const edit = (from: string, title: string) =>
        refusal(editor(from).run(article, "update", { id: draft.id, title }));
    const first = await edit("192.0.2.1", "Plan");
    const again = await edit("192.0.2.1", "Plans");
    const other = await edit("192.0.2.2", "Plans");

    expect({
        linked: [linked.status, header(linked, "location"), linked.headers.getSetCookie()],
        outside: header(outside, "location"),
        malformed: await summary(malformed),
        withLink,
        without,
        revoked,
        first,
        again,
        other,
    }).toEqual({
        linked: [
            303,
            "/reader",
            [
                `${LINK_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Lax`,
                `${LINK_COOKIE}.1=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            ],
        ],
        outside: "/evil.example/reader",
        malformed: answered(
            "FORBIDDEN",
            "LINK_SECRET_DENIED",
            403,
            "link secret is forbidden: does not match",
            "@destack/access",
        ),
        withLink: "Roadmap",
        without: ["NOT_FOUND", "NOT_FOUND", `article '${created.id}' not found`],
        revoked: ["NOT_FOUND", "NOT_FOUND", `article '${created.id}' not found`],
        // let each visitor edit once an hour, the second visitor apart from the first
        first: "done",
        again: [
            "TOO_MANY_REQUESTS",
            "RATE_EXHAUSTED",
            "'article.update' exceeds its limit of 1 calls per 3600000 ms",
        ],
        other: "done",
    });
});

test("refuse unread permissions", async () => {
    // install tasks asking to read tasks in the account
    const home = await openHome();
    const build = await tasksBuild(home.computer.environment.crypto, misplacedTasksPackage);
    await install(home, build, "tasks");

    // launch its board as the owner
    const { device } = home.computer;
    const session = await device.session(home.login);
    const address = ViewAddress.of({
        space: home.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });

    // refuse the launch, naming the permission and its placement
    expect(await refusal(launch(device, session, address))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "permission 'task.read' is invalid: its type is never read through its placement 'account'",
    ]);
});

test("serve the tasks board's calls", async () => {
    // open the tasks board in the owner's home
    const home = await openHome();
    const { owner } = home.computer.world;
    const { environment } = home.computer;
    const listener = home.computer.computer;
    const installation = await installTasks(home);
    const address = ViewAddress.of({
        space: home.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const page = await openPage(home, address);

    // create a task, complete it and list it through the page's own package
    const remote = page.connect(home.spaceId);
    const created = Identified.parse(await remote.run(task, "create", { title: "Water" }));
    await remote.run(task, "complete", { id: created.id });
    const listed = await remote.list(task);

    // read the installation through the space's stack, which the grant does not give
    const outside = await page.fetch(
        new Request(
            `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installationPackage.id)}/installations/${installation.id}?scope=${home.spaceId}`,
            { headers: { [VERSION_HEADER]: installationPackage.version, [EDITION_HEADER]: "1" } },
        ),
    );

    // refuse a call from another site, and show an anonymous visitor without the page's cookie no tasks
    const foreignCall = await listener.fetch(
        new Request(
            `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installation.packageId)}/tasks`,
            { headers: { cookie: page.cookie, origin: "https://foreign.test" } },
        ),
    );
    const visitor = page.connect(home.spaceId, {
        send: (request) => {
            const headers = new Headers(request.headers);
            headers.set("origin", page.origin);

            return listener.fetch(new Request(request, { headers }));
        },
    });
    const unshared = (await visitor.list(task)).map((row) => row["title"]);

    // send two parts of a photo from the page, and create a task with it
    const mounted = `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installation.packageId)}`;
    const files = new ObjectFileClient({
        url: mounted,
        fetch: page.fetch,
        environment,
    });
    const bytes = new Uint8Array(PART_BYTES + 1000).map((_, place) => place % 251);
    const photo = await files.upload(new Blob([bytes]), { name: "tram.jpg", type: "image/jpeg" })
        .done;
    const ride = Identified.parse(await remote.run(task, "create", { title: "Ride", photo }));

    // show a range across its parts as an image of the page does, and refuse another site
    const reference = task.reference(home.spaceId, ride.id);
    const photoAddress = ObjectFile.address(mounted, reference, "photo");
    const range = { range: `bytes=${PART_BYTES - 4}-${PART_BYTES + 3}` };
    const shown = await page.fetch(new Request(photoAddress, { headers: range }));
    const foreignFile = await listener.fetch(
        new Request(photoAddress, {
            headers: { cookie: page.cookie, "sec-fetch-site": "cross-site" },
        }),
    );
    const isSame =
        (await Digest.of(await files.open(reference, "photo"), environment.crypto)) ===
        (await Digest.of(bytes, environment.crypto));

    // revoke the grant, then refuse the page's next token once its current one lapses
    const bookmark = new Bookmark();
    const list = (opened: typeof page) =>
        refusal(opened.connect(home.spaceId, { bookmark }).list(task));
    const before = await list(page);
    const accounts = page.session.client(accountPackage);
    const objects = ObjectCollection.http(
        objectPackage,
        { ...page.session.endpoint(PackageId.parse(objectPackage.id)), bookmark },
        home.computer.device.environment,
    );
    await objects.grant.revoke({
        scope: owner.id,
        id: page.grant.id,
    });
    await home.computer.world.simulation.wait(
        environment.clock.sleep(TOKEN_LIFETIME_MILLISECONDS + 1),
    );
    const revoked = await list(page);

    // grant it again, then revoke the launching client
    const regranted = await openPage(home, address);
    await accounts.client.revoke({
        scope: owner.id,
        id: present(regranted.signedIn.row.client.id, "the login's client"),
    });
    const signedOut = await list(regranted);

    const originDenied = answered(
        "FORBIDDEN",
        "ORIGIN_DENIED",
        403,
        "page origin is forbidden: can only be called from the page itself",
    );
    expect({
        listed: listed.map((row) => [row["title"], row["status"]]),
        outside: [outside.status, await outside.json()],
        foreignCall: await summary(foreignCall),
        unshared,
        photo: [photo.parts.length, photo.size],
        isSame,
        shown: [shown.status, shown.headers.get("content-range"), await shown.bytes()],
        foreignFile: await summary(foreignFile),
        before,
        revoked,
        signedOut,
    }).toEqual({
        listed: [["Water", "done"]],
        outside: [
            403,
            {
                defined: true,
                code: "FORBIDDEN",
                status: 403,
                reason: "GRANT_DENIED",
                domain: "@destack/object",
                message: `'read' on installation '${installation.id}' is forbidden: outside grant '${page.grant.id}'`,
                data: {
                    permission: stackObject.installation.permission("read"),
                    scope: home.spaceId,
                    objectId: installation.id,
                    grant: page.grant.id,
                },
            },
        ],
        foreignCall: originDenied,
        unshared: [],
        photo: [2, bytes.byteLength],
        isSame: true,
        shown: [
            206,
            `bytes ${PART_BYTES - 4}-${PART_BYTES + 3}/${bytes.byteLength}`,
            bytes.slice(PART_BYTES - 4, PART_BYTES + 4),
        ],
        foreignFile: originDenied,
        before: "done",
        revoked: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            `the token endpoint refused the request: invalid_grant: authentication required: grant '${page.grant.id}' is revoked`,
        ],
        signedOut: [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: cannot use client: revoked",
        ],
    });
});

test("retain sessions across restarts", async () => {
    // open the start page, then restart the computer serving the home
    const home = await openHome();
    const page = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            view: "start",
            path: "/",
        }),
    );
    const restarted = await home.computer.restart();
    await restarted.ready(home.spaceId);

    // request the document and list the space's installations with the cookie from before the restart
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("cookie", page.cookie);
        headers.set("sec-fetch-site", "same-origin");
        headers.set("host", new URL(page.origin).host);

        return restarted.computer.fetch(new Request(request, { headers }));
    };
    const location = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const document = await send(new Request(location));
    await document.body?.cancel();
    const objects = ObjectCollection.http(
        installationPackage,
        {
            url: `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(installationPackage.id)}`,
            fetch: send,
        },
        restarted.environment,
    );
    const installations = await objects.installation.findMany({ scope: home.spaceId });

    // launch the start page afresh after the restart from the browser keeping its cookie, as a window the desktop restores does
    const login = await restarted.device.session(home.login);
    const launched = await launch(
        restarted.device,
        login,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            view: "start",
            path: "/",
        }),
    );
    const exchanged = await restarted.computer.fetch(
        new Request(launched.url, { headers: { cookie: page.cookie } }),
    );
    await exchanged.body?.cancel();

    expect({
        exchanged: exchanged.status,
        document: document.status,
        installations: installations.map((row) => row.name).toSorted(),
    }).toEqual({
        exchanged: 303,
        document: 200,
        installations: SPACE_INSTALLATIONS,
    });
});

test("scope the start page and bind clients", async () => {
    // open the start page, whose grant lists the space's installations and gives the owner's settings
    const home = await openHome();
    const { owner } = home.computer.world;
    const page = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "home",
            view: "start",
            path: "/",
        }),
    );
    const below = (packageId: PackageId) => ({
        url: `${page.origin}${ScopePath.of(home.spaceId)}${PackageMount.path(packageId)}`,
        fetch: (request: Request) => {
            // send the page's own host, as a browser does
            const headers = new Headers(request.headers);
            headers.set("host", new URL(page.origin).host);

            return page.fetch(new Request(request, { headers }));
        },
    });
    const stack = ObjectCollection.http(
        installationPackage,
        below(installationPackage.id),
        home.computer.environment,
    );

    // list the applied and the enabled installations
    const listed = await stack.installation.findMany({ scope: home.spaceId });
    const applied = listed.filter((row) => stackObject.Installation.isApplied(row));
    const installations = await stack.installation.findMany({
        scope: home.spaceId,
        where: { status: "enabled" },
    });

    // push revoking the owner's client over the page's connection to the universe, which the start page's grant does not allow
    const launching = schema.identifier("client").parse(page.signedIn.row.client.id);
    const call = accountObject.client.call("revoke", {
        ...accountObject.client.target({ scope: user.identifier(owner.id), id: launching }),
    });
    const universe = page.connect(owner.id, { mount: ScopePath.of(owner.id) });
    const pushed = await universe.store
        .push({
            scope: owner.id,
            mutations: [{ id: RequestId.create(home.computer.environment), calls: [call] }],
        })
        .then(
            () => undefined,
            (error: unknown) => CallError.of(error)?.toJSON(),
        );

    // send a part of a file to the universe, whose write would decide where it may go
    const bytes = new Uint8Array(PART_BYTES).fill(7);
    const files = `${ScopePath.of(owner.id)}${PackageMount.path(accountPackage.id)}/store/file`;
    const digest = await Digest.of(bytes, home.computer.environment.crypto);
    const sent = await page.fetch(
        new Request(`${page.origin}${files}/${digest}`, { method: "PUT", body: bytes }),
    );
    const part = ObjectFilePart.parse(await sent.json());

    // install the tasks and open their board beside the start page
    await installTasks(home);
    const board = await openPage(
        home,
        ViewAddress.of({
            space: home.address,
            installation: "tasks",
            view: "board",
            path: "/",
        }),
    );

    // register a browser client from the start page, granted it, then from the board, granted none
    const { environment } = home.computer.device;
    const person = (await home.computer.device.session(home.login)).credential.subject.id;
    const client = Identifier.create("client", environment);
    const registered = await registerClient(page, client);
    const refused = await registerClient(board, Identifier.create("client", environment));

    // register the client's key from the start page
    const { pair } = await KeyPair.generate(environment.crypto);
    const now = () => environment.clock.now();
    const keyed = await page.fetch(
        new Request(`${page.origin}${OriginPath.session}/key`, {
            method: "POST",
            body: JSON.stringify({
                client,
                publicKey: pair.publicKey,
                proof: await Proof.sign(
                    pair.privateKey,
                    pair.publicKey,
                    client,
                    now(),
                    environment,
                ),
            }),
        }),
    );

    // bind with a proof of the bind request, and with one of another request
    const url = `${page.origin}${OriginPath.session}/bind`;
    const bind = async (target: string) =>
        page.fetch(
            new Request(url, {
                method: "POST",
                headers: {
                    [PROOF_HEADER]: await Proof.sign(
                        pair.privateKey,
                        pair.publicKey,
                        client,
                        now(),
                        environment,
                        { method: "POST", url: target },
                    ),
                },
            }),
        );
    const bound = await bind(url);
    const cookie = nth(header(bound, "set-cookie").split(";"), 0);
    const location = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const document = await home.computer.computer.fetch(
        new Request(location, { headers: { cookie } }),
    );
    await document.body?.cancel();
    const elsewhere = await bind(`${page.origin}${OriginPath.session}/elsewhere`);

    // remove the client as the person, and bind again
    await page.session.client(accountPackage).client.revoke({
        scope: home.computer.world.owner.id,
        id: client,
    });
    const removed = await bind(url);

    // list each applied and each enabled installation, refuse the push at the universe as outside the grant, and bind the client
    expect({
        sent: [part.digest === digest, part.size],
        installations: installations.map((row) => row.name).toSorted(),
        applied: applied.map((row) => row.id).toSorted(),
        pushed,
        registered: [registered.status, await registered.json()],
        refused: await summary(refused),
        keyed: keyed.status,
        bound: [bound.status, await bound.json()],
        document: document.status,
        elsewhere: await summary(elsewhere),
        removed: await summary(removed),
    }).toEqual({
        sent: [true, PART_BYTES],
        installations: SPACE_INSTALLATIONS,
        applied: installations.map((row) => row.id).toSorted(),
        pushed: {
            defined: true,
            code: "FORBIDDEN",
            status: 403,
            reason: "GRANT_DENIED",
            domain: "@destack/object",
            message: `'revoke' on client '${launching}' is forbidden: outside grant '${page.grant.id}'`,
            data: {
                permission: accountObject.client.permission("revoke"),
                scope: owner.id,
                objectId: launching,
                grant: page.grant.id,
            },
        },
        registered: [201, { client }],
        refused: answered(
            "NOT_FOUND",
            "SCOPE_NOT_FOUND",
            404,
            `scope '${person}' not found`,
            "@destack/object",
        ),
        keyed: 200,
        bound: [200, { client }],
        document: 200,
        elsewhere: [
            400,
            JSON.stringify({
                defined: false,
                code: "BAD_REQUEST",
                status: 400,
                message: "key proof is for another request",
                reason: "PROOF_INVALID",
                domain: "@destack/identity",
            }),
        ],
        removed: [410, ""],
    });
});

test("call a space on another machine", async () => {
    // serve the owner's home here and a work space they joined on another machine
    const home = await openHome();
    const work = await openWork(home);
    await installTasks(work);

    // launch the work space's board from this computer and open it at the work machine
    const { device } = home.computer;
    const login = await device.session(home.login);
    const address = ViewAddress.of({
        space: work.address,
        installation: "tasks",
        view: "board",
        path: "/",
    });
    const launched = await launch(device, login, address);
    const exchanged = await home.computer.browse(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const document = await home.computer.browse(
        new Request(new URL(header(exchanged, "location"), launched.url).href, {
            headers: { cookie },
        }),
    );
    await Promise.all([exchanged.body?.cancel(), document.body?.cancel()]);

    // create and list tasks in the work space through the route the CLI's platform calls take
    const remote = login.connection({ id: tasks.id }, work.spaceId, async () =>
        device.host({ space: work.spaceId, installation: "tasks" }),
    );
    await remote.run(task, "create", { title: "Write the report" });
    const listed = await remote.list(task);

    expect({
        host: new URL(launched.url).host,
        exchanged: [exchanged.status, header(exchanged, "location")],
        document: document.status,
        listed: listed.map((row) => [row["title"], row["status"]]),
    }).toEqual({
        host: `${InstallationOrigin.format({ ...SpaceAddress.origin(work.address), name: "tasks" })}.${TEST_UNIVERSE.domains.space}`,
        exchanged: [303, "/board"],
        document: 200,
        listed: [["Write the report", "open"]],
    });
});

/** Encode a package's German catalog of one greeting message. */
function catalog(packageId: string, message: string): Uint8Array<ArrayBuffer> {
    const written = { package: packageId, locale: "de", messages: { greeting: message } };

    return new TextEncoder().encode(JSON.stringify(written));
}

/** A catalog as the origin serves it: its package, language and messages. */
const ServedCatalog = schema.looseObject({
    package: schema.string(),
    locale: schema.string(),
    messages: schema.record(schema.string(), schema.string()),
});

test("serve a view's modules and assets", async () => {
    // publish a widget library with its German catalog and a font
    const { crypto, compression } = testHost();
    const widgets = await TestViewBuild.of(
        WIDGETS,
        {},
        {
            files: new Map([
                ["locale/de.json", catalog(WIDGETS.id, "Schließen")],
                ["browser/index.js", new TextEncoder().encode("export const close = () => {};\n")],
                ["browser/asset/type.woff2", new TextEncoder().encode("type")],
            ]),
        },
        crypto,
    );

    // install a greeting importing the widget library, with a hashed chunk and its German catalog
    const modules: [string, string][] = [
        ["browser/greeting.js", 'import "./device.js";\n'],
        [
            "browser/device.js",
            'import { close } from "@example/widgets";\nimport "./chunk/shared.js";\nglobalThis.close = close;\n',
        ],
        ["browser/chunk/shared.js", "export const shared = 1;\n"],
        ["browser/chunk/shared-Bq3x9Zk1.js", "export {};"],
    ];
    const greeting = await TestViewBuild.of(
        GREETING,
        {
            greeting: {
                entrypoint: "browser/greeting.js",
                stylesheets: [],
                sandbox: {},
                screens: [],
                panels: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/greeting-module.js" },
            },
        },
        {
            files: new Map([
                ...modules.map(([path, code]): [string, Uint8Array<ArrayBuffer>] => [
                    path,
                    new TextEncoder().encode(code),
                ]),
                ["locale/de.json", catalog(GREETING.id, "Willkommen zurück")],
            ]),
            dependencies: [widgets],
        },
        crypto,
    );
    const opened = await openHome();
    const { world } = opened.computer;
    await opened.cloud.publish(await world.distribution.image(widgets), world.owner);
    await install(opened, greeting, "greeting", [widgets]);

    // open the greeting view and read its own and the library's German catalogs at its origin
    const page = await openPage(
        opened,
        ViewAddress.of({
            space: opened.address,
            installation: "greeting",
            view: "greeting",
            path: "/",
        }),
    );
    const address = new URL(header(page.exchanged, "location"), page.launched.url).href;
    const served = await Promise.all(
        ["/locale/de.json", `/locale/${WIDGETS.id}/de.json`].map(async (path) => {
            const response = await page.fetch(new Request(new URL(path, address).href));
            const read = ServedCatalog.parse(await response.json());

            return [read.package, read.messages["greeting"]];
        }),
    );

    // read the French catalogs neither package has, which the view's loader takes as none
    const missing = await Promise.all(
        ["/locale/fr.json", `/locale/${WIDGETS.id}/fr.json`].map(async (path) => {
            const response = await page.fetch(new Request(new URL(path, address).href));
            await response.body?.cancel();

            return response.status;
        }),
    );

    // read the library's font below the asset path, cached for good under its name
    const font = await page.fetch(new Request(new URL("/.destack/asset/type.woff2", address).href));

    // read the release's raw entry and hashed chunk, which it does not serve
    const raw = async (path: string) => {
        const response = await page.fetch(new Request(new URL(path, address).href));
        await response.body?.cancel();

        return [response.status, response.headers.get("cache-control")];
    };
    const entry = await raw("/browser/greeting.js");
    const chunk = await raw("/browser/chunk/shared-Bq3x9Zk1.js");

    // read the entry and preloads
    const document = await (await page.fetch(new Request(address))).text();
    const located = nth(
        present(/<script type="module" src="([^"]+)"/u.exec(document), "the entry"),
        1,
    );
    const preloads = [...document.matchAll(/<link rel="modulepreload" href="([^"]+)">/gu)].map(
        (match) => nth(match, 1),
    );

    // read the entry, its map and a missing chunk
    const read = async (path: string) => {
        const response = await page.fetch(new Request(new URL(path, address).href));

        return [response.status, response.headers.get("cache-control"), await response.text()];
    };
    const script = await read(located);
    const map = await read(`${located}.map`);
    const absent = await read(`${OriginPath.chunk}/${"0".repeat(64)}.js`);

    // read the entry in each encoding
    const url = new URL(located, address).href;
    const coded = async (encoding: string | undefined) => {
        const headers = encoding === undefined ? {} : { "accept-encoding": encoding };
        const response = await page.fetch(new Request(url, { headers }));
        const coding = response.headers.get("content-encoding");
        const body = present(response.body, "the entry's body");
        const decoded =
            coding === "gzip" ? Pipe.through(body, compression.decompress("gzip")) : body;

        return {
            coding,
            vary: response.headers.get("vary"),
            etag: response.headers.get("etag"),
            text: await new Response(decoded).text(),
        };
    };
    const gzipped = await coded("br, gzip");
    const refused = await coded("gzip;q=0");
    const plain = await coded(undefined);

    // revalidate the entry by its tag
    const tag = present(plain.etag, "the entry's tag");
    const revalidated = await page.fetch(new Request(url, { headers: { "if-none-match": tag } }));
    await revalidated.body?.cancel();

    // expect chunks only
    expect({
        served,
        missing,
        font: [font.status, font.headers.get("cache-control"), await font.text()],
        entry,
        chunk,
        isMapped: document.includes("importmap"),
        chunks: [located, ...preloads].map((path) => CHUNK_PATH.test(path)),
        script,
        map: map.slice(0, 2),
        absent: absent[0],
        codings: [gzipped.coding, refused.coding, plain.coding],
        varies: [gzipped.vary, plain.vary],
        isTagged:
            gzipped.etag === `${plain.etag?.slice(0, -1)}-gzip"` && refused.etag === plain.etag,
        texts: [gzipped.text, refused.text],
        revalidated: revalidated.status,
    }).toEqual({
        served: [
            [GREETING.id, "Willkommen zurück"],
            [WIDGETS.id, "Schließen"],
        ],
        missing: [404, 404],
        font: [200, "public, max-age=31536000, immutable", "type"],
        entry: [404, null],
        chunk: [404, null],
        isMapped: false,
        chunks: [true],
        script: [
            200,
            "public, max-age=31536000, immutable",
            "globalThis.close=()=>{};\n//# sourceMappingURL=5de7a7474ca07b3d5da02ae559a508a8c45c85ed55f29a93724dbbbf8fee277e.js.map\n",
        ],
        map: [200, "public, max-age=31536000, immutable"],
        absent: 404,
        codings: ["gzip", null, null],
        varies: ["accept-encoding", "accept-encoding"],
        isTagged: true,
        texts: [plain.text, plain.text],
        revalidated: 304,
    });
});

test("serve development scenario pages", async () => {
    // install a development build with a scenario page and a build without one
    const { crypto } = testHost();
    const greeting = await TestViewBuild.of(
        GREETING,
        {
            greeting: {
                entrypoint: "browser/greeting.js",
                stylesheets: [],
                sandbox: {},
                screens: [],
                panels: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "client", module: "browser/greeting-module.js" },
            },
        },
        {
            files: new Map([["browser/scenario.css", new TextEncoder().encode(".scenario {}\n")]]),
            scenario: {
                entrypoint: "browser/scenario.js",
                stylesheets: ["browser/scenario.css"],
                fixtures: [],
            },
        },
        crypto,
    );
    const opened = await openHome();
    await install(opened, greeting, "greeting");
    await install(opened, await notesBuild(crypto), "notes");

    // open the scenario page at each installation's origin, hosted by an origin of the space or one elsewhere
    const query = new URLSearchParams({ module: "src/greeting.scenario.tsx", name: "hello" });
    const scenarioOf = async (
        installation: string,
        view: string,
        host?: (origin: string) => string,
    ) => {
        const page = await openPage(
            opened,
            ViewAddress.of({ space: opened.address, installation, view, path: "/" }),
        );

        const hosted = new URLSearchParams(query);
        if (host !== undefined) {
            hosted.set("host", host(page.origin));
        }

        return await page.fetch(
            new Request(`${page.origin}${OriginPath.scenario}?${hosted.toString()}`),
        );
    };
    const served = await scenarioOf("greeting", "greeting");
    const besideNotes = await scenarioOf("greeting", "greeting", (origin) =>
        origin.replace("//greeting--", "//notes--"),
    );
    const elsewhere = await scenarioOf("greeting", "greeting", () => "http://evil.example");
    const text = await served.clone().text();
    const context = schema.looseObject({ view: schema.string() }).parse(await contextOf(served));
    const loaded = [...text.matchAll(/(?:src|href)="([^"]+)"/gu)].map((match) => match[1]);
    const refused = await scenarioOf("notes", "home");

    // load the page's module and styles in its context, and refuse a build without one
    expect({
        served: [served.status, context.view],
        framed: [served, besideNotes, elsewhere].map((page) =>
            page.headers
                .get("content-security-policy")
                ?.replace(/\/\/[^ ]*notes[^ ]*/u, "//<notes>"),
        ),
        loaded: loaded.map((path) => path?.replace(MODULE_PREFIX, "/.destack/module/<build>/")),
        refused: await summary(refused),
    }).toEqual({
        served: [200, SCENARIO_VIEW],
        framed: [
            "frame-ancestors 'self'",
            "frame-ancestors 'self' http://<notes>",
            "frame-ancestors 'self'",
        ],
        loaded: [
            "data:,",
            "/.destack/chunk/asset/ba3e8ae99647467a59c86272ac34bf7bff033a02e8fd53a0ce1fcede7ec967cc/browser/scenario.css",
            "/.destack/chunk/9452eb1c6d4e44aa2cc11d8c52b79c3311b4096897e2c20319404fd647e9daab.js",
        ],
        refused: answered(
            "NOT_FOUND",
            "VIEW_NOT_FOUND",
            404,
            "scenario page of 'notes' not found: it runs no development build",
        ),
    });
});

/** The prefix of a module URL. */
const MODULE_PREFIX = /^\/\.destack\/module\/[0-9a-f]{64}\.[0-9a-f]{16}\//u;

/** The path of a bundle's chunk at an origin. */
const CHUNK_PATH = /^\/\.destack\/chunk\/[0-9a-f]{64}\.js$/u;

/** The chunk a page's entry script loads at an origin, by digest. */
const PAGE_SCRIPT =
    /<script type="module" src="\/\.destack\/chunk\/([0-9a-f]{64})\.js" async><\/script>/u;

/** The resolver the universe reads DNS over HTTPS from, Cloudflare's. */
const RESOLVER = "cloudflare-dns.com";

/** The DNS response code of an answered lookup (RFC 1035 4.1.1). */
const NO_ERROR = 0;

/** The resource record type of TXT records (RFC 1035 3.2.2). */
const TXT = 16;

/** The domain the owner verifies and serves a site's hostname below. */
const SITE_DOMAIN = "example.com";

/** Write a site's build in memory: a static view's pages, an asset and a not-found page. */
function siteBuild(crypto: Crypto, views: readonly string[]): Promise<BuildReader> {
    const encoder = new TextEncoder();
    const files = new Map([
        ["browser/view/site/index.html", encoder.encode(`${HEAD_PLACEHOLDER}<h1>Home</h1>`)],
        [
            "browser/view/site/blog/hello/index.html",
            encoder.encode(`${HEAD_PLACEHOLDER}<h1>Hello</h1>`),
        ],
        ["browser/view/site/assets/site.js", encoder.encode("export {};")],
        ["browser/view/site/404.html", encoder.encode(`${HEAD_PLACEHOLDER}<h1>Not found</h1>`)],
        ["browser/assets/hydrate.js", encoder.encode("export const hydrated = 1;\n")],
        ["browser/asset/type.woff2", encoder.encode("type")],
        [
            "browser/public/_redirects",
            encoder.encode("/install https://download.example/install\n/old/* /:splat 301\n"),
        ],
        [
            "browser/public/_headers",
            encoder.encode(
                "/assets/*\n  X-Robots-Tag: noindex\n  Permissions-Policy: camera=*\n  Cache-Control: public, max-age=60\n",
            ),
        ],
        ["src/server.ts", encoder.encode("export const secret = 1;")],
        ...views.map(
            (view) =>
                [
                    `browser/view/${view}/index.html`,
                    encoder.encode(`${HEAD_PLACEHOLDER}<h1>${view}</h1>`),
                ] as const,
        ),
    ]);
    const site = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000d1",
        name: "@example/site",
        version: "2026.9.0",
    });

    // declare the site and each other view as static
    const view = {
        entrypoint: "browser/assets/hydrate.js",
        stylesheets: [],
        sandbox: {},
        screens: [],
        panels: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "static" as const },
    };

    return TestViewBuild.of(
        site,
        Object.fromEntries(["site", ...views].map((name) => [name, view])),
        { files },
        crypto,
    );
}

/** Verify the owner's domain by its TXT record from a resolver in the world, and add a hostname. */
async function verifyHostname(served: Served, name: string): Promise<void> {
    // answer the universe's DNS over HTTPS lookups from the published records
    const { simulation, universe, owner } = served.computer.world;
    const dns = new TestDns();
    simulation.network.server(RESOLVER).http({
        hostname: RESOLVER,
        port: 443,
        fetch: async (request) => {
            const asked = new URL(request.url).searchParams.get("name") ?? "";
            const records = await dns.txt(asked);

            return Response.json({
                Status: NO_ERROR,
                Answer: records.map((data) => ({
                    name: asked,
                    type: TXT,
                    data: JSON.stringify(data),
                })),
            });
        },
    });

    // claim and verify the domain as the owner, entitled to custom domains, then add the hostname
    await universe.grant(owner.account, {
        packageId: PLAN_PACKAGE,
        feature: "domain",
        value: null,
        kind: "boolean",
        resource: "domain",
    });
    const accounts = owner.client(accountPackage);
    const claimed = await accounts.domain.create({
        scope: owner.account,
        name: SITE_DOMAIN,
    });
    dns.publish({ scope: owner.account, name: SITE_DOMAIN });
    await accounts.domain.verify({ scope: owner.account, id: claimed.id });
    await accounts.hostname.create({ accountId: owner.account, name });
    await simulation.idle();
}

/** Serve a site space on a hostname, its site installed with more static views. */
async function openSite(views: readonly string[]): Promise<{
    readonly served: Served;
    readonly hostname: string;
    readonly installationId: Identifier<"installation">;
    readonly visit: (path: string, init?: RequestInit) => Promise<[number, string]>;
}> {
    // serve a space of the owner's account on the region's managed machine, which its hostnames reach
    const home = await openHome();
    const { computer } = home;
    const { owner } = computer.world;
    const login = (await computer.device.signedIn(home.login)).row;
    const spaceId = await computer.space(login.id, owner.account, "site");
    const served = { ...home, spaceId, address: `@${owner.handle}/site` };
    const hostname = `www.${SITE_DOMAIN}`;
    await verifyHostname(served, hostname);

    // wait until the space's replica of its account's hostnames has the new one
    const database = (await computer.machine.space(spaceId)).database;
    await computer.waitUntil(database, async () => {
        const [found] = await database
            .select({ id: accountObject.hostname.table.id })
            .from(accountObject.hostname.table)
            .where(eq(accountObject.hostname.table.name, hostname));

        return found !== undefined;
    });

    // install the site
    const build = await siteBuild(computer.environment.crypto, views);
    const site = await install(served, build, "site");

    // visit as an anonymous visitor through the machine, reading each answer
    const visit = async (path: string, init: RequestInit = {}): Promise<[number, string]> => {
        const response = await computer.computer.fetch(
            new Request(`https://${hostname}${path}`, init),
        );
        const location = response.headers.get("location");

        return [response.status, location ?? (await response.text())];
    };

    return { served, hostname, installationId: site.id, visit };
}

/** Create a route in a space as its owner, serving it once the space applies it. */
async function createRoute(
    served: Served,
    route: {
        readonly hostname: string;
        readonly path: string;
        readonly match: "exact" | "prefix";
        readonly installationId: Identifier<"installation">;
        readonly rules: readonly stackObject.RouteRule[];
    },
): Promise<void> {
    // create the route as the owner, at the machine serving the space
    const { device, environment } = served.computer;
    const login = await device.session(served.login);
    const host = await device.host({ space: served.spaceId });
    const stacks = ObjectCollection.http(
        installationPackage,
        login.endpoint(installationPackage.id, host),
        environment,
    );
    await stacks.route.create({
        spaceId: served.spaceId,
        hostname: route.hostname,
        path: route.path,
        match: route.match,
        installation: stackObject.installation.reference(served.spaceId, route.installationId),
        rules: [...route.rules],
    });
    await served.computer.world.simulation.idle();
}

test("serve a released site's scripts and assets from its bundle", async () => {
    // serve the site on its hostname
    const { served, hostname, installationId, visit } = await openSite([]);
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "origin" } }],
    });

    // read the page, then its script's chunk and an asset its build publishes
    const [status, page] = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(page)?.[1], "the page's chunk");
    expect({
        status,
        page,
        script: await visit(`/.destack/chunk/${digest}.js`),
        asset: await visit("/.destack/asset/type.woff2"),
    }).toEqual({
        status: 200,
        page: `${PageHead.links({ stylesheets: [], preloads: [], script: `/.destack/chunk/${digest}.js` })}<h1>Home</h1>`,
        script: [200, `const e=1;export{e as hydrated};\n//# sourceMappingURL=${digest}.js.map\n`],
        asset: [200, "type"],
    });
});

test("serve a site on a hostname", async () => {
    // serve the site and route the whole hostname to its origin
    const { served, hostname, installationId, visit } = await openSite([]);
    const { computer } = served;
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "origin" } }],
    });
    const etag = (
        await computer.computer.fetch(new Request(`https://${hostname}/assets/site.js`))
    ).headers.get("etag");
    const [, root] = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(root)?.[1], "the page's chunk");
    const script = PageHead.links({
        stylesheets: [],
        preloads: [],
        script: `/.destack/chunk/${digest}.js`,
    });

    // serve pages and assets as Cloudflare's auto-trailing-slash does, revalidated by ETag, reads only, no source,
    //  the site's headers below the installation's browser features, redirects staying on the origin,
    //  and refuse a launch and a link, which the installation's own origin takes
    expect({
        root: await visit("/"),
        slashed: await visit("/blog/hello/"),
        unslashed: await visit("/blog/hello"),
        index: await visit("/blog/hello/index.html"),
        asset: await visit("/assets/site.js"),
        assetHeaders: Object.fromEntries(
            [
                ...(
                    await computer.computer.fetch(new Request(`https://${hostname}/assets/site.js`))
                ).headers,
            ].filter(([name]) =>
                ["x-robots-tag", "permissions-policy", "cache-control"].includes(name),
            ),
        ),
        installed: await visit("/install"),
        moved: await visit("/old/blog/hello/"),
        escaping: await visit("/old//evil.example/"),
        rules: await visit("/_redirects"),
        unchanged: await visit("/assets/site.js", { headers: { "if-none-match": etag ?? "" } }),
        head: await visit("/assets/site.js", { method: "HEAD" }),
        posted: await visit("/assets/site.js", { method: "POST" }),
        missing: await visit("/nowhere"),
        outside: await visit("//evil.example/blog/hello"),
        source: await visit("/src/server.ts"),
        launched: await visit("/?token=forged"),
        linked: await visit(`/?link=${"a".repeat(64)}`),
    }).toEqual({
        root: [200, `${script}<h1>Home</h1>`],
        slashed: [200, `${script}<h1>Hello</h1>`],
        unslashed: [307, "/blog/hello/"],
        index: [307, "/blog/hello/"],
        asset: [200, "export {};"],
        assetHeaders: {
            "x-robots-tag": "noindex",
            "permissions-policy":
                "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), fullscreen=(), midi=(), usb=(), hid=(), serial=(), bluetooth=(), screen-wake-lock=(), idle-detection=(), local-fonts=(), window-management=(), xr-spatial-tracking=()",
            "cache-control": "public, max-age=60",
        },
        installed: [302, "https://download.example/install"],
        moved: [301, "/blog/hello/"],
        escaping: [301, "/evil.example/"],
        rules: [404, `${script}<h1>Not found</h1>`],
        unchanged: [304, ""],
        head: [200, ""],
        posted: [405, ""],
        missing: [404, `${script}<h1>Not found</h1>`],
        outside: [404, `${script}<h1>Not found</h1>`],
        source: [404, `${script}<h1>Not found</h1>`],
        launched: answered(
            "FORBIDDEN",
            "INSTALLATION_ORIGIN_DENIED",
            403,
            "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
        ),
        linked: answered(
            "FORBIDDEN",
            "INSTALLATION_ORIGIN_DENIED",
            403,
            "link is forbidden: a route serves anonymous visitors, so open links at the installation's origin",
        ),
    });
});

test("serve the view a route names", async () => {
    // route the hostname to the site view, and one path to the welcome view beside it
    const { served, hostname, installationId, visit } = await openSite(["welcome"]);
    await createRoute(served, {
        hostname,
        path: "/",
        match: "prefix",
        installationId,
        rules: [{ entry: { kind: "view", view: "site" } }],
    });
    await createRoute(served, {
        hostname,
        path: "/welcome",
        match: "exact",
        installationId,
        rules: [{ entry: { kind: "view", view: "welcome" } }],
    });

    // refuse a route below the reserved root, which serves the pages' code
    const reserved = await createRoute(served, {
        hostname,
        path: "/welcome/.destack",
        match: "exact",
        installationId,
        rules: [{ entry: { kind: "view", view: "welcome" } }],
    }).catch((error: unknown) => (error instanceof Error ? error.message : error));

    // serve each route's view at its path, linked to the view's entry below the route's path
    const root = await visit("/");
    const digest = present(PAGE_SCRIPT.exec(root[1])?.[1], "the page's chunk");
    const script = (base: string) =>
        PageHead.links({
            stylesheets: [],
            preloads: [],
            script: `${base}/.destack/chunk/${digest}.js`,
        });
    const code = `const e=1;export{e as hydrated};\n//# sourceMappingURL=${digest}.js.map\n`;
    expect({
        root,
        welcome: await visit("/welcome"),
        rootScript: await visit(`/.destack/chunk/${digest}.js`),
        welcomeScript: await visit(`/welcome/.destack/chunk/${digest}.js`),
        reserved,
    }).toEqual({
        root: [200, `${script("")}<h1>Home</h1>`],
        welcome: [200, `${script("/welcome")}<h1>welcome</h1>`],
        rootScript: [200, code],
        welcomeScript: [200, code],
        reserved: "record is invalid: fails check 'route_path'",
    });
});

/** Read the grant a pushed request asks for, as the issuer stored it. */
async function pushedGrant(database: TestDatabase["database"], location: URL) {
    // read the request its reference points to
    const reference = present(
        location.searchParams.get("request_uri"),
        `the pushed request at '${location.href}'`,
    );
    const id = schema.identifier("authorization-request").parse(reference.split(":").at(-1));
    const { table } = accountObject.authorizationRequest;
    const [stored] = await database.select().from(table).where(eq(table.id, id));

    return present(present(stored, "the pushed request").grant, "the pushed request's grant");
}
