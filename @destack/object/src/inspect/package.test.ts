import { SYSTEM_TABLES } from "../stack/db.ts";
import {
    testIdentity,
    testCallKey,
    testEvents,
    testServerContext,
    testSimulation,
} from "../test/index.ts";
import { none, PermissionSet, Policy, principal, through } from "@destack/access";
import { defineErrorFamily } from "@destack/error";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import { schema, type Identifier, nth } from "@destack/schema";
import { PackageId, PackageVersion, graph } from "@destack/package";
import { Procedure, type ProcedureRouter } from "../procedure/index.ts";
import { defineMount, definePackage, type ObjectDeclaration } from "../declare/package.ts";
import { comparePackage, describePackage, planAccess } from "./package.ts";
import { t, argument, plural } from "@destack/locale";
import { defineDatabase, TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import type { Environment } from "@destack/environment";
import { ObjectTypeReference, RequestId } from "@destack/sync";
import {
    authored,
    comment,
    defineAction,
    defineObject,
    field,
    Layout,
    ObjectHandlerClient,
    OBJECT_KIND,
    ObjectDescription,
    ObjectType,
    ObjectTypePool,
    Package,
    PACKAGE_KIND,
    presentable,
    selected,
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

/** Another package, whose types the releases request. */
const OTHER = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c002"),
    name: "@destack/compare-other",
    version: RELEASE,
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
    within: "space",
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

/** Define a release of the package that acts for each person with some permissions. */
function releaseGrants(grants: PermissionSet) {
    return definePackage(
        {
            ...testIdentity,
            capabilities: [
                {
                    name: "main",
                    reason: t`Run the package`,
                    on: "install",
                    grants: { user: grants },
                },
            ],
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
    // request an export of another package's notes
    const note = new Policy(OTHER, {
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

    // grant the write on rollout only when asked on install, and nothing for one request less
    expect({
        install: comparePackage(entry(earlier, "2026.8.0"), entry(exporting("install"), RELEASE))
            .steps,
        use: comparePackage(entry(earlier, "2026.8.0"), entry(exporting("use"), RELEASE)).steps,
        fewer: comparePackage(entry(exporting("install"), "2026.8.0"), entry(earlier, RELEASE))
            .steps,
    }).toEqual({
        install: [
            {
                action: "grant",
                target: `access/space/space/${OTHER.id}/note/write`,
                risk: "privileged",
                detail: "request write on note",
            },
        ],
        use: [],
        fewer: [],
    });
});

test("plan person permissions", () => {
    // act for each person on notes and tasks
    const note = new Policy(MODULE.package, {
        name: "note",
        permissions: { read: none(), write: none() },
    });
    const task = new Policy(OTHER, { name: "task", permissions: { read: none(), write: none() } });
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
            target: `access/user/space/${OTHER.id}/task/write`,
            risk: "privileged",
            detail: "request write on task for each person",
        },
    ]);
});

test("plan a listed type made presentable", () => {
    // declare another package's type, then make it presentable
    const other = {
        id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c004"),
        name: "@destack/compare-presentable",
        version: RELEASE,
    };
    const labelOf = (traits: ReturnType<typeof presentable>[]) =>
        defineObject(
            {
                name: "label",
                plural: "labels",
                title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
                scope: [space],
                fields: { name: field.string() },
                access: { permissions: { read: through("scope", "read") } },
                traits,
            },
            () => ({}),
            { package: other },
        );
    const earlier = listedIn(labelOf([]));
    const later = listedIn(labelOf([presentable({ title: "name" })]));

    // request PRESENT without a step to approve
    expect({
        added: [later.space ?? []]
            .flat()
            .filter((each) => !JSON.stringify(earlier).includes(JSON.stringify(each))),
        steps: comparePackage(
            entry(releaseGrants(earlier), "2026.8.0"),
            entry(releaseGrants(later), RELEASE),
        ).steps,
    }).toEqual({
        added: [{ packageId: other.id, type: "label", name: "present" }],
        steps: [],
    });
});

test("plan no step for the package's objects", () => {
    // replace a listed permission by the package's objects
    const read = { packageId: OTHER.id, type: "note", name: "read" };
    const earlier = releaseGrants(PermissionSet.parse({ space: [read] }));
    const later = releaseGrants({ space: [{ packageId: PACKAGE.id }] });

    expect({
        update: comparePackage(entry(earlier, "2026.8.0"), entry(later, RELEASE)).steps,
        install: planAccess(describePackage(later), later.id).steps,
    }).toEqual({ update: [], install: [] });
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

    // plan a step with the condition, and one without it once dropped
    const first = definePackage(testIdentity, MODULE);
    expect({
        asked: comparePackage(entry(first, "2026.8.0"), entry(earlier, RELEASE)).steps,
        same: comparePackage(entry(earlier, "2026.8.0"), entry(earlier, RELEASE)).steps,
        widened: comparePackage(entry(earlier, "2026.8.0"), entry(later, RELEASE)).steps,
        narrowed: comparePackage(entry(later, "2026.8.0"), entry(earlier, RELEASE)).steps,
    }).toEqual({
        asked: [
            {
                action: "grant",
                target: `access/user/space/${other.id}/task/write`,
                risk: "privileged",
                detail: 'request write on task where {"installation":{"placeholder":"installation"}} for each person',
                fields: {
                    where: {
                        before: null,
                        after: { installation: { placeholder: "installation" } },
                    },
                },
            },
        ],
        same: [],
        widened: [
            {
                action: "grant",
                target: `access/user/space/${other.id}/task/write`,
                risk: "privileged",
                detail: "request write on task for each person",
            },
        ],
        narrowed: [],
    });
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

/** Describe a package with a type of notes, whose rows show some actions. */
function describeActions(actions: readonly string[]) {
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`Note`,
            scope: space,
            fields: { title: field.string().labeled(t`title`) },
            access: { permissions: { read: none(), write: none() } },
            traits: [
                presentable({
                    title: "title",
                    layouts: [
                        Layout.of({
                            name: "all",
                            title: t`All`,
                            display: { kind: "list" },
                            actions,
                        }),
                    ],
                }),
            ],
        },
        (method) => ({
            archive: method.mutation({ title: t`Archive`, permission: "write" }),
        }),
        MODULE,
    );
    const pin = defineAction(
        {
            name: "note.pin",
            title: t`Pin`,
            icon: "pin",
            input: { notes: selected(note) },
            call: ({ notes }) => notes.prepare("archive", {}),
        },
        MODULE,
    );

    return describePackage(
        definePackage({ ...testIdentity, objects: [note], actions: [pin] }, MODULE),
    );
}

test("refuse unknown layout actions", () => {
    // show an action of the package, of the type and of another package
    expect(() => describeActions(["note.pin", "note.archive", "task.complete"])).not.toThrow();

    expect(() => describeActions(["note.pni"])).toThrow(
        "action 'note.pni' of layout 'all' in object 'note' is invalid: the package declares 'note.archive, note.pin'",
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
        within: "space",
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
const List = schema.looseObject({
    /** The objects. */
    items: schema.array(schema.looseObject({ title: schema.string() })),
});

/** The space's main database resource, which applies every installation's tables. */
const MAIN_DATABASE = "database-01996ab0-0000-7000-8000-0000000000e1";

/** The declarations the packages' types refer to. */
const KNOWN = [space, ...Object.values(principal)];

/** List every permission roles may grant on a type's objects, in their space. */
function listedIn(type: ObjectType): PermissionSet {
    return { space: type.grantable.map((name) => type.policy.permission(name)) };
}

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
): Promise<ObjectHandlerClient> {
    return new ObjectHandlerClient({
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
        List.parse(await store.query(caller, type.call("list", type.in(spaceId)))).items.map(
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
