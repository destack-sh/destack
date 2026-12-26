import { SYSTEM_TABLES } from "../stack/db.ts";
import {
    testIdentity,
    testCallKey,
    testEvents,
    testServerContext,
    testSimulation,
} from "../test/index.ts";
import { none, Policy, principal } from "@destack/access";
import { defineErrorFamily } from "@destack/error";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import { schema, type Identifier, nth } from "@destack/schema";
import { PackageId, PackageVersion, Sandbox, graph } from "@destack/package";
import { Procedure, type ProcedureRouter } from "../procedure/index.ts";
import { defineMount, definePackage, type ObjectDeclaration } from "../declare/package.ts";
import { comparePackage, describePackage } from "./package.ts";
import { t, argument, plural } from "@destack/locale";
import { defineDatabase, TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import type { Environment } from "@destack/environment";
import { ObjectTypeReference, RequestId } from "@destack/sync";
import {
    authored,
    comment,
    defineObject,
    field,
    HandlerClient,
    OBJECT_KIND,
    ObjectDescription,
    ObjectType,
    ObjectTypePool,
    Package,
    PACKAGE_KIND,
    shareable,
    tablesOf,
} from "../index.ts";
import objectPackage from "../package.ts";
import { ObjectStore } from "../server/index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { spaceId } from "../../tests/fixture/device.ts";

/** The release under comparison. */
const RELEASE = "2026.9.0";

/** The package whose releases the entries declare. */
const PACKAGE = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c001"),
    name: "@destack/compare-fixture",
};

/** A release's manifest entry of a declaration, its description read back from JSON. */
const entry = (handle: ReturnType<typeof definePackage>, version: string) => ({
    description: schema.jsonObject().parse(JSON.parse(JSON.stringify(describePackage(handle)))),
    symbol: {
        package: { ...PACKAGE, version },
        symbol: { module: "src/index.ts", name: "declared" },
    },
});

/** The module declaring the package's releases. */
const MODULE = { package: { ...PACKAGE, version: RELEASE } };

/** A query type of the package routing a set of procedures. */
const query = (procedures: ProcedureRouter): ObjectDeclaration => ({
    package: PACKAGE,
    name: "query",
    typeReference: { packageId: PACKAGE.id, type: "query" },
    procedures,
    requireValid: () => {},
    permissionSet: {},
    isTemplated: false,
});

/** Define a release of the package with some mounts. */
function releaseMounts(mounts: Readonly<Record<string, `/${string}`>>) {
    return definePackage(
        {
            ...testIdentity,
            mounts: Object.entries(mounts).map(([name, path]) =>
                defineMount({ name, path }, MODULE),
            ),
        },
        MODULE,
    );
}

test("plan mount changes", () => {
    // define two releases of the package's mounts
    const before = releaseMounts({ feed: "/feed", npm: "/npm", retired: "/retired" });
    const after = releaseMounts({ feed: "/feed", npm: "/registry", archive: "/archive" });

    // plan the added, moved and removed mounts
    expect(comparePackage(entry(before, "2026.8.0"), entry(after, RELEASE)).steps).toEqual([
        {
            action: "create",
            target: "mount/archive",
            risk: "safe",
            detail: "add mount archive",
        },
        {
            action: "update",
            target: "mount/npm",
            risk: "backward-incompatible",
            detail: "move mount npm from /npm to /registry",
        },
        {
            action: "delete",
            target: "mount/retired",
            risk: "backward-incompatible",
            detail: "remove mount retired",
        },
    ]);
});

test("plan new permission grants", () => {
    // declare an export capability
    const note = new Policy(MODULE.package, {
        name: "note",
        permissions: { read: none(), write: none() },
    });
    const main = {
        name: "main",
        reason: t`Run the package`,
        on: "install" as const,
        grants: { space: { space: [note.permission("read")] } },
    };
    const exporting = (on: "install" | "use") =>
        definePackage(
            {
                ...testIdentity,
                capabilities: [
                    main,
                    {
                        name: "export",
                        reason: t`Export notes`,
                        on,
                        grants: { space: { space: [note.permission("write")] } },
                    },
                ],
            },
            MODULE,
        );
    const earlier = definePackage({ ...testIdentity, capabilities: [main] }, MODULE);

    // grant the write on rollout only when asked on install
    expect({
        install: comparePackage(entry(earlier, "2026.8.0"), entry(exporting("install"), RELEASE))
            .steps,
        use: comparePackage(entry(earlier, "2026.8.0"), entry(exporting("use"), RELEASE)).steps,
    }).toEqual({
        install: [
            {
                action: "grant",
                target: `access/space/space/${PACKAGE.id}/note/write`,
                risk: "privileged",
                detail: "request write on note",
            },
        ],
        use: [],
    });
});

test("plan person permissions", () => {
    // act for each person on notes and tasks
    const note = new Policy(MODULE.package, {
        name: "note",
        permissions: { read: none(), write: none() },
    });
    const other = {
        id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c002"),
        name: "@destack/compare-other",
        version: RELEASE,
    };
    const task = new Policy(other, { name: "task", permissions: { read: none(), write: none() } });
    const earlier = definePackage(
        {
            ...testIdentity,
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: {
                        user: { space: [note.permission("read"), task.permission("read")] },
                    },
                },
            ],
        },
        MODULE,
    );

    // then write both
    const later = definePackage(
        {
            ...testIdentity,
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: {
                        user: {
                            space: [
                                note.permission("read"),
                                note.permission("write"),
                                task.permission("read"),
                                task.permission("write"),
                            ],
                        },
                    },
                },
            ],
        },
        MODULE,
    );

    // approve writing another package's tasks
    expect(comparePackage(entry(earlier, "2026.8.0"), entry(later, RELEASE)).steps).toEqual([
        {
            action: "grant",
            target: `access/user/space/${other.id}/task/write`,
            risk: "privileged",
            detail: "request write on task for each person",
        },
    ]);
});

test("plan a widened condition", () => {
    // write this installation's tasks
    const other = {
        id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c003"),
        name: "@destack/compare-widen",
        version: RELEASE,
    };
    const task = new Policy(other, {
        name: "task",
        attributes: { installation: "string" },
        permissions: { write: none() },
    });
    const own = {
        permission: task.permission("write"),
        where: { installation: { placeholder: "installation" } },
    };
    const earlier = definePackage(
        {
            ...testIdentity,
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: { user: { space: [own] } },
                },
            ],
        },
        MODULE,
    );

    // then write every task
    const later = definePackage(
        {
            ...testIdentity,
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: { user: { space: [task.permission("write")] } },
                },
            ],
        },
        MODULE,
    );

    // plan a step only for the dropped condition
    expect({
        same: comparePackage(entry(earlier, "2026.8.0"), entry(earlier, RELEASE)).steps,
        widened: comparePackage(entry(earlier, "2026.8.0"), entry(later, RELEASE)).steps,
    }).toEqual({
        same: [],
        widened: [
            {
                action: "grant",
                target: `access/user/space/${other.id}/task/write`,
                risk: "privileged",
                detail: "request write on task for each person",
            },
        ],
    });
});

/** Define a release of the package with a capability for each sandbox. */
function releaseSandboxes(sandboxes: readonly Sandbox[]) {
    return definePackage(
        {
            ...testIdentity,
            capabilities: sandboxes.map((sandbox, index) => ({
                name: index === 0 ? "main" : `extra-${index}`,
                reason: t`Run the package`,
                on: index === 0 ? "install" : "use",
                sandbox,
            })),
        },
        MODULE,
    );
}

/** Compare two releases by their sandboxes, as targets with their details. */
function compareSandboxes(before: readonly Sandbox[], after: readonly Sandbox[]) {
    // expect every step to wait for an approval
    const { steps } = comparePackage(
        entry(releaseSandboxes(before), "2026.8.0"),
        entry(releaseSandboxes(after), RELEASE),
    );
    const kinds = new Set(steps.map(({ action, risk }) => `${action} ${risk}`));
    expect([...kinds]).toEqual(steps.length === 0 ? [] : ["grant privileged"]);

    return steps.map(({ target, detail }) => [target, detail]);
}

/** The sandbox of a release, with each kind of ability. */
const ALLOWED = Sandbox.parse({
    network: { connect: ["api.example.org", "*.example.com", "db.example.org:5432"] },
    env: { names: ["HOME"] },
    run: { commands: ["git"] },
    files: { access: "read" },
    camera: {},
});

test.each<[string, Sandbox, [string, string][]]>([
    [
        "a host",
        { network: { connect: ["cdn.example.org"] } },
        [["sandbox/network/cdn.example.org", "request connections to cdn.example.org"]],
    ],
    [
        "every host",
        { network: { connect: ["*"] } },
        [["sandbox/network/*", "request connections to every host"]],
    ],
    [
        "the parent of a wildcard",
        { network: { connect: ["example.com", "*.com"] } },
        [
            ["sandbox/network/example.com", "request connections to example.com"],
            ["sandbox/network/*.com", "request connections to *.com"],
        ],
    ],
    [
        "every port of a host",
        { network: { connect: ["db.example.org"] } },
        [["sandbox/network/db.example.org", "request connections to db.example.org"]],
    ],
    [
        "a variable",
        { env: { names: ["TOKEN"] } },
        [["sandbox/env/TOKEN", "request environment variable TOKEN"]],
    ],
    ["a command", { run: { commands: ["ssh"] } }, [["sandbox/run/ssh", "request command ssh"]]],
    [
        "writing",
        { files: { access: "write" } },
        [["sandbox/files/write", "request write on directories"]],
    ],
    ["a full process", { process: {} }, [["sandbox/process", "request process"]]],
    ["a microphone", { microphone: {} }, [["sandbox/microphone", "request microphone"]]],
])("plan a sandbox widened by %s", (_name, added, steps) => {
    expect(compareSandboxes([ALLOWED], [ALLOWED, added])).toEqual(steps);
});

test("plan the first sandbox", () => {
    expect(compareSandboxes([{}], [{ files: { access: "read" }, server: {} }])).toEqual([
        ["sandbox/server", "request server"],
        ["sandbox/files/read", "request read on directories"],
    ]);
});

test.each<[string, Sandbox[]]>([
    ["equal", [ALLOWED]],
    ["split across capabilities", [{ camera: {} }, { ...ALLOWED, camera: {} }]],
    ["absent", [{}]],
    [
        "narrower",
        [
            {
                network: {
                    connect: ["api.example.org:443", "a.example.com", "*.b.example.com"],
                },
                files: { access: "read" },
            },
        ],
    ],
])("plan nothing for a sandbox that is %s", (_name, after) => {
    expect(compareSandboxes([ALLOWED], after)).toEqual([]);
});

test("plan nothing for a narrower file access and network", () => {
    // read after writing, and list hosts after every host
    const wide: Sandbox = { files: { access: "write" }, network: { connect: ["*"] } };
    const narrow: Sandbox = {
        files: { access: "read" },
        network: { connect: ["api.example.org", "*.example.com:443"] },
    };

    expect(compareSandboxes([wide], [narrow])).toEqual([]);
});

test("describe a package", () => {
    // route the package's query
    const custom = query({});
    const user = new Policy(MODULE.package, { name: "user", permissions: { notify: none() } });
    const handle = definePackage(
        {
            ...testIdentity,
            objects: [custom],
            mounts: [defineMount({ name: "npm", path: "/npm" }, MODULE)],
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: { space: { universe: [user.permission("notify")] } },
                },
                {
                    name: "push",
                    reason: t`Drop the browsers push services forgot`,
                    on: "use",
                    grants: { user: { home: [user.permission("notify")] } },
                    features: [{ packageId: MODULE.package.id, name: "push" }],
                },
            ],
            errors: defineErrorFamily(
                {
                    reasons: {
                        QUERY_DENIED: {},
                    },
                },
                { package: MODULE.package },
            ),
        },
        MODULE,
    );

    expect(describePackage(handle)).toEqual({
        ...testIdentity,
        objects: {
            query: custom.typeReference,
        },
        mounts: { npm: { path: "/npm" } },
        protocols: [],
        views: [],
        capabilities: {
            main: {
                reason: t`Run the package`,
                on: "install",
                grants: {
                    space: {
                        universe: [{ packageId: MODULE.package.id, type: "user", name: "notify" }],
                    },
                },
            },
            push: {
                reason: t`Drop the browsers push services forgot`,
                on: "use",
                grants: {
                    user: {
                        home: [{ packageId: MODULE.package.id, type: "user", name: "notify" }],
                    },
                },
                features: [{ packageId: MODULE.package.id, name: "push" }],
            },
        },
        errors: [{ domain: MODULE.package.name, reason: "QUERY_DENIED", code: "FORBIDDEN" }],
    });
});

test("describe a shareable type that people write, without attachments of its own", () => {
    // take comments by the permission that sharing gives, as a space adds them
    const book = defineObject(
        {
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
            scope: space,
            fields: { title: field.string().labeled(t.context("label")`title`) },
            access: { permissions: {} },
            traits: [authored({ by: "write" }), shareable({})],
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
        MODULE,
    );
    const described = describePackage(definePackage({ ...testIdentity, objects: [book] }, MODULE));
    const [served] = ObjectType.compose([book, comment]);

    expect({
        objects: Object.keys(described.objects),
        by: served?.attachments.map(({ object, by }) => [object.name, by]),
    }).toEqual({
        objects: ["book"],
        by: [
            ["comment", "comment"],
            ["reaction", "comment"],
        ],
    });
});

test("refuse foreign type listings", () => {
    const foreign: ObjectDeclaration = {
        ...query({}),
        package: { name: "@destack/board" },
        name: "card",
        typeReference: ObjectTypeReference.parse({
            packageId: "package-01996ab0-0000-7000-8000-00000000c002",
            type: "card",
        }),
    };

    expect(() =>
        definePackage(
            {
                ...testIdentity,
                objects: [foreign],
            },
            MODULE,
        ),
    ).toThrow(
        `object 'card' is invalid: listed by '${PACKAGE.name}', served by '@destack/board' only`,
    );
});

test("refuse mounts on routes", async () => {
    // declare an object routed at the path a mount also takes
    const procedure = Procedure.of({
        package: PackageVersion.of(import.meta.destack.package),
        authentication: "public",
        permission: "anyone",
        audit: false,
    });
    const routed: ObjectDeclaration = {
        package: { name: "@destack/object" },
        name: "note",
        typeReference: ObjectTypeReference.parse({
            packageId: "package-01a0d462-1b26-7401-be27-6258e0a32141",
            type: "note",
        }),
        procedures: { create: procedure.route({ method: "POST", path: "/notes" }) },
        requireValid: () => {},
        permissionSet: {},
        isTemplated: false,
    };
    const notes = defineMount({ name: "notes", path: "/notes" });
    const handle = definePackage({ ...testIdentity, objects: [routed], mounts: [notes] });

    // refuse the package as its description is built
    expect(await refusal(() => describePackage(handle))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "mount path '/notes' is invalid: overlaps an object's routes",
    ]);
});

/** A build declaration, as a isolate receives it. */
type Declaration = Pick<graph.Declaration, "symbol" | "kind" | "kindPackageId" | "description">;

/** The notebooks package. */
const notebooks = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b1",
    name: "@example/notebooks",
    version: "2026.9.0",
});

/** The tasks package. */
const tasks = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b2",
    name: "@example/tasks",
    version: "2026.9.0",
});

/** A named record of one package, as that package declares it. */
const named = (name: string, pluralName: string) =>
    defineObject(
        {
            name,
            plural: pluralName,
            title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
            scope: space,
            fields: { title: field.string(schema.string().min(1)) },
            traits: [shareable({})],
        },
        (method) => ({
            create: method.create({ permission: "manage" }),
        }),
    );

/** A listing of titled objects. */
const Listed = schema.looseObject({
    /** The listed objects. */
    items: schema.array(schema.looseObject({ title: schema.string() })),
});

/** The space's main database resource, which applies every installation's tables. */
const MAIN_DATABASE = "database-01996ab0-0000-7000-8000-0000000000e1";

/** The declarations the packages' types refer to. */
const KNOWN = [space, ...Object.values(principal)];

/** Create a titled object of a type in the space. */
function create(type: ObjectType, title: string) {
    return type.call("create", { ...type.in(spaceId), title });
}

/** Open the isolate of an installation in a world, whose types do not have handlers. */
async function isolated(
    owner: PackageVersion,
    id: Identifier<"installation">,
    declarations: readonly Declaration[],
    environment: Environment,
): Promise<HandlerClient> {
    return new HandlerClient({
        server: { ...(await testServerContext(owner, spaceId, environment)), installation: id },
        declarations,
        send: () => Promise.reject(new TypeError("the installation does not have handlers")),
    });
}

/** Describe a package's one type and its handle routing it, as its build's declarations do. */
function declarationsOf(owner: PackageVersion, type: ObjectType, route: string): Declaration[] {
    // describe the type as the package's own, and its handle routing it
    const description = { ...ObjectDescription.of(type), package: owner };
    const own = nth(ObjectTypePool.of(KNOWN).declare([description]), 0);
    const handle = Package.of(owner, { objects: [own] });
    const symbol = graph.Moniker.of({ packageId: owner.id, module: "src/index.ts", name: route });

    return [
        { symbol, ...OBJECT_KIND.identity, description },
        {
            symbol,
            ...PACKAGE_KIND.identity,
            description: describePackage({ ...handle, ...testIdentity }),
        },
    ];
}

test("serve two packages from one store", async () => {
    // serve the notebooks' and the tasks' isolated types from one store over the space's database
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { space }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const handlerClients = [
        await isolated(
            notebooks,
            schema
                .identifier("installation")
                .parse("installation-01996ab0-0000-7000-8000-0000000000c1"),
            declarationsOf(notebooks, named("notebook", "notebooks"), "notebook"),
            world,
        ),
        await isolated(
            tasks,
            schema
                .identifier("installation")
                .parse("installation-01996ab0-0000-7000-8000-0000000000c2"),
            declarationsOf(tasks, named("task", "tasks"), "task"),
            world,
        ),
    ];
    const store = new ObjectStore({
        servers: [],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: notebooks },
        policies: [space],
        handlerClients,
    });

    // migrate both packages' tables as the space's main database resource does
    const types = store.objects.filter((type) =>
        [notebooks.id, tasks.id].some((id) => id === type.package.id),
    );
    const tables = [...SYSTEM_TABLES, ...types.flatMap((type) => type.tables)];
    await storage.database.migrate(tables, {
        scope: "test",
        manager: MAIN_DATABASE,
        packages: [notebooks.id, tasks.id],
    });
    const [notebook, task] = [nth(types, 0), nth(types, 1)];
    const caller = store.as(notebook);

    // write a notebook and a task in one mutation
    await store.mutate(caller, {
        id: RequestId.create(world),
        calls: [create(notebook, "Work"), create(task, "Plan the week")],
    });

    // write neither when the task's call fails
    const refused = await store
        .mutate(caller, {
            id: RequestId.create(world),
            calls: [create(notebook, "Home"), create(task, "")],
        })
        .then(
            () => "written",
            () => "refused",
        );

    // read both packages' objects through the one store
    const list = async (type: ObjectType) =>
        Listed.parse(await store.query(caller, type.call("list", type.in(spaceId)))).items.map(
            (item) => item.title,
        );
    expect({
        refused,
        notebooks: await list(notebook),
        tasks: await list(task),
        tables: types.map((type) => type.table[TABLE].sqlName),
    }).toEqual({
        refused: "refused",
        notebooks: ["Work"],
        tasks: ["Plan the week"],
        tables: ["example__notebooks__notebook", "example__tasks__task"],
    });
});
