import {
    installation,
    Binding,
    Installation,
    type StackEvaluation,
    type Submission,
    build,
    Build,
    installationRevision,
} from "@destack/stack/object";
import { describedTables, testIdentity } from "@destack/object/test";
import { KNOWN_TYPES } from "@destack/stack/stack";
import type { Environment } from "@destack/environment";
import {
    InstallationDefinition,
    install,
    StackDefinition,
    defineStack,
} from "@destack/stack/declare";
import objectPackage from "@destack/object/package";
import {
    BindingTarget,
    type InstallationVersion,
    role,
    PACKAGE_KIND,
    Package,
    SERVER_EXPORT,
    Status,
    CallError,
} from "@destack/object";
import { STACKS, STRANGER_EMAIL } from "@destack/account/test";
import { Account, account, space } from "@destack/account/object";
import socialPackage from "@destack/social/package";
import { favourite, review } from "@destack/social/object";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { and, defineDatabase, eq, Expression, isNotNull } from "@destack/db";
import { databaseProvider } from "@destack/db/database";
import { BunSqliteDatabaseHost } from "@destack/db/bun";
import { pathToFileURL } from "node:url";
import { implementPackage, ObjectStore } from "@destack/object/server";
import { Plan } from "@destack/resource";
import {
    Digest,
    Identifier,
    type JsonObject,
    present,
    schema,
    type JsonValue,
    Commit,
} from "@destack/schema";
import { type BuildReader, BuildManifest, BuildImage } from "@destack/package/manifest";
import { describeObject, describePackage } from "@destack/object/inspect";
import { type DependencyRelease, PackageVersion, PackageId } from "@destack/package";
import { MemoryBuild } from "@destack/package/test";
import { defineBucket } from "@destack/bucket";
import stackPackage, { STACK_INSTALLATION } from "@destack/stack/package";
import * as object from "@destack/stack/object";
import {
    evaluateStack,
    fixtureOutputs,
    fixtureBuild,
    imageOf,
    readStack,
    TestSpace,
    FIXTURE_BRANCH,
    ids,
    readInstalled,
    ARCHIVE,
    fixtureSource,
    insertInstallation,
} from "../test/index.ts";
import { gauge, meter } from "../test/schema.ts";
import { RequestId, Scope } from "@destack/sync";
import { Simulation } from "@destack/environment/simulation";
import { testSimulationOptions } from "@destack/test/world";
import { fixtureGraph } from "@destack/build/test";
import { defineSetting } from "@destack/setting/declare";
import { describeSetting } from "@destack/setting/inspect";
import settingPackage from "@destack/setting/package";
import { BuildStore } from "@destack/build/store";
import { t } from "@destack/locale";
import registryPackage from "@destack/registry/package";
import { packageObject, repository } from "@destack/registry/object";

/** A database a stack declares for its own use, in addition to the space's main database. */
const archiveDatabase = defineDatabase({ name: "archive", tables: [] });

/** A bucket a stack declares for its installations' files. */
const filesBucket = defineBucket({ name: "files", spec: {} });

/** A stack with an archive database and a files bucket. */
const personal = defineStack({
    types: [],
    databases: { archive: archiveDatabase.provision({ retention: { within: { days: 30 } } }) },
    buckets: { files: filesBucket.provision({ retention: { within: { days: 30 } } }) },
});

/** Submit a build declaring a stack to a space, apply it, and reconcile its installations. */
async function submit(
    fixture: TestSpace,
    store: ObjectStore,
    stack: Installation,
    submission: Omit<Submission, "build" | "stack"> & {
        /** The export, its arguments and the definition the stack's build declares there. */
        readonly stack: Omit<StackEvaluation, "settings" | "routes">;
    },
): Promise<Installation> {
    // record a build of the stack declaring the definition, and submit it for the space to evaluate
    const { export: exported, parameters, definition } = submission.stack;
    const recorded = await fixture.recordStack(exported, definition);
    await store.mutate(store.as(installation), {
        id: RequestId.create(fixture.machine.environment),
        calls: [
            installation.call("update", {
                ...installation.target(stack),
                selection: { kind: "build", build: recorded.build },
                export: exported,
                parameters,
            }),
        ],
    });

    // wait until the machine applies it and the installations it changed
    await fixture.simulation.idle();

    return readStack(store.database);
}

/** Describe a submission of a stack definition from the checkout. */
function submissionOf(definition: JsonObject) {
    return {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: { export: "personal", parameters: {}, definition },
    };
}

/** Evaluate the personal stack. */
function evaluatePersonal(): JsonObject {
    return evaluateStack({ personal }, "personal", {});
}

/** Serve a space and read its store. */
async function serve(fixture: TestSpace) {
    await fixture.serve();

    return await fixture.store();
}

/** The server of gauges in the space. */
const gauges = implementPackage(Package.of(gauge.package, { objects: [gauge] }), {
    objects: [gauge],
});

/** The server of meters in the space. */
const meters = implementPackage(Package.of(meter.package, { objects: [meter] }), {
    objects: [meter],
});

test("apply a stack submission", async () => {
    const fixture = await TestSpace.open();
    const { database } = fixture;

    // register a space without a stack
    const definition = evaluatePersonal();
    const stack = await readStack(database);
    const submission = {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: { export: "personal", parameters: {}, definition },
    };

    // apply the submission and create every declared record once, at a fixed time
    const now = fixture.machine.clock.now();
    const store = await serve(fixture);
    const first = await submit(fixture, store, stack, submission);
    expect([first.appliedRevision?.id, first.conditions["Ready"]?.reason]).toEqual([
        first.targetRevision?.id,
        "Applied",
    ]);
    const databases = await database
        .select({ name: object.database.table.name, manager: object.database.table.managerName })
        .from(object.database.table)
        .orderBy(object.database.table.name);
    expect(databases).toEqual([
        { name: "archive", manager: "archive" },
        { name: "main", manager: null },
    ]);

    // submit the same build again without changes onto the same revision
    const again = await submit(fixture, store, stack, submission);
    expect(again.appliedRevision?.id).toBe(first.appliedRevision?.id);

    // remove a resource from the definition and request its deletion
    const { archive: _archive, ...remaining } = schema.jsonObject().parse(definition["databases"]);
    const removal = {
        ...submission,
        stack: {
            ...submission.stack,
            definition: { ...definition, databases: remaining },
        },
    };
    const waiting = await submit(fixture, store, stack, removal);
    expect([waiting.conditions["Ready"]?.reason, waiting.plan]).toEqual([
        "AwaitingApproval",
        {
            steps: [
                {
                    action: "delete",
                    target: "database/archive",
                    risk: "destructive",
                    detail: "retire",
                },
            ],
        },
    ]);

    // approve the destructive plan and retire the resource
    const digest = await Plan.digest(
        present(waiting.plan, "the waiting plan"),
        fixture.environment.crypto,
    );
    await store.mutate(store.as(installation), {
        id: RequestId.create(fixture.machine.environment),
        calls: [
            installation.call("approve", {
                ...installation.target({ scope: waiting.scope, id: waiting.id }),
                plan: digest,
            }),
        ],
    });
    await fixture.simulation.idle();
    const [retired] = await database
        .select()
        .from(object.database.table)
        .where(eq(object.database.table.name, "archive"));
    expect(present(retired, "the retired database").deletedAt).toBe(now);
});

test("apply a waiting stack", async () => {
    // link a release of notes declaring gauges, which the space serves once its stack installs it on the host
    const described = [
        {
            kind: "object",
            kindPackageId: objectPackage.id,
            name: "gauge",
            description: describeObject(gauge),
        },
    ];
    const notesBuild = await MemoryBuild.of(
        PackageVersion.parse({ id: ids.package, name: "@example/notes", version: "2026.9.0" }),
        described,
        testHost().crypto,
        {
            outputs: fixtureOutputs({}),
            tables: describedTables(described, ids.package, KNOWN_TYPES),
        },
    );

    // hold the provisioning of the stack's archive database, as a provider out of disk does
    let isHeld = true;
    const fixture = await TestSpace.open({
        servers: [gauges],
        builtins: [notesBuild],
        resources: (directory, environment) => {
            const host = new BunSqliteDatabaseHost(pathToFileURL(`${directory}/`), environment);
            const base = databaseProvider(host, object.database);
            const held: typeof base = {
                ...base,
                provision: {
                    isPure: false,
                    provision: async (record) => {
                        if (isHeld) {
                            throw new Error("the disk is full");
                        }

                        return base.provision.provision(record);
                    },
                    destroy: (record) => base.provision.destroy(record),
                },
            };

            return { providers: [held], connectors: [] };
        },
    });
    const { database } = fixture;

    // install notes through the stack, then declare a gauge waiting for the archive database
    const notes = {
        packageId: ids.package,
        version: { kind: "distribution" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "host",
        labels: {},
    };
    const installing = { ...evaluatePersonal(), installations: { notes } };
    const store = await serve(fixture);
    const stack = await submit(fixture, store, await readStack(database), submissionOf(installing));
    const declaring = submissionOf({ ...installing, gauges: { main: {} } });
    const applied = await submit(fixture, store, stack, declaring);
    expect(applied.conditions["Ready"]?.reason).toBe("WaitingForResources");

    // apply it again while it waits without writing
    const position = await database.log.position();
    await fixture.simulation.idle();
    expect(await database.log.position()).toEqual(position);

    // apply the waiting stack once its provider provisions the database
    isHeld = false;
    await fixture.simulation.waitUntil(
        async () => (await readStack(database)).conditions["Ready"]?.reason === "Applied",
    );
    const installed = await database
        .select({
            name: installation.table.name,
            manager: installation.table.managerInstallationId,
        })
        .from(installation.table)
        .where(and(eq(installation.table.scope, ids.space), isNotNull(installation.table.name)))
        .orderBy(installation.table.name);
    const managed = await database.select({ name: gauge.table.managerName }).from(gauge.table);
    const stacked = await readStack(database);
    expect([stacked.conditions["Ready"]?.reason, installed, managed]).toEqual([
        "Applied",
        [
            { name: "notes", manager: stacked.id },
            { name: "stack", manager: null },
        ],
        [{ name: "main" }],
    ]);
});

test("apply a stack's notes installation", async () => {
    const fixture = await TestSpace.open();
    const { database } = fixture;

    // apply a stack declaring notes with two labels
    const store = await serve(fixture);
    const stack = await readStack(database);
    const apply = (labels: Readonly<Record<string, string>>) =>
        submit(fixture, store, stack, {
            version: FIXTURE_BRANCH,
            directory: ".",
            stack: {
                export: "personal",
                parameters: {},
                definition: {
                    ...evaluatePersonal(),
                    installations: { notes: labeledNotes(labels) },
                },
            },
        });
    await apply({ tier: "web", owner: "team" });
    const read = async () => {
        const [row] = await database
            .select()
            .from(installation.table)
            .where(eq(installation.table.name, "notes"));

        return present(row, "the notes installation");
    };
    const before = (await read()).revision;

    // apply the same definition again
    await apply({ tier: "web", owner: "team" });
    const reapplied = [
        (await readStack(database)).conditions["Ready"]?.reason,
        (await read()).revision,
    ];

    // label the installation as another writer, then apply the stack changing one label and dropping the other
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ labels: { ...(await read()).labels, pinned: "yes" } })
                .where(eq(installation.table.name, "notes")),
    );
    await apply({ tier: "app" });
    const labels = (await read()).labels;

    // detach its selection and select the latest release instead
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) => {
        await store.mutate(store.as(installation), {
            id: RequestId.create(fixture.machine.environment),
            calls,
        });
        await fixture.simulation.idle();
    };
    await call(
        installation.call("detach", {
            ...installation.target(await read()),
            fields: ["selection"],
        }),
    );
    await call(
        installation.call("update", {
            ...installation.target(await read()),
            selection: { kind: "channel", channel: "latest" },
        }),
    );
    const detached = await read();

    // attach it, which the stack applies again
    await call(
        installation.call("attach", { ...installation.target(detached), fields: ["selection"] }),
    );
    const returned = await read();

    expect({
        reapplied,
        labels,
        detached: [detached.detachedFields, detached.selection],
        returned: [returned.detachedFields, returned.selection],
    }).toEqual({
        // join the installation's fields, so the declaration compares equal and writes nothing
        reapplied: ["Applied", before],
        // change the stack's label, remove its dropped one, and keep the other writer's
        labels: { tier: "app", pinned: "yes" },
        detached: [["selection"], { kind: "channel", channel: "latest" }],
        returned: [[], { kind: "release", version: "2026.9.0" }],
    });
});

test("run host installations as linked", async () => {
    // link a newer release of the fixture package, as a machine shipping it does
    const linked = await fixtureBuild(ids.package, "2026.10.0", testHost().crypto);
    const fixture = await TestSpace.open({ builtins: [linked] });
    const { database } = fixture;

    // apply a stack declaring the package on the host, following the distribution's release
    const notes = {
        packageId: ids.package,
        version: { kind: "distribution" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "host",
        labels: {},
    };
    const store = await serve(fixture);
    await submit(fixture, store, await readStack(database), {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: {
            export: "personal",
            parameters: {},
            definition: { ...evaluatePersonal(), installations: { notes } },
        },
    });

    // read the release the installation's revision runs
    const [revised] = await database
        .select({ image: object.build.table.image, source: object.build.table.source })
        .from(installation.table)
        .innerJoin(
            object.installationRevision.table,
            eq(object.installationRevision.table.id, installation.table.targetRevisionId),
        )
        .innerJoin(
            object.build.table,
            eq(object.build.table.id, object.installationRevision.table.buildId),
        )
        .where(eq(installation.table.name, "notes"));
    expect(revised).toEqual({
        image: await fixture.machine.resolve(ids.package, "2026.10.0"),
        source: {
            kind: "release",
            package: ids.package,
            version: "2026.10.0",
            image: await fixture.machine.resolve(ids.package, "2026.10.0"),
        },
    });
});

test("revise host installations on restart", async () => {
    // apply a stack declaring the package on the host while the machine links 2026.10.0
    const first = await fixtureBuild(ids.package, "2026.10.0", testHost().crypto);
    const fixture = await TestSpace.open({ builtins: [first] });
    const { database } = fixture;
    const notes = {
        packageId: ids.package,
        version: { kind: "distribution" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "host",
        labels: {},
    };
    const store = await serve(fixture);
    await submit(fixture, store, await readStack(database), {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: {
            export: "personal",
            parameters: {},
            definition: { ...evaluatePersonal(), installations: { notes } },
        },
    });

    // restart the machine linking 2026.10.1, and open the installed set as a start does
    const next = await fixtureBuild(ids.package, "2026.10.1", testHost().crypto);
    await fixture.link(next);
    const [older, newer] = [
        await imageOf(first, testHost().crypto),
        await imageOf(next, testHost().crypto),
    ];
    const revised = async () =>
        (
            await database
                .select({ image: object.build.table.image })
                .from(installation.table)
                .innerJoin(
                    object.installationRevision.table,
                    eq(object.installationRevision.table.id, installation.table.targetRevisionId),
                )
                .innerJoin(
                    object.build.table,
                    eq(object.build.table.id, object.installationRevision.table.buildId),
                )
                .where(eq(installation.table.name, "notes"))
        )[0]?.image;
    const recorded = await revised();
    const opened = (await fixture.installed()).find(
        (entry) => entry.installation.name === "notes",
    )?.image;

    // restart the machine to revise onto the linked release
    await fixture.restart({});
    await fixture.simulation.idle();
    expect({ recorded, opened, moved: await revised() }).toEqual({
        recorded: older,
        opened: newer,
        moved: newer,
    });
});

test("hold an unprovided host installation", async () => {
    // declare the package on the host at a release, which only the distribution's release may be
    const fixture = await TestSpace.open();
    const { database } = fixture;
    const notes = {
        packageId: ids.package,
        version: { kind: "distribution" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "host",
        labels: {},
    };
    const pinned = InstallationDefinition.safeParse({
        ...notes,
        version: { kind: "release", version: "2026.9.0" },
    });

    // apply a stack following the distribution's release of a package this machine provides none of
    const store = await serve(fixture);
    await submit(fixture, store, await readStack(database), {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: {
            export: "personal",
            parameters: {},
            definition: { ...evaluatePersonal(), installations: { notes } },
        },
    });

    // read the stack's condition and the installation's deployments, holding it with none
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "TARGET_BLOCKED",
            `cannot follow the distribution's release of '${ids.package}': not provided by this machine`,
        ],
    ]);
    const [installed] = await database
        .select({ id: installation.table.id, conditions: installation.table.conditions })
        .from(installation.table)
        .where(eq(installation.table.name, "notes"));
    const found = present(installed, "the notes installation");
    const deployments = await database
        .select({ id: object.deployment.table.id })
        .from(object.deployment.table)
        .where(eq(object.deployment.table.installationId, found.id));
    expect({
        pinned: pinned.error?.issues.map((issue) => issue.message),
        sandboxed: InstallationDefinition.safeParse({ ...notes, isolation: "sandbox" }).success,
        synced: found.conditions["Synced"]?.message,
        deployments,
    }).toEqual({
        pinned: ["a host installation runs the distribution's release"],
        sandboxed: true,
        synced: `@destack/stack TARGET_BLOCKED: cannot follow the distribution's release of '${ids.package}': not provided by this machine`,
        deployments: [],
    });
});

test("replace an owned bucket binding", async () => {
    const fixture = await TestSpace.open();
    const { database } = fixture;

    // administer a space with a stack that declares a role and installs notes, whose deploy owns a bucket for its files
    const notes = {
        packageId: ids.package,
        version: { kind: "release", version: "2026.9.2" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "sandbox",
        labels: {},
    };
    const stack = await readStack(database);
    const submission = {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: {
            export: "personal",
            parameters: {},
            definition: {
                ...evaluatePersonal(),
                roles: { reader: { description: "Read", permissions: [] } },
                installations: { notes },
            },
        },
    };
    const store = await serve(fixture);
    await submit(fixture, store, stack, submission);

    // bind the declaration in the stack to replace the owned binding and release its bucket
    const bindings = {
        [ids.package]: { files: { target: { type: "bucket", name: "files" } } },
    };
    await submit(fixture, store, stack, {
        ...submission,
        stack: {
            ...submission.stack,
            definition: {
                ...submission.stack.definition,
                installations: { notes: { ...notes, bindings } },
            },
        },
    });
    await fixture.simulation.idle();
    const [files] = await database
        .select()
        .from(object.bucket.table)
        .where(eq(object.bucket.table.name, "files"));
    const released = await database
        .select({ name: object.bucket.table.name })
        .from(object.bucket.table)
        .where(isNotNull(object.bucket.table.deletedAt));
    const [named] = await database
        .select({ id: installation.table.id, scope: installation.table.scope })
        .from(installation.table)
        .where(eq(installation.table.name, "notes"));
    const installed = present(named, "the notes installation");
    const bound = (
        await Binding.targeted(
            database.snapshot(),
            schema.identifier("space").parse(installed.scope),
            installed.id,
        )
    ).map((entry) => ({ name: entry.name, target: entry.target }));
    // bind the installation itself, which the stack's binding selects for it
    expect({ bound, released }).toEqual({
        bound: [{ name: "files", target: present(files, "the files bucket").id }],
        released: [{ name: "notes.files" }],
    });
});

test("bind across spaces by name", async () => {
    const fixture = await TestSpace.open();
    const stack = await readStack(fixture.database);
    const store = await serve(fixture);

    // submit notes with its tasks dependency bound to an installation of another space
    const example = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-00000000003a");
    const board = "board";
    const applied = async (target: JsonValue, version?: number) => {
        const tasks = { target, ...(version === undefined ? {} : { version }) };
        const notes = {
            packageId: ids.package,
            version: { kind: "release", version: "2026.9.3" },
            status: "enabled",
            name: "notes",
            bindings: { [ids.package]: { tasks } },
            compute: {},
            capabilities: [],
            directories: [],
            isolation: "sandbox",
            labels: {},
        };

        return await submit(fixture, store, stack, {
            version: FIXTURE_BRANCH,
            directory: ".",
            stack: {
                export: "personal",
                parameters: {},
                definition: { ...evaluatePersonal(), installations: { notes } },
            },
        });
    };
    const bound = progressOf(
        await applied({ type: "installation", name: board, spaceId: example }),
    );
    const revisions = await fixture.database.select().from(object.installationRevision.table);
    const rows = revisions.flatMap((revision) =>
        revision.bindings.map((entry) => ({
            name: entry.name,
            target: entry.target,
            targetSpaceId: entry.targetSpaceId,
        })),
    );

    // keep the binding with the other space and block pinning or rebinding it
    expect({
        bound,
        rows,
        pinned: await applied({ type: "installation", name: board, spaceId: example }, 2).then(() =>
            fixture.takeRefusals(),
        ),
        database: BindingTarget.safeParse({
            type: "database",
            name: board,
            spaceId: example,
        }).error?.issues.map((issue) => [issue.code, issue.message]),
    }).toEqual({
        bound: ["current", "every declaration applied"],
        rows: [{ name: "tasks", target: board, targetSpaceId: example }],
        pinned: [
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                `binding of '${board}' is invalid: must select an installation of another space by name, without a version`,
            ],
        ],
        database: [["unrecognized_keys", 'Unrecognized key: "spaceId"']],
    });
});

test("block cross-space identifiers", async () => {
    const fixture = await TestSpace.open();
    const { database } = fixture;

    // register the space and a role in another space of the account
    const now = fixture.machine.clock.now();
    const other = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-00000000000a");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: other,
                scope: ids.account,
                name: "shared",
                stack: STACKS.space,
                createdAt: now,
                updatedAt: now,
            }),
    );
    const foreign = schema.identifier("role").parse("role-01996ab0-0000-7000-8000-00000000000b");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(role.table).values({
                id: foreign,
                scope: other,
                name: "editor",
                description: "Edit",
                createdAt: now,
                updatedAt: now,
            }),
    );
    const stack = await readStack(database);
    const store = await serve(fixture);

    // submit a stack binding the foreign role and one relating a foreign installation
    const blocked = async (grant: JsonValue) => {
        await submit(fixture, store, stack, {
            version: FIXTURE_BRANCH,
            directory: ".",
            stack: {
                export: "personal",
                parameters: {},
                definition: {
                    roles: { reader: { description: "Read", permissions: [] } },
                    relationships: { grant },
                },
            },
        });

        return fixture.takeRefusals();
    };
    const installationId = "installation-01996ab0-0000-7000-8000-00000000000c";
    const user = "user-01996ab0-0000-7000-8000-00000000000d";
    expect([
        await blocked({ subject: { id: user }, role: { id: foreign } }),
        await blocked({ subject: { id: installationId }, role: "reader" }),
    ]).toEqual([
        [["BAD_REQUEST", "DECLARATION_INVALID", `role '${foreign}' is invalid: unknown`]],
        [
            [
                "BAD_REQUEST",
                "DECLARATION_INVALID",
                `installation '${installationId}' is invalid: unknown`,
            ],
        ],
    ]);
});

test("install and declare in one plan", async () => {
    const fixture = await TestSpace.open({ servers: [meters] });
    const { database } = fixture;

    // release notes declaring meters, and require approval of every plan in the space
    const described = [
        {
            kind: "object",
            kindPackageId: objectPackage.id,
            name: "meter",
            description: describeObject(meter),
        },
    ];
    const notesBuild = await MemoryBuild.of(
        PackageVersion.parse({ id: ids.package, name: "@example/notes", version: "2027.1.0" }),
        described,
        fixture.environment.crypto,
        {
            outputs: fixtureOutputs({}),
            tables: describedTables(described, ids.package, KNOWN_TYPES),
        },
    );
    await fixture.publish(notesBuild);
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(space.table)
                .set({ approval: "safe" })
                .where(eq(space.table.id, ids.space)),
    );

    // submit a stack installing notes and declaring a meter
    const notes = {
        packageId: ids.package,
        version: { kind: "release", version: "2027.1.0" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "sandbox",
        labels: {},
    };
    const definition = { installations: { notes }, meters: { main: {} } };
    const stack = await readStack(database);
    const store = await serve(fixture);
    const recorded = await fixture.recordStack("personal", definition);
    await store.mutate(store.as(installation), {
        id: RequestId.create(fixture.machine.environment),
        calls: [
            installation.call("update", {
                ...installation.target(stack),
                selection: { kind: "build", build: recorded.build },
                export: "personal",
                parameters: {},
            }),
        ],
    });

    // plan installing notes and declaring the meter as one plan waiting for approval
    await fixture.simulation.idle();
    const waiting = await readStack(database);
    expect([waiting.conditions["Ready"]?.reason, waiting.plan]).toEqual([
        "AwaitingApproval",
        {
            steps: [
                { action: "create", target: "installation/notes", risk: "safe", detail: "declare" },
                { action: "create", target: "meter/main", risk: "safe", detail: "declare" },
            ],
            deferred: "meters wait for the store to serve their types",
        },
    ]);

    // approve it, and install notes while the meter waits for the store to serve meters
    const digest = await Plan.digest(
        present(waiting.plan, "the waiting plan"),
        fixture.environment.crypto,
    );
    await store.mutate(store.as(installation), {
        id: RequestId.create(fixture.machine.environment),
        calls: [
            installation.call("approve", {
                ...installation.target({ scope: waiting.scope, id: waiting.id }),
                plan: digest,
            }),
        ],
    });
    await fixture.simulation.idle();
    const installed = await readStack(database);
    expect(installed.conditions["Ready"]?.message).toBe(
        "meters wait for the store to serve their types",
    );

    // approve the plan creating the meters' table, which notes waits on
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const target = { scope: ids.space, id: installed.id };
    const migrating = await owner.installation.plan(target);
    await owner.installation.approve({
        ...target,
        plan: migrating.digest,
    });
    await fixture.simulation.idle();
    expect(migrating.plan.steps.map((step) => step.target)).toEqual([
        "database/main/table/example__notes__meter",
        "database/main/table/example__notes__meter/dependent/destack__access__relationship",
    ]);

    // link notes and restart the machine
    const image = await fixture.machine.resolve(ids.package, "2027.1.0");
    fixture.machine.link({ package: BuildManifest.package(notesBuild.manifest), image });
    await fixture.restart({});
    await fixture.simulation.idle();
    const applied = await readStack(database);
    const declared = await database.select({ name: meter.table.managerName }).from(meter.table);
    expect([applied.conditions["Ready"]?.reason, applied.appliedRevision?.id, declared]).toEqual([
        "Applied",
        applied.targetRevision?.id,
        [{ name: "main" }],
    ]);
});

test("declare installations from the document", async () => {
    // publish an installable dependency and a library, and two installable packages depending on them
    const world = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: Date.UTC(2026, 9, 1),
    }).environment("test");
    const vault = await fixtureRelease("@example/vault", "2026.10.0", true, [], world);
    const library = await fixtureRelease("@example/library", "2026.10.0", false, [], world);
    const notes = await fixtureRelease(
        "@example/notes",
        "2026.10.0",
        true,
        [vault, library],
        world,
    );
    const pages = await fixtureRelease("@example/pages", "2026.10.0", true, [vault], world);

    // declare notes alone, then notes beside pages, whose build the stack's image lacks
    const declare = async (installed: readonly FixtureRelease[]) =>
        StackDefinition.of(
            await installingStack(installed, world),
            Object.values(entriesOf([vault, library, notes])),
            "space",
            {
                selection: { kind: "release", version: "2026.10.0" },
                distribution: new Set(),
                settings: {},
                routes: {},
            },
        );
    const alone = StackDefinition.collections(await declare([notes]));
    const outside = await refusal(declare([notes, pages]));

    // keep notes alone, leaving its vault for the space to resolve, and refuse pages
    expect([Object.keys(alone.installations), outside]).toEqual([
        ["notes"],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "installation 'pages' of 'space' is invalid: missing version pin and image build, so add the package to the stack's dependencies or pin a version",
        ],
    ]);
});

test("respect installation pins", async () => {
    // publish notes depending on an installable vault, and pages the stack's image lacks, both following their latest tag
    const world = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: Date.UTC(2026, 9, 1),
    }).environment("test");
    const vault = await fixtureRelease("@example/vault", "2026.10.0", true, [], world);
    const notes = await fixtureRelease("@example/notes", "2026.10.0", true, [vault], world);
    const pages = await fixtureRelease("@example/pages", "2026.10.0", true, [], world);
    const latest = { kind: "channel", channel: "latest" } as const;
    const stack = await installingStack([notes, vault, pages], world, {
        notes: latest,
        pages: latest,
    });

    // run the latest of notes and pages, which resolve through the registry, and vault at the release the stack's image has
    const { installations } = StackDefinition.collections(
        await StackDefinition.of(stack, Object.values(entriesOf([vault, notes])), "space", {
            selection: { kind: "release", version: "2026.10.0" },
            distribution: new Set(),
            settings: {},
            routes: {},
        }),
    );
    expect([
        installations["notes"]?.version,
        installations["pages"]?.version,
        installations["vault"]?.version,
    ]).toEqual([latest, latest, { kind: "release", version: "2026.10.0" }]);
});

/** A fixture release of a package, with its build. */
interface FixtureRelease {
    /** The registry format. */
    readonly kind: "destack";
    /** The released package. */
    readonly package: PackageVersion;
    /** The digest of its manifest. */
    readonly manifest: Digest;
    /** Its build. */
    readonly build: BuildReader;
}

/** Publish a fixture release of a new package or a given one, with the releases it depends on. */
async function fixtureRelease(
    name: string,
    version: string,
    isInstallable: boolean,
    dependencies: readonly FixtureRelease[],
    environment: Environment,
    id: string = Identifier.create("package", environment),
): Promise<FixtureRelease> {
    // describe the package as installable, serving a type stored in a space, else as a library
    const owner = PackageVersion.parse({ id, name, version });
    const declared = isInstallable
        ? [
              {
                  ...PACKAGE_KIND.identity,
                  name: "default",
                  description: describePackage({
                      ...Package.of(owner, { objects: [] }),
                      ...testIdentity,
                  }),
              },
              {
                  kind: "object",
                  kindPackageId: objectPackage.id,
                  name: "meter",
                  description: describeObject(meter),
              },
          ]
        : [];
    const outputs = fixtureOutputs({
        server: {
            runtime: "bun",
            emit: true,
            workloads: {},
            views: {},
            exports: isInstallable
                ? { [SERVER_EXPORT]: { path: "server/index.js", imports: [] } }
                : {},
        },
    });
    const memoryBuild = await MemoryBuild.of(owner, declared, environment.crypto, {
        requires: requirementsOf(dependencies),
        outputs,
    });
    const manifest = await Digest.of(
        new TextEncoder().encode(`${name}@${version}`),
        environment.crypto,
    );

    return { kind: "destack" as const, package: owner, manifest, build: memoryBuild };
}

/** Build a stack installing some releases, resolving them, some following their latest by name. */
function installingStack(
    installed: readonly FixtureRelease[],
    environment: Environment,
    followed: Readonly<Record<string, InstallationVersion>> = {},
): Promise<BuildReader> {
    // declare the stack's package and an installation of each release
    const owner = PackageVersion.parse({
        id: Identifier.create("package", environment),
        name: "@example/stack",
        version: "2026.10.0",
    });
    const installations = Object.fromEntries(
        installed.map((each) => {
            const name = each.package.name.slice(each.package.name.lastIndexOf("/") + 1);
            const version = followed[name];
            const options = version === undefined ? {} : { version };

            return [name, install({ ...each.package, resources: {}, secrets: {} }, {}, options)];
        }),
    );

    return MemoryBuild.of(
        owner,
        [
            {
                kind: "stack",
                kindPackageId: stackPackage.id,
                name: "space",
                description: { installations },
            },
        ],
        environment.crypto,
        { requires: requirementsOf(installed) },
    );
}

/** Require releases at their versions, by package name. */
function requirementsOf(released: readonly FixtureRelease[]): Record<string, string> {
    return Object.fromEntries(released.map((each) => [each.package.name, each.package.version]));
}

/** Read releases as an image's entries, by package name. */
function entriesOf(released: readonly FixtureRelease[]): Record<string, DependencyRelease> {
    return Object.fromEntries(
        released.map(({ kind, package: dependency, manifest }) => [
            dependency.name,
            { kind, package: dependency, manifest },
        ]),
    );
}

test("refuse account declarations outside home", async () => {
    // apply a role declared in the account from an ordinary space of it
    const fixture = await TestSpace.open();
    const submitted = await fixture.submit([], {
        roles: { reviewer: { description: "Review notes", permissions: [], scope: "enclosing" } },
    });

    // refuse the document at its plan, before writing anything
    expect(submitted).toEqual([
        "BAD_REQUEST",
        "DECLARATION_INVALID",
        "role 'reviewer' is invalid: declared in the enclosing scope, which only its home's stack declares into",
    ]);
});

/** Declare the notes installation with some labels. */
function labeledNotes(labels: Readonly<Record<string, string>>) {
    return {
        packageId: ids.package,
        version: { kind: "release", version: "2026.9.0" },
        status: "enabled",
        name: "notes",
        bindings: {},
        compute: {},
        capabilities: [],
        directories: [],
        isolation: "sandbox",
        labels,
    };
}

/** Read how far a stack is, with what it reports. */
function progressOf(submitted: Installation) {
    return [Status.progress(submitted), Status.message(submitted)];
}

/** A space whose stack this machine has not applied yet. */
const UNAPPLIED_SPACE = "space-01996ab0-0000-7000-8000-0000000000f4";

/** A second package built from the notes checkout, implementing notes' package beside it. */
const OTHER_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f5");

/** The commit the stack's builds come from. */
const source = fixtureSource();

/** Pin an installation to a running build of its own, which deploys nothing until submitted. */
async function unbuilt(fixture: TestSpace) {
    // record a running build of a new commit, with no compile
    const id = Identifier.create("build", fixture.environment);
    const digits = id.slice(id.indexOf("-") + 1).replaceAll("-", "");
    const pending = { ...source, commit: Commit.parse(digits.padStart(40, "0")) };
    const now = fixture.machine.clock.now();
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values({
                id,
                scope: ids.space,
                source: pending,
                key: Build.key({
                    source: pending,
                    outputs: null,
                    version: null,
                    destack: import.meta.destack.package.version,
                }),
                commit: pending.commit,
                runnerScope: Scope.universe.id,
                runnerId: fixture.machine.id,
                outputs: ["bun"],
                state: "running",
                startedAt: now,
                createdAt: now,
                updatedAt: now,
            }),
    );

    return { selection: { kind: "build", build: id } } as const;
}

/** Follow a release of the fixture package by its version, at the forge of a space's world. */
async function release(fixture: TestSpace, version: string) {
    await fixture.releaseRow(ids.package, version);

    return { selection: { kind: "release", version } } as const;
}

/** Deploy an installation at a build of the space, as the space's owner. */
function deployBuild(
    fixture: TestSpace,
    id: Identifier<"installation">,
    built: { readonly build: Identifier<"build"> },
) {
    return fixture.as(fixture.owner.subject).client(stackPackage).installation.reconcile({
        scope: ids.space,
        id,
        build: built.build,
    });
}

/** Follow another row with an installation, as the space's owner. */
async function refollow(
    fixture: TestSpace,
    id: Identifier<"installation">,
    target: { readonly selection: InstallationVersion },
    stack: { readonly export?: string; readonly parameters?: JsonObject } = {},
) {
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const current = await installer.installation.get({ scope: ids.space, id });

    return installer.installation.update({
        scope: ids.space,
        id,
        revision: current.revision,
        ...target,
        ...stack,
    });
}

/** Follow a build of the personal stack with the space's stack installation, as its owner. */
function followStack(
    fixture: TestSpace,
    id: Identifier<"installation">,
    built: { readonly build: Identifier<"build"> },
) {
    const selection = { kind: "build", build: built.build } as const;

    return refollow(fixture, id, { selection }, { export: "personal", parameters: {} });
}

/** Read the version of the build the space runs for the fixture's package. */
async function runningVersion(fixture: TestSpace): Promise<string | undefined> {
    const running = await fixture.space;
    const reader = await running.reader(
        fixture.database.snapshot(),
        ids.space,
        ids.package,
        undefined,
    );

    return reader?.manifest.package.version;
}

test("apply a submitted build", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);

    // follow a checkout with the stack installation the space's birth gave it
    const stack = await readStack(fixture.database);
    const definition = {
        roles: { reviewer: { description: "Review notes", permissions: [] } },
        installations: {
            notes: {
                packageId: ids.package,
                version: { kind: "release", version: "2026.9.0" },
                status: "enabled",
                name: "notes",
                bindings: {},
                compute: {},
                capabilities: [],
                directories: [],
                isolation: "sandbox",
                labels: {},
            },
        },
    };

    // submit a build of the stack declaring it, which the space evaluates, and have the stack controller apply its safe plan without approval
    await followStack(fixture, stack.id, await fixture.recordStack("personal", definition));
    await fixture.simulation.idle();
    const applied = await readInstalled(fixture.database, stack.id);
    expect([applied.appliedRevision?.id === null, applied.conditions["Ready"]?.reason]).toEqual([
        false,
        "Applied",
    ]);
    expect(await owner.installation.plan({ scope: ids.space, id: stack.id })).toEqual({
        plan: { steps: [] },
        digest: await Plan.digest({ steps: [] }, fixture.environment.crypto),
        approval: null,
    });

    // apply the notes installation, then open a view its applied revision declares and refuse one it does not
    const listed = await Installation.find(fixture.database, ids.space, "notes", "launchable");
    const notes = present(listed, "the notes installation");
    await fixture.simulation.idle();
    const revised = await readInstalled(fixture.database, notes.id);
    expect(revised.conditions["Ready"]?.reason).toBe("Deployed");
    expect(
        await owner.installation.open({
            scope: ids.space,
            id: notes.id,
            view: "home",
            path: "/",
        }),
    ).toEqual({
        installationId: notes.id,
        revisionId: revised.targetRevision?.id,
        image: await fixture.machine.resolve(ids.package, "2026.9.0"),
        view: "home",
        description: {
            entrypoint: "view.js",
            stylesheets: [],
            sandbox: {},
            presents: [{ packageId: ids.package, type: "note", priority: "option" }],
            opens: [],
            categories: [],
            links: [],
            audience: "person",
            packages: [],
            render: { mode: "client" },
        },
        path: "/",
        package: "@example/notes",
        permissions: [],
        home: fixture.owner.home,
    });
    expect(
        await refusal(
            owner.installation.open({
                scope: ids.space,
                id: notes.id,
                view: "settings",
                path: "/",
            }),
        ),
    ).toEqual(["NOT_FOUND", "VIEW_NOT_FOUND", "view 'settings' of 'notes' not found"]);
});

test("apply an earlier build again", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const stack = await readStack(fixture.database);

    // submit a build declaring one role and one declaring both
    const submitRole = async (name: string) => {
        const definition = {
            roles: { [name]: { description: name, permissions: [] } },
        };
        await followStack(fixture, stack.id, await fixture.recordStack("personal", definition));

        // apply the revision, approving the plan it waits on first
        await fixture.simulation.idle();
        const read = () => readInstalled(fixture.database, stack.id);
        const isWaiting = (await read()).plan !== null;
        if (isWaiting) {
            const { digest } = await owner.installation.plan({
                scope: ids.space,
                id: stack.id,
            });
            await owner.installation.approve({
                scope: ids.space,
                id: stack.id,
                plan: digest,
            });
            await fixture.simulation.idle();
        }

        return { revision: (await read()).targetRevision?.id, isWaiting };
    };
    const first = await submitRole("reviewer");
    const second = await submitRole("guest");
    const third = await submitRole("reviewer");

    // apply the first build's revision once more, each submission after the first waiting on its plan
    const applied = await readInstalled(fixture.database, stack.id);
    expect([
        [first.isWaiting, second.isWaiting, third.isWaiting],
        applied.targetRevision?.id,
        applied.appliedRevision?.id,
        applied.conditions["Ready"]?.reason,
    ]).toEqual([[false, true, true], first.revision, first.revision, "Applied"]);
});

test("install from a checkout", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });

    // submit the checkout's build, apply it, and open the view it mounts
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    const recorded = await fixture.recordBuild(reader, await fixtureGraph(reader));
    await deployBuild(fixture, notes.id, recorded);
    await fixture.simulation.idle();
    const installed = await readInstalled(fixture.database, notes.id);
    expect(
        await owner.installation.open({
            scope: ids.space,
            id: notes.id,
            view: "home",
            path: "/",
        }),
    ).toEqual({
        installationId: notes.id,
        revisionId: installed.targetRevision?.id,
        image: await BuildImage.digest(
            BuildImage.of(await BuildStore.digest(reader.manifest, fixture.environment.crypto)),
            fixture.environment.crypto,
        ),
        view: "home",
        description: {
            entrypoint: "view.js",
            stylesheets: [],
            sandbox: {},
            presents: [{ packageId: ids.package, type: "note", priority: "option" }],
            opens: [],
            categories: [],
            links: [],
            audience: "person",
            packages: [],
            render: { mode: "client" },
        },
        path: "/",
        package: "@example/notes",
        permissions: [],
        home: fixture.owner.home,
    });
    const declared = await owner.declaration.findMany({ scope: recorded.build });
    const sorted = declared.toSorted((left, right) => left.moniker.localeCompare(right.moniker));
    expect(sorted.map(({ kind, name, description }) => [kind, name, description])).toEqual([
        ["action", "archive", ARCHIVE],
        ["relation", "editor", {}],
    ]);
});

test("refuse unfinished builds", async () => {
    // record a running build of the checkout
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const now = fixture.machine.clock.now();
    const running = schema.identifier("build").parse("build-01996ab0-0000-7000-8000-0000000000b1");
    const missing = schema.identifier("build").parse("build-01996ab0-0000-7000-8000-0000000000b2");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values({
                id: running,
                scope: ids.space,
                source: { ...source },
                key: Build.key({
                    source,
                    outputs: null,
                    version: null,
                    destack: import.meta.destack.package.version,
                }),
                commit: source.commit,
                runnerScope: Scope.universe.id,
                runnerId: fixture.machine.id,
                outputs: ["bun"],
                state: "running",
                startedAt: now,
                createdAt: now,
                updatedAt: now,
            }),
    );

    // refuse the running build and a build of no row
    const submitRole = (id: typeof running) =>
        Promise.resolve(
            owner.installation.reconcile({
                scope: ids.space,
                id: notes.id,
                build: id,
            }),
        ).catch((error: unknown) => error);
    expect([await submitRole(running), await submitRole(missing)]).toEqual([
        new CallError("SERVICE_UNAVAILABLE", {
            reason: "BUILD_UNAVAILABLE",
            domain: "@destack/stack",
            defined: true,
            message: `build '${running}' is unavailable: 'running'`,
        }),
        new CallError("NOT_FOUND", {
            reason: "BUILD_NOT_FOUND",
            domain: "@destack/stack",
            defined: true,
            message: `build '${missing}' not found`,
        }),
    ]);
});

test("wait for upgrade approval", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await release(fixture, "2026.9.0")),
        name: "notes",
    });
    const submitRole = async (version: string) =>
        refollow(fixture, notes.id, await release(fixture, version));
    const read = () => readInstalled(fixture.database, notes.id);
    await fixture.simulation.idle();

    // apply the first release and wait on the upgrade to the last
    const deploy = async () => {
        // record the targets bound, then deploy once the space serves the bound revision
        await fixture.simulation.idle();
    };
    await submitRole("2026.9.0");
    await deploy();
    const deployed = (await read()).conditions["Ready"]?.reason;
    await submitRole("2026.11.0");
    await deploy();
    expect([deployed, (await read()).conditions["Ready"]?.reason]).toEqual([
        "Deployed",
        "AwaitingApproval",
    ]);
    const { plan: waiting, digest } = await owner.installation.plan({
        scope: ids.space,
        id: notes.id,
    });
    expect([waiting, digest]).toEqual([
        {
            steps: [
                {
                    action: "create",
                    target: "installation/notes/release/2026.11.0/procedure/count",
                    risk: "safe",
                    detail: "add procedure",
                },
                {
                    action: "delete",
                    target: "installation/notes/release/2026.11.0/relation/editor",
                    risk: "backward-incompatible",
                    detail: "remove relation: earlier releases still serve it",
                },
            ],
        },
        // name the digest of exactly these steps
        await Plan.digest(waiting, fixture.environment.crypto),
    ]);

    // refuse another digest and deploy the approved release
    const approve = (plan: string) =>
        owner.installation.approve({
            scope: ids.space,
            id: notes.id,
            plan,
        });
    const other = Digest.parse("0".repeat(64));
    const refused = await refusal(approve(other));
    const approved = await approve(digest);
    await deploy();
    const applied = await read();
    expect([
        refused,
        approved.id,
        applied.appliedRevision?.id === applied.targetRevision?.id,
        applied.plan,
    ]).toEqual([
        [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot approve plan '${other}': plan '${digest}' is waiting for approval`,
        ],
        notes.id,
        true,
        null,
    ]);
});

test("refuse another package's build", async () => {
    // record a checkout build of a fork's package the installation does not install
    const fixture = await TestSpace.open();
    const fork = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f0");
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await release(fixture, "2026.9.0")),
        name: "notes",
    });
    const follow = async (version: string) =>
        refollow(fixture, notes.id, await release(fixture, version));
    const read = () => readInstalled(fixture.database, notes.id);

    // refuse the fork's build at once
    const deploy = async () => {
        // record the targets bound, then deploy once the space serves the bound revision
        await fixture.simulation.idle();
    };
    await deploy();
    const deployed = (await read()).conditions["Ready"]?.reason;
    const forked = await fixtureBuild(fork, "2026.9.0", fixture.environment.crypto);
    const refused = await refusal(
        deployBuild(fixture, notes.id, await fixture.recordBuild(forked)),
    );

    // deploy a later release declaring the same, then roll back to the first, each without a plan
    await follow("2026.10.0");
    await deploy();
    const upgraded = await read();
    await follow("2026.9.0");
    await deploy();
    const rolledBack = await read();
    expect([
        deployed,
        refused,
        [upgraded.conditions["Ready"]?.reason, upgraded.plan],
        [rolledBack.conditions["Ready"]?.reason, rolledBack.plan],
    ]).toEqual([
        "Deployed",
        [
            "BAD_REQUEST",
            "PACKAGE_INVALID",
            "build is invalid: of '@example/notes', which 'notes' does not install",
        ],
        ["Deployed", null],
        ["Deployed", null],
    ]);
});

test("follow packages' latest releases", async () => {
    // call the registry, which this space serves no installation of, once the space settled
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const registry = fixture.as(fixture.owner.subject).client(registryPackage);
    const callRegistry = () => refusal(registry.package.findMany({ scope: ids.space }));
    const settled = await callRegistry();

    // install the published package at its latest release, and a package nobody published
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const unclaimed = PackageId.parse(Identifier.create("package", fixture.machine.environment));
    const createInstallation = (packageId: PackageId, name: string) =>
        installer.installation.create({
            scope: ids.space,
            packageId,
            selection: { kind: "channel", channel: "latest" },
            name,
        });
    await createInstallation(ids.package, "notes");
    const unpublished = await createInstallation(unclaimed, "unclaimed");
    await fixture.simulation.idle();
    const before = await runningVersion(fixture);
    const waitingRegistry = await callRegistry();

    // publish a newer release and make it public, which the installation follows on its own
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.visibility(ids.package, "public");
    await fixture.simulation.idle();
    const published = async () => {
        const row = await fixture.universe.universe.store.database
            .snapshot()
            .read(packageObject.table)
            .findFirst({ where: { id: ids.package } });

        return row === undefined ? undefined : [row["name"], row["visibility"]];
    };
    const shown = await published();
    const after = await runningVersion(fixture);

    // make it unlisted again, which withdraws it
    await fixture.visibility(ids.package, "unlisted");
    await fixture.simulation.idle();

    // expect the unpublished package waiting for its first release, its pages refused at once, and the newer release run once updated
    const waiting = (await readInstalled(fixture.database, unpublished.id)).conditions["Ready"];
    const served = { spaceId: ids.space, installation: "unclaimed" };
    const named = `installation serving package '${registryPackage.id}'`;
    expect({
        settled,
        waitingRegistry,
        waiting: [waiting?.status, waiting?.reason],
        refused: await refusal(Installation.requireServed(fixture.database, served)),
        before,
        after,
        shown,
        withdrawn: await published(),
    }).toEqual({
        // answer not found in the settled space, and unavailable while an installation waits
        settled: ["NOT_FOUND", "INSTALLATION_NOT_FOUND", `${named} in this space not found`],
        waitingRegistry: [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            `${named} is unavailable: this space does not serve it yet`,
        ],
        waiting: ["false", "WaitingForChannel"],
        refused: [
            "SERVICE_UNAVAILABLE",
            "RELEASE_UNAVAILABLE",
            "installation 'unclaimed' is unavailable: waiting for a release on channel 'latest'",
        ],
        before: "2026.12.0",
        after: "2027.1.0",
        // publish the public package's name and visibility, then withdraw it once unlisted
        shown: ["notes", "public"],
        withdrawn: undefined,
    });
});

test("wait for a declared package's first release", async () => {
    // declare notes of a package nobody published yet, following its latest release
    const fixture = await TestSpace.open();
    const { database } = fixture;
    const store = await serve(fixture);
    const later = PackageId.parse(Identifier.create("package", fixture.machine.environment));
    await submit(fixture, store, await readStack(database), {
        version: FIXTURE_BRANCH,
        directory: ".",
        stack: {
            export: "personal",
            parameters: {},
            definition: {
                ...evaluatePersonal(),
                installations: {
                    notes: {
                        ...labeledNotes({}),
                        packageId: later,
                        version: { kind: "channel", channel: "latest" },
                    },
                },
            },
        },
    });
    await fixture.simulation.idle();

    // read the build the space serves, and the stack's and the installation's readiness
    const read = async () => {
        const running = await fixture.space;
        const reader = await running.reader(database.snapshot(), ids.space, later, undefined);
        const [notes] = await database
            .select()
            .from(installation.table)
            .where(eq(installation.table.name, "notes"));
        const ready = present(notes, "the notes installation").conditions["Ready"];

        return {
            running: reader?.manifest.package.version,
            stack: (await readStack(database)).conditions["Ready"]?.reason,
            notes: [ready?.status, ready?.reason],
        };
    };
    const waiting = await read();

    // publish its first release and make it public, which the installation follows on its own
    await fixture.publish(
        await fixtureBuild(later, "2027.1.0", fixture.environment.crypto, "@example/later"),
    );
    await fixture.visibility(later, "public");
    await fixture.simulation.idle();

    // expect the stack applied while the installation waits, then the release served once published
    expect({ waiting, published: await read() }).toEqual({
        waiting: { running: undefined, stack: "Applied", notes: ["false", "WaitingForChannel"] },
        published: { running: "2027.1.0", stack: "Applied", notes: ["true", "Deployed"] },
    });
});

test("publish reviews and stars of public packages", async () => {
    // review and star the fixtures' package from its account's home while it is unlisted
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const social = await fixture.homeClient(socialPackage);
    const home = Account.home(ids.account);
    const reviewed = {
        packageId: registryPackage.id,
        type: "package",
        scope: home,
        id: ids.package,
    };
    const created = await social.review.create({
        spaceId: home,
        object: reviewed,
        rating: 4,
        text: "Clear",
    });
    await social.favourite.create({ spaceId: home, object: reviewed });
    await fixture.simulation.idle();
    const published = async () => {
        const universe = fixture.universe.universe.store.database.snapshot();
        const reviews = await universe.read(review.table).findMany({});
        const favourites = await universe.read(favourite.table).findMany({});
        const packages = await universe.read(packageObject.table).findMany({});

        return {
            packages: packages.map((row) => [row["name"], row["visibility"]]),
            reviews: reviews.map((row) => [row["rating"], row["text"]]),
            favourites: favourites.length,
        };
    };
    const held = await published();

    // make the package public, then delete the review
    await fixture.visibility(ids.package, "public");
    await fixture.simulation.idle();
    const shown = await published();

    // read the package with its rating and the reviews at the universe, as someone else
    const stranger = await fixture.universe.signIn(STRANGER_EMAIL);
    const [listed] = await stranger.client(registryPackage).package.findMany({
        scope: Scope.universe.id,
        where: { id: ids.package },
        extras: {
            reviews: Expression.rollup("count", "reviews"),
            rating: Expression.rollup("avg", "reviews", "rating"),
        },
    });
    const read = {
        package: [listed?.["name"], listed?.["reviews"], listed?.["rating"]],
        reviews: (
            await stranger.client(socialPackage).review.findMany({ scope: Scope.universe.id })
        ).map((row) => [row.rating, row.text]),
    };
    await social.review.delete({ spaceId: home, id: created.id });
    await fixture.simulation.idle();
    const deleted = await published();

    // make it unlisted again
    await fixture.visibility(ids.package, "unlisted");
    await fixture.simulation.idle();

    // expect both held while unlisted, shown once public and read with the rating, and withdrawn on delete and unlisting
    expect({ held, shown, read, deleted, withdrawn: await published() }).toEqual({
        held: { packages: [], reviews: [], favourites: 0 },
        shown: { packages: [["notes", "public"]], reviews: [[4, "Clear"]], favourites: 1 },
        read: { package: ["notes", 1, 4], reviews: [[4, "Clear"]] },
        deleted: { packages: [["notes", "public"]], reviews: [], favourites: 1 },
        withdrawn: { packages: [], reviews: [], favourites: 0 },
    });
});

test("run a declared newer release", async () => {
    // declare an installation of the published package at its latest release
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.apply([], {
        installations: {
            notes: {
                packageId: ids.package,
                version: { kind: "channel", channel: "latest" },
                status: "enabled",
                name: "notes",
                bindings: {},
                compute: {},
                capabilities: [],
                directories: [],
                isolation: "sandbox",
                labels: {},
            },
        },
    });
    await fixture.simulation.idle();
    const before = await runningVersion(fixture);

    // publish a newer release, which the installation follows on its latest channel
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.simulation.idle();

    // expect the newer release run though its stack manages the installation
    expect({ before, after: await runningVersion(fixture) }).toEqual({
        before: "2026.12.0",
        after: "2027.1.0",
    });
});

test("open installed builds", async () => {
    // install two packages at different releases, publishing the second's
    const fixture = await TestSpace.open();
    const { database } = fixture;
    const now = fixture.machine.clock.now();
    const follow = async (packageId: PackageId, version: string, suffix: string) => {
        const id = schema
            .identifier("installation")
            .parse(`installation-01996ab0-0000-7000-8000-0000000000${suffix}`);
        const revisionId = schema
            .identifier("installation-revision")
            .parse(`installation-revision-01996ab0-0000-7000-8000-0000000000${suffix}`);
        await insertInstallation(
            database,
            {
                id,
                scope: ids.space,
                packageId,
                name: `notes-${suffix}`,
                selection: { kind: "release", version },
                version: await fixture.releaseRow(packageId, version),
                installer: fixture.owner.subject,
            },
            now,
        );
        const built = await fixture.release(packageId, version);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(installationRevision.table).values({
                    id: revisionId,
                    scope: ids.space,
                    installationId: id,
                    buildId: built.id,
                    dependencies: [],
                    states: {},
                    ...built.recorded,
                    generation: 1,
                    bindings: [],
                    requirements: [],
                    digest: Digest.parse(suffix.repeat(32)),
                    createdAt: now,
                    updatedAt: now,
                }),
        );
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(installation.table)
                    .set({ targetRevisionId: revisionId })
                    .where(eq(installation.table.id, id)),
        );
    };
    const { crypto } = fixture.machine.environment;
    await fixture.publish(
        await fixtureBuild(ids.stackPackage, "2026.10.0", crypto, "@example/stack"),
    );
    await follow(ids.package, "2026.9.0", "e1");
    await follow(ids.stackPackage, "2026.10.0", "e2");

    // open each package's build, and none for a package the space does not install
    const running = await fixture.space;
    const version = (packageId: PackageId) =>
        running.reader(database.snapshot(), ids.space, packageId, undefined).then(
            (reader) => reader?.manifest.package.version,
            (error: unknown) => (error instanceof Error ? error.message : error),
        );
    const absent = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f2");
    expect([
        await version(ids.package),
        await version(ids.stackPackage),
        await version(absent),
    ]).toEqual(["2026.9.0", "2026.10.0", undefined]);
});

test("find a served installation", async () => {
    // install notes from its checkout's build, applied and served as the machine's start serves it
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const recorded = await fixture.recordBuild(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    await fixture.as(fixture.owner.subject).client(stackPackage).installation.reconcile({
        scope: ids.space,
        id: notes.id,
        build: recorded.build,
    });
    await fixture.simulation.idle();

    // read it by its identifier and its name, refuse another name, and answer a space before its first stack pass to wait
    const served = async (spaceId: string, named: string) =>
        refusal(
            Installation.requireServed(database, { spaceId, installation: named }).then(
                ({ id: installationId }) => installationId,
            ),
        );
    const byId = await Installation.requireServed(database, {
        spaceId: ids.space,
        installation: notes.id,
    });
    const byName = await Installation.requireServed(database, {
        spaceId: ids.space,
        installation: "notes",
    });
    expect([
        byId.id,
        byName.id,
        await served(ids.space, "tasks"),
        await served(UNAPPLIED_SPACE, "notes"),
    ]).toEqual([
        notes.id,
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            "installation 'tasks' served by this machine in this space not found",
        ],
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            "installation 'notes' is unavailable: this space does not serve it yet",
        ],
    ]);

    // suspend it and refuse its callers at once, as only enabling it serves it again
    await installer.installation.update({
        scope: ids.space,
        id: notes.id,
        revision: (await readInstalled(database, notes.id)).revision,
        status: "suspended",
    });
    expect(await served(ids.space, "notes")).toEqual([
        "PRECONDITION_FAILED",
        "INSTALLATION_BLOCKED",
        "cannot reach installation 'notes': suspended",
    ]);

    // reset the space's stack to before its first pass, and answer a name it may still create to wait until it applies
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ conditions: {} })
                .where(
                    and(
                        eq(installation.table.scope, ids.space),
                        eq(installation.table.name, STACK_INSTALLATION),
                    ),
                ),
    );
    expect(await served(ids.space, "tasks")).toEqual([
        "SERVICE_UNAVAILABLE",
        "INSTALLATION_UNAVAILABLE",
        "installation 'tasks' is unavailable: this space does not serve it yet",
    ]);
});

test("hold requests until serving", async () => {
    // install notes without a build, then wait for it to serve as a request does
    const fixture = await TestSpace.open();
    await fixture.serve();
    const running = await fixture.space;
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const read = () =>
        Installation.requireServed(fixture.database, { spaceId: ids.space, installation: "notes" });
    const held = running.waitServing(read, new AbortController().signal);

    // deploy its build while the request waits
    const recorded = await fixture.recordBuild(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    await fixture.as(fixture.owner.subject).client(stackPackage).installation.reconcile({
        scope: ids.space,
        id: notes.id,
        build: recorded.build,
    });
    await fixture.simulation.idle();

    // answer the held request with notes, and refuse an installation the space does not have without holding
    const waited = await refusal(
        running.waitServing(
            () =>
                Installation.requireServed(fixture.database, {
                    spaceId: ids.space,
                    installation: "tasks",
                }),
            new AbortController().signal,
        ),
    );
    expect([(await held).id, waited]).toEqual([
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            "installation 'tasks' served by this machine in this space not found",
        ],
    ]);
});

test("find a package's installation", async () => {
    // install notes, then another package built from its checkout, which serves the same package as notes does
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const createInstallation = async (name: string, packageId: PackageId) => {
        const recorded = await fixture.recordBuild(
            await fixtureBuild(packageId, "2026.9.0", fixture.environment.crypto),
        );
        const created = await installer.installation.create({
            scope: ids.space,
            packageId,
            ...(await unbuilt(fixture)),
            name,
        });
        await fixture.as(fixture.owner.subject).client(stackPackage).installation.reconcile({
            scope: ids.space,
            id: created.id,
            build: recorded.build,
        });
        await fixture.simulation.idle();

        return created;
    };
    const serving = (
        spaceId: Identifier<"space">,
        packageId: PackageId,
        packages: readonly PackageId[] = [packageId],
    ) =>
        refusal(
            Installation.requireServing(database, { spaceId, packageId, packages }).then(
                ({ id: installationId }) => installationId,
            ),
        );
    const notes = await createInstallation("notes", ids.package);
    const alone = await Installation.requireServing(database, {
        spaceId: ids.space,
        packageId: ids.package,
        packages: [ids.package],
    });
    const unknown = await serving(ids.space, OTHER_PACKAGE);
    const pending = await serving(schema.identifier("space").parse(UNAPPLIED_SPACE), ids.package);
    await createInstallation("other", OTHER_PACKAGE);
    const twice = await serving(ids.space, ids.package, [ids.package, OTHER_PACKAGE]);

    // find notes alone, refuse an unknown package, ask to wait before the stack applies, and refuse two
    expect([alone.id, unknown, pending, twice]).toEqual([
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            `installation serving package '${OTHER_PACKAGE}' in this space not found`,
        ],
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            `installation serving package '${ids.package}' is unavailable: this space does not serve it yet`,
        ],
        [
            "CONFLICT",
            "INSTALLATION_CONFLICT",
            `cannot route package '${ids.package}': served by installations 'notes', 'other'`,
        ],
    ]);
});

/** The region a space must place for the regional package, which declares no default. */
const region = defineSetting({
    name: "region",
    title: t`Region`,
    description: t`The region the space serves.`,
    schema: schema.string().min(1),
    scope: "space",
    overrides: ["installation"],
    apply: "restart",
    required: true,
});

test("refuse unset settings", async () => {
    // record a checkout build of a package declaring a required region
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const regional = PackageVersion.parse({
        id: ids.package,
        name: "@example/notes",
        version: "2026.9.0",
    });
    const declaring = await MemoryBuild.of(
        regional,
        [
            {
                kind: "setting",
                kindPackageId: settingPackage.id,
                name: region.name,
                description: { ...describeSetting(region), package: regional },
            },
        ],
        fixture.environment.crypto,
    );
    const notes = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });

    // refuse its submission while the space places no region
    const submitted = await refusal(
        deployBuild(fixture, notes.id, await fixture.recordBuild(declaring)),
    );
    expect([submitted, (await readInstalled(fixture.database, notes.id)).targetRevision]).toEqual([
        [
            "PRECONDITION_FAILED",
            "SETTING_BLOCKED",
            `cannot read setting '${ids.package}/region': missing default and value`,
        ],
        null,
    ]);
});

test("lease a repository at its account's home as the space", async () => {
    // keep a git repository in the fixtures' home, then lease it as the space building from it
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const registry = await fixture.homeClient(registryPackage);
    const home = Account.home(ids.account);
    const created = await registry.repository.create({
        spaceId: home,
        account: account.reference(Scope.universe.id, account.identifier(ids.account)),
        name: "notes",
        hosting: "git",
        remote: "https://git.example.com/notes.git",
        authentication: "anonymous",
    });
    await fixture.simulation.idle();
    const leased = await (await fixture.space).lease(repository.identifier(created.id));

    // expect the home to take the space's peer call and lease the remote to read
    expect(leased).toEqual({ mode: "read", url: "https://git.example.com/notes.git", headers: {} });
});
