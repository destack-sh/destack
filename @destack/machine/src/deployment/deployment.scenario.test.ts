import { installation } from "@destack/installation/object";
import { SpaceProjector } from "../space/placement.ts";
import {
    SERVER_EXPORT,
    InstallationKind,
    approval,
    type BindingTarget,
    grantRequest,
    defineObject,
    field,
    type Field,
    type ObjectDefinition,
    ObjectDescription,
    InstallationBindingSpec,
    shareable,
} from "@destack/object";
import { BucketKind } from "@destack/bucket/declare";
import {
    and,
    DatabaseKind,
    eq,
    Expression,
    isNotNull,
    isNull,
    ne,
    DatabaseState,
    sql,
    Table,
} from "@destack/db";
import {
    defineKind,
    type Kind,
    type Provisioning,
    BROWSER_SANDBOX,
    HOST_SANDBOX,
    Sandbox,
    type DirectoryGrant,
    PackageVersion,
    PackageId,
} from "@destack/package";
import { job } from "@destack/workflow";
import settingPackage from "@destack/setting/package";
import { testHost } from "@destack/test/host";
import type { Crypto } from "@destack/environment";
import objectHandle from "@destack/object/package";
import { MemoryBuild } from "@destack/package/manifest";
import { testIdentity, describedBuild } from "@destack/object/test";
import { Plan } from "@destack/resource";
import { Scope, RequestId } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import type { DatabaseConnection } from "@destack/db/database";
import { canonicalize, nth, Identifier, present, schema } from "@destack/schema";
import { Entitlement, subscription } from "@destack/finance/object";
import { TestPlan } from "@destack/finance/test/plan";
import {
    AccessContext,
    accessGrant,
    Caller,
    type GrantDeclaration,
    principal,
    accessRole,
    accessRolePermission,
} from "@destack/access";
import { space, assignment, HOME_INSTALLATION, placement } from "@destack/account/object";
import type { ServerRuntime } from "@destack/package/runtime";
import { BuildImage, BuildReader, BuildManifest } from "@destack/package/manifest";
import * as object from "@destack/installation/object";
import { KNOWN_TYPES } from "@destack/installation/stack";
import * as accountObject from "@destack/account/object";
import { Rollout } from "../index.ts";
import type { InstanceExit, InstanceSpec } from "../runtime/index.ts";
import {
    readInstalled,
    refusedWith,
    fixtureBuild,
    fixtureOutputs,
    ids,
    insertInstallation,
    TestRuntime,
    TestSpace,
    type SpaceFixtureOptions,
    workload,
    fixtureSource,
    causeOf,
} from "../test/index.ts";
import { argument, plural, t } from "@destack/locale";
import installationPackage from "@destack/installation/package";

/** The notes package the scenarios install. */
const notesPackage = PackageVersion.parse({
    id: ids.package,
    name: "@example/notes",
    version: "2026.9.0",
});

/** The package defining object types, resource kinds and triggers. */
const objectPackage = PackageVersion.parse({
    id: objectHandle.id,
    name: "@destack/object",
    version: "2026.9.0",
});

/** The main workload of the notes build. */
const mainWorkload = { ...workload, resources: [] };

/** A package an application depends on, which its space may lack. */
const VAULT = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000f2",
    name: "@example/vault",
    version: "2026.9.0",
});

/** A declaration of the notes build: a resource of its kind, or another kind's with its definer. */
type Declaration = (
    | {
          /** The provisioned kind of the resource. */
          readonly resource: Kind<schema.Schema, Provisioning>;
      }
    | {
          /** The declaration kind. */
          readonly kind: "package" | "trigger" | "object" | "setting";
          /** The package defining the declaration's kind. */
          readonly definer: PackageVersion;
      }
) & {
    /** The declaration's name. */
    readonly name: string;
    /** The declaration's description, as the definer's inspector records it. */
    readonly description: Record<string, unknown>;
};

/** Vaults, which no provider here serves. */
const VaultKind = defineKind(
    { name: "vault", provisioned: { spec: schema.object({}) } },
    { package: objectPackage },
);

/** Connections, which no server here serves. */
const ConnectionKind = defineKind(
    { name: "connection", provisioned: { spec: schema.object({}), management: "external" } },
    { package: objectPackage },
);

/** Declare the notes package's note type with some fields, as the object package describes it. */
function noteType(
    fields: Readonly<Record<string, Field>>,
    release: { readonly version?: string; readonly convert?: ObjectDefinition["convert"] } = {},
): Declaration {
    // describe the type as the notes package's release, with the release's conversions
    const { version = notesPackage.version, convert } = release;
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields,
        traits: [shareable({})],
        ...(convert === undefined ? {} : { convert }),
    });
    const description = { ...ObjectDescription.of(note), package: { ...notesPackage, version } };

    return { kind: "object", definer: objectPackage, name: "note", description };
}

/** The notes package's note type, whose notes have a body. */
const main = noteType({ body: field.string().optional() });

/** The tasks binding, calling an installation of the notes package. */
const tasks: Declaration = {
    resource: InstallationKind,
    name: "tasks",
    description: { name: "tasks", spec: { package: ids.package } },
};

/** Write an installable build of another package: its description, a space type and a server. */
async function dependencyBuild(owner: PackageVersion, crypto: Crypto): Promise<BuildReader> {
    // describe the package and its one type
    const entry = defineObject({
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: space,
        fields: {},
    });
    const entryDescription = { ...ObjectDescription.of(entry), package: owner };
    const described = {
        ...testIdentity,
        objects: {},
        mounts: {},
        protocols: [],
        views: [],
        capabilities: { main: { reason: testIdentity.description, on: "install" } },
        errors: [],
    };

    // write it with a server output and its type's table
    const declared = [
        {
            kind: "package",
            kindPackageId: objectPackage.id,
            name: "default",
            description: described,
        },
        {
            kind: "object",
            kindPackageId: objectPackage.id,
            name: entryDescription.name,
            description: entryDescription,
        },
    ];

    const outputs = fixtureOutputs({
        server: {
            runtime: "bun",
            emit: true,
            workloads: {},
            views: {},
            exports: {
                [SERVER_EXPORT]: {
                    path: "server/index.js",
                    imports: [],
                    stylesheets: [],
                    assets: [],
                },
            },
        },
    });

    return await MemoryBuild.of(owner, declared, crypto, {
        ...describedBuild(declared, owner.id, KNOWN_TYPES, outputs),
        outputs,
    });
}

/** The notes package's declaration, requesting permissions by scope. */
function requesting(grants: GrantDeclaration): Declaration {
    return {
        kind: "package",
        definer: objectPackage,
        name: "notes",
        description: {
            ...testIdentity,
            objects: {},
            mounts: {},
            protocols: [],
            views: [],
            capabilities: { main: { reason: testIdentity.description, on: "install", grants } },
            errors: [],
        },
    };
}

/** Write the notes build: its workloads in bun and workerd outputs, and a home view. */
async function notesBuild(
    declared: readonly Declaration[],
    crypto: Crypto,
    sandbox: Sandbox = {},
    workloads: readonly string[] = ["main"],
    requires: Readonly<Record<string, string>> = {},
    version: string = notesPackage.version,
): Promise<BuildReader> {
    // make the workload use every declared resource in both server outputs
    const used = {
        ...workload,
        sandbox: Sandbox.select(
            sandbox,
            HOST_SANDBOX.filter((name) => sandbox[name] !== undefined),
        ),
        resources: declared
            .filter((entry) => "resource" in entry)
            .map((entry) => ({
                packageId: ids.package,
                name: entry.name,
            })),
    };
    const browser = BROWSER_SANDBOX.filter((name) => sandbox[name] !== undefined);
    const output = (runtime: string) => ({
        runtime,
        emit: true,
        workloads: Object.fromEntries(workloads.map((name) => [name, used])),
        views:
            browser.length === 0
                ? {}
                : {
                      home: {
                          entrypoint: "view.js",
                          stylesheets: [],
                          sandbox: Sandbox.select(sandbox, browser),
                          routes: [],
                          categories: [],
                          audience: "person",
                          packages: [],
                          render: { mode: "client", module: "view-module.js" },
                      },
                  },
    });

    // declare each resource as its provisioned kind's, and each other declaration as its definer's
    const listed = declared.map((entry) => ({
        ...("resource" in entry
            ? { ...entry.resource.identity, provisioned: true as const }
            : { kind: entry.kind, kindPackageId: entry.definer.id }),
        module: "src/resource.ts",
        name: entry.name,
        description: entry.description,
    }));
    const outputs = fixtureOutputs({ server: output("bun"), worker: output("workerd") });
    const built = await MemoryBuild.of({ ...notesPackage, version }, listed, crypto, {
        outputs,
        requires,
        ...describedBuild(listed, notesPackage.id, KNOWN_TYPES, outputs),
    });

    return built;
}

/** A runtime that counts attempts of a runner that exits before serving. */
class FailingRuntime extends TestRuntime {
    /** The starts attempted. */
    attempts = 0;

    /** Fail to start. */
    override async start(): Promise<void> {
        this.attempts += 1;
        throw new Error("runner exited before serving");
    }
}

/** A runtime whose first start fails, and whose running instances exit when told. */
class ExitingRuntime extends TestRuntime {
    /** The starts attempted. */
    attempts = 0;
    /** The exit of each running instance. */
    readonly #exits = new Map<string, PromiseWithResolvers<InstanceExit>>();

    /** Fail the first start, and run the later ones until they exit. */
    override async start(run: InstanceSpec): Promise<void> {
        this.attempts += 1;
        if (this.attempts === 1) {
            throw new Error("runner exited before serving");
        }
        await super.start(run);
        this.#exits.set(run.instanceId, Promise.withResolvers());
    }

    /** Wait for a running instance's exit. */
    override exited(instanceId?: string): Promise<InstanceExit> {
        return present(this.#exits.get(instanceId ?? ""), `the exit of ${instanceId}`).promise;
    }

    /** Exit a running instance with a failing code. */
    async exit(instanceId: string): Promise<void> {
        await this.stop(instanceId);
        present(this.#exits.get(instanceId), `the exit of ${instanceId}`).resolve({ code: 1 });
    }
}

/** Install notes at a recorded build and return the installation. */
async function installNotes(
    fixture: TestSpace,
    id: Identifier<"installation"> = ids.notes,
    build?: BuildReader,
    builds: readonly BuildReader[] = [],
) {
    const built = await recordBuild(fixture, build, builds);
    const notes = await insertInstallation(
        fixture.database,
        {
            id,
            scope: ids.space,
            packageId: ids.package,
            name: "notes",
            source: { kind: "build", build: built.build },
            version: object.build.reference(ids.space, built.build),
            installer: fixture.owner.subject,
        },
        fixture.machine.clock.now(),
    );
    await fixture.simulation.idle();

    return notes;
}

/** Address the space's installations as its owner. */
function installations(fixture: TestSpace) {
    return fixture.as(fixture.owner.subject).client(installationPackage).installation;
}

/** Record a build that each installation of its package moves to, and let the space deploy it. */
async function recordBuild(
    fixture: TestSpace,
    build?: BuildReader,
    builds: readonly BuildReader[] = [],
) {
    // record it a millisecond after the last
    const reader = build ?? (await notesBuild([main], fixture.environment.crypto));
    await fixture.simulation.sleep(1);
    const built = await fixture.recordBuild(reader, undefined, builds);

    // select it for each installation of its package at its next generation, as a pushed commit moves its followers
    const { id } = BuildManifest.package(reader.manifest);
    const source = { kind: "build", build: built.build } as const;
    const moved = await installations(fixture).findMany({
        scope: ids.space,
        where: { packageId: id },
    });
    for (const row of moved) {
        await installations(fixture).update({ scope: ids.space, id: row.id, source });
    }
    await fixture.simulation.idle();

    return built;
}

/** Record a build its installations move to and read the revision the space targets for it. */
async function submitRevision(
    fixture: TestSpace,
    installationId: Identifier<"installation">,
    build?: BuildReader,
    builds: readonly BuildReader[] = [],
) {
    // record the build, which the space deploys
    const built = await recordBuild(fixture, build, builds);

    // read the revision of the build it targets
    const [revision] = await fixture.database
        .select()
        .from(object.installationRevision.table)
        .where(
            and(
                eq(object.installationRevision.table.installationId, installationId),
                eq(object.installationRevision.table.buildId, built.build),
            ),
        );

    return present(revision, `the revision of build ${built.build}`);
}

/** Open the space on a machine running some runtimes, the first one of the test's kind. */
async function openSpace<Runtime extends TestRuntime>(
    kind: new (options: ConstructorParameters<typeof TestRuntime>[0]) => Runtime,
    options: SpaceFixtureOptions & {
        /** The runtimes the machine runs, bun alone by default. */
        readonly runtimes?: readonly ServerRuntime[];
    } = {},
) {
    // run the first runtime as the test's, made once over the machine's scheduler and builds
    const { runtimes = ["bun"], ...shaping } = options;
    const [first = "bun", ...others] = runtimes;
    let runtime: Runtime | undefined;
    const fixture = await TestSpace.open({
        ...shaping,
        runtimes: (machine) => {
            runtime ??= new kind({ ...machine, name: first });

            return [runtime, ...others.map((name) => new TestRuntime({ ...machine, name }))];
        },
    });
    const store = await fixture.store();

    return {
        fixture,
        runtime: present(runtime, "the test's runtime"),
        store,
        approve: (id: Identifier<"installation">) => fixture.approve(id),
        uninstall: (id: Identifier<"installation">) =>
            store.mutate(store.as(object.installation), {
                id: RequestId.create(fixture.machine.environment),
                calls: [installation.call("delete", installation.target({ scope: ids.space, id }))],
            }),
    };
}

/** Bind a notes declaration of an installation to a target, as its owner does. */
async function selectBinding(
    fixture: TestSpace,
    id: Identifier<"installation">,
    name: string,
    target: BindingTarget,
) {
    // drop an earlier selection, as the merge patch removes it, then select the target
    const selected = (selection: { readonly target: BindingTarget } | null) =>
        installations(fixture).update({
            scope: ids.space,
            id,
            bindings: { [ids.package]: { [name]: selection } },
        });
    await selected(null);
    await selected({ target });
}

/** Read the revision a deployment runs. */
async function revisionOf(database: DatabaseConnection, id: Identifier<"installation-revision">) {
    const [revision] = await database
        .select()
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.id, id));

    return present(revision, `revision ${id}`);
}

/** Read the space's live applications by name, with why each is there. */
async function applications(database: DatabaseConnection): Promise<(readonly [string, string])[]> {
    return (await applicationRows(database)).map((row) => [row.name, row.kind] as const);
}

/** Read the space's live installations, its Home left out, ordered by name. */
async function applicationRows(database: DatabaseConnection) {
    const rows = await database
        .select()
        .from(installation.table)
        .where(
            and(
                isNull(installation.table.deletedAt),
                ne(installation.table.name, HOME_INSTALLATION),
            ),
        );

    return rows.toSorted((left, right) => left.name.localeCompare(right.name));
}

/** List the space's deployments as its owner, in creation order, Home's left out. */
async function deployments(fixture: TestSpace) {
    // find Home, then list the others' deployments
    const stacks = fixture.as(fixture.owner.subject).client(installationPackage);
    const [home] = await stacks.installation.findMany({
        scope: fixture.id,
        where: { name: HOME_INSTALLATION },
    });

    return await stacks.deployment.findMany({
        scope: fixture.id,
        where: { installation: { id: { ne: present(home, "the space's Home").id } } },
        orderBy: { createdAt: "asc", id: "asc" },
    });
}

/** List the space's instances as its owner, in creation order, Home's left out. */
async function instances(fixture: TestSpace) {
    // list every instance, keeping the ones of the listed deployments
    const kept = new Set((await deployments(fixture)).map((row) => row.id));
    const rows = await fixture
        .as(fixture.owner.subject)
        .client(installationPackage)
        .instance.findMany({ scope: fixture.id, orderBy: { createdAt: "asc", id: "asc" } });

    return rows.filter((row) => kept.has(row.deployment.id));
}

/** Read how far an installation is, with what its reason says. */
async function readiness(database: DatabaseConnection, id: Identifier<"installation">) {
    const [row] = await database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, id));
    const installed = present(row, "the installation");

    return [
        installation.progress(installed),
        installation.cause(installed)?.condition?.message ?? "",
    ];
}

test("retire a suspended deployment", async () => {
    // install notes, whose notes the space's main database stores
    const { fixture, runtime } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);

    // deploy it on a bun machine, apply main, and run its instance on this machine
    await fixture.simulation.idle();
    const deployed = await deployments(fixture);
    await fixture.simulation.idle();
    const running = nth(await instances(fixture), 0);
    const installed = await readInstalled(database, notes.id);
    const revision = await revisionOf(database, nth(deployed, 0).installationRevision.id);
    const run = nth(runtime.started, 0);

    // deploy only the bun output and run it without its main database, which its revision leaves out
    expect({
        deployments: deployed.map((entry) => [
            entry.status,
            entry.output,
            entry.runtime,
            entry.workload,
            entry.description,
        ]),
        instance: [running.status, running.machine.id],
        run: [run.instanceId, run.deploymentId, run.scope, run.output, run.workload],
        resources: run.resources,
        bindings: revision.bindings,
        applied: object.Installation.revision(installed)?.id === installed.desired?.id,
    }).toEqual({
        deployments: [["active", "server", "bun", "main", mainWorkload]],
        instance: ["running", fixture.machine.id],
        run: [running.id, nth(deployed, 0).id, ids.space, "server", "main"],
        resources: [],
        bindings: [],
        applied: true,
    });

    // suspend the application
    await installations(fixture).update({ scope: ids.space, id: notes.id, status: "suspended" });
    await fixture.simulation.idle();
    const retired = nth(await deployments(fixture), 0);
    const stopped = nth(await instances(fixture), 0);
    expect([retired.status, stopped.status, runtime.stopped]).toEqual([
        "retired",
        "stopped",
        [running.id],
    ]);
});

test("retain an uninstalled app's tables", async () => {
    // install notes without a stack and deploy it
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);

    // provision and apply main, deploy once the space serves the bound revision, and start the instance
    await fixture.simulation.idle();
    const deployed = nth(await deployments(fixture), 0);
    const applied = nth(await database.select().from(object.database.table), 0);
    const running = nth(await instances(fixture), 0);
    const [revision] = await database
        .select({ states: object.installationRevision.table.states })
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.id, deployed.installationRevision.id));
    const required = present(
        present(revision, "the deployed revision").states["main"],
        "main's tables",
    );
    const bound = await (await fixture.space).volume.blobs.readJson(required, DatabaseState);
    expect({
        main: [applied.name, applied.ownerId, causeOf(object.database, applied).reason],
        tables: bound.tables.sqlite.map((state) => state.table.name),
        instance: [running.deployment.id, running.status],
    }).toEqual({
        main: ["main", ids.space, null],
        tables: ["example__notes__note"],
        instance: [deployed.id, "running"],
    });

    // keep declared tables on purge
    const store = await fixture.store();
    const purge = (target: typeof applied) =>
        store.mutate(store.as(object.database), {
            id: RequestId.create(store.environment),
            calls: [
                object.database.call("purge", {
                    ...object.database.target(target),
                    packageId: ids.package,
                }),
            ],
        });
    await purge(applied);
    await fixture.simulation.idle();
    expect(await isTable(database, "example__notes__note")).toBe(true);

    // uninstall notes: drain its deployment and remove it, keeping its tables as an uninstall keeps data
    await installations(fixture).delete({ scope: ids.space, id: notes.id });
    await fixture.simulation.idle();
    const retained = nth(await database.select().from(object.database.table), 0);
    const remaining = await database
        .select({ name: installation.table.name })
        .from(installation.table)
        .where(isNotNull(installation.table.name))
        .orderBy(installation.table.name);
    expect({
        installations: remaining,
        revisions: await database
            .select({ id: object.installationRevision.table.id })
            .from(object.installationRevision.table)
            .where(eq(object.installationRevision.table.installationId, notes.id)),
        main: [
            causeOf(object.database, retained).reason,
            retained.plan?.steps.map((step) => [step.action, step.risk, step.target]) ?? null,
        ],
        isKept: await isTable(database, "example__notes__note"),
    }).toEqual({
        installations: [{ name: "home" }],
        revisions: [],
        main: [null, null],
        isKept: true,
    });

    // delete notes' data, which drops the tables the main database kept of it
    await purge(retained);
    await fixture.simulation.idle();
    expect(await isTable(database, "example__notes__note")).toBe(false);
});

test("purge an app's tables with the app", async () => {
    // install and deploy notes
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    expect(await isTable(database, "example__notes__note")).toBe(true);

    // remove it with its data
    await installations(fixture).purge({ scope: ids.space, id: notes.id });
    await fixture.simulation.idle();

    // expect the installation and its tables gone
    const remaining = await database
        .select({ name: installation.table.name })
        .from(installation.table)
        .where(isNotNull(installation.table.name))
        .orderBy(installation.table.name);
    expect({
        installations: remaining,
        isTable: await isTable(database, "example__notes__note"),
    }).toEqual({ installations: [{ name: "home" }], isTable: false });
});

/** Report whether a database has a table, which a count of its rows answers. */
async function isTable(database: DatabaseConnection, name: string): Promise<boolean> {
    return await database
        .exists(sql`SELECT count(*) FROM ${sql.relation(name)}`)
        .catch(() => false);
}

test("restart a failing instance", async () => {
    // deploy notes with an applied database on a simulated machine with a failing runner
    const { fixture, runtime: failing } = await openSpace(FailingRuntime);
    const { database } = fixture;
    const { first, early, second, recorded } = await (async () => {
        await installNotes(fixture);
        await fixture.simulation.idle();
        const deployed = nth(await deployments(fixture), 0);

        // fail, keep the instance through its backoff, then restart it once the backoff passed
        const backoff = async () => {
            const [row] = await database
                .select()
                .from(object.instance.table)
                .where(eq(object.instance.table.deploymentId, deployed.id));
            const { id, restartAt, stoppedAt } = present(row, "the deployment's instance");

            return { id, backoff: (restartAt ?? 0) - (stoppedAt ?? 0) };
        };
        await fixture.simulation.idle();
        const failed = await backoff();
        await fixture.simulation.idle();
        const retried = await backoff();
        await fixture.simulation.sleep(retried.backoff);
        const restarted = await backoff();

        return {
            first: failed.backoff,
            early: retried.backoff,
            second: restarted.backoff,
            recorded: await instances(fixture),
        };
    })();
    expect({
        backoffs: [first, early, second],
        attempts: failing.attempts,
        instances: recorded.map((entry) => [
            entry.status,
            entry.restarts,
            entry.reason,
            entry.message,
        ]),
    }).toEqual({
        backoffs: [1000, 1000, 2000],
        attempts: 2,
        instances: [["failed", 1, "StartFailed", "runner exited before serving"]],
    });
});

test("restart a failed instance once its checkout saves", async () => {
    // deploy notes on a runtime whose starts fail, leaving the instance in its backoff
    const { fixture, runtime: failing } = await openSpace(FailingRuntime);
    const { simulation } = fixture;
    await installNotes(fixture);
    await simulation.idle();
    const failed = nth(await instances(fixture), 0);

    // save a change through the checkout's declaration a millisecond later, well before the backoff passes
    await simulation.sleep(1);
    await installations(fixture).declare({ scope: ids.space, id: ids.notes, outcome: "saved" });
    await simulation.idle();
    const restarted = nth(await instances(fixture), 0);

    // start again at once, the next failure backing off from the restart
    expect({
        attempts: failing.attempts,
        isEarly: fixture.machine.clock.now() < (failed.restartAt ?? 0),
        instances: [failed, restarted].map((entry) => [entry.status, entry.restarts]),
    }).toEqual({
        attempts: 2,
        isEarly: true,
        instances: [
            ["failed", 0],
            ["failed", 1],
        ],
    });
});

test("reset restarts after a stable run", async () => {
    // deploy notes on a runtime whose first start fails
    const { fixture, runtime: exiting } = await openSpace(ExitingRuntime);
    const { simulation } = fixture;
    await installNotes(fixture);
    await simulation.idle();
    const read = async () => {
        const row = nth(await instances(fixture), 0);

        return { id: row.id, status: row.status, restarts: row.restarts };
    };
    const failed = await read();

    // restart it after its backoff, run it ten minutes, then let it exit
    await simulation.sleep(1000);
    await simulation.idle();
    const running = await read();
    await simulation.sleep(600_000);
    await exiting.exit(running.id);
    await simulation.idle();
    const restarted = await read();

    // count the restart after the stable run from zero again
    expect([failed, running, restarted].map(({ status, restarts }) => [status, restarts])).toEqual([
        ["failed", 0],
        ["running", 1],
        ["running", 1],
    ]);
});

test("fail the installation while its instance fails to start", async () => {
    // deploy notes on a runtime whose first start fails
    const { fixture } = await openSpace(ExitingRuntime);
    const { simulation, database } = fixture;
    const notes = await installNotes(fixture);
    await simulation.idle();
    const read = async () => {
        const installed = await readInstalled(database, notes.id);
        const cause = installation.cause(installed);

        return [
            installation.progress(installed),
            cause?.name ?? null,
            cause?.condition?.reason ?? null,
            cause?.condition?.message ?? null,
        ];
    };
    const failed = await read();

    // start it again once its backoff passed
    await simulation.sleep(1000);
    await simulation.idle();
    const running = await read();

    // fail the installation with the instance's reason, and clear it once the instance runs
    expect([failed, running]).toEqual([
        ["failed", "available", "StartFailed", "runner exited before serving"],
        ["current", null, null, null],
    ]);
});

test("clear a failed start once a replacement runs", async () => {
    // deploy notes on a runtime whose first start fails
    const { fixture, approve } = await openSpace(ExitingRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const failed = installation.progress(await readInstalled(database, notes.id));

    // replace the failed deployment with a second revision before its backoff passes
    const titled = noteType({ body: field.string().optional(), title: field.string().optional() });
    await submitRevision(fixture, notes.id, await notesBuild([titled], fixture.environment.crypto));
    await fixture.simulation.idle();
    await approve(notes.id);
    await fixture.simulation.idle();
    const installed = await readInstalled(database, notes.id);

    // stop the failed instance, and run the installation on its replacement
    expect({
        failed,
        replaced: [installation.progress(installed), causeOf(installation, installed).reason],
        instances: (await instances(fixture)).map((entry) => entry.status),
    }).toEqual({
        failed: "failed",
        replaced: ["current", null],
        instances: ["stopped", "running"],
    });
});

test("serve again after a restart", async () => {
    // run notes with an applied database once its space serves the revision
    const { fixture, runtime: before } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const applied = await readInstalled(database, notes.id);

    // restart the machine with an idle runtime and reconcile again
    const after = new TestRuntime({
        scheduler: fixture.environment.scheduler,
        builds: await fixture.builds(),
    });
    await fixture.restart({ runtimes: () => [after] });
    await fixture.simulation.idle();
    const restarted = await readInstalled(database, notes.id);
    const recorded = await instances(fixture);

    // keep the applied revision and its one deployment, and start its instance again
    expect({
        applied: [object.Installation.revision(applied)?.id, causeOf(installation, applied).reason],
        restarted: [
            object.Installation.revision(restarted)?.id,
            restarted.current?.id,
            causeOf(installation, restarted).reason,
        ],
        deployments: (await deployments(fixture)).length,
        before: before.started.map((run) => run.instanceId),
        after: after.started.map((run) => run.instanceId),
        instances: recorded.map((entry) => [entry.id, entry.status]),
    }).toEqual({
        applied: [applied.desired?.id, null],
        restarted: [applied.desired?.id, applied.desired?.id, null],
        deployments: 1,
        before: [nth(recorded, 0).id],
        after: [nth(recorded, 0).id],
        instances: [[nth(recorded, 0).id, "running"]],
    });
});

test("replace a running deployment", async () => {
    // run the first revision of notes with its applied database
    const { fixture, approve } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const first = nth(await deployments(fixture), 0);
    await fixture.simulation.idle();

    // submit a second revision a millisecond later that deploys next to the first and drains it
    await fixture.simulation.sleep(1);
    const titled = noteType({ body: field.string().optional(), title: field.string().optional() });
    const second = await submitRevision(
        fixture,
        notes.id,
        await notesBuild([titled], fixture.environment.crypto),
    );
    await fixture.simulation.idle();

    // approve the plan the title's wider outputs ask, as earlier readers stay on their release
    await approve(notes.id);
    await fixture.simulation.idle();
    const replacement = single(
        (await deployments(fixture)).filter((row) => row.installationRevision.id === second.id),
    );

    // run the replacement and stop and retire the drained first revision as its instance's changes wake it
    await fixture.simulation.idle();
    const deployed = await deployments(fixture);
    const recorded = await instances(fixture);
    const installed = await readInstalled(database, notes.id);
    const [stopped, started] = recorded;

    // stop the first instance no earlier than the replacement starts
    expect({
        isServedUntilReplaced:
            present(stopped?.stoppedAt, "the first stop") >=
            present(started?.startedAt, "the replacement's start"),
        deployments: deployed.map((entry) => [
            entry.installationRevision.id,
            entry.output,
            entry.workload,
            entry.status,
        ]),
        instances: recorded.map((entry) => [entry.deployment.id, entry.status, entry.restarts]),
        applied: object.Installation.revision(installed)?.id,
    }).toEqual({
        isServedUntilReplaced: true,
        deployments: [
            [first.installationRevision.id, "server", "main", "retired"],
            [second.id, "server", "main", "active"],
        ],
        instances: [
            [first.id, "stopped", 0],
            [replacement.id, "running", 0],
        ],
        applied: second.id,
    });
});

test("redeploy on runtime change", async () => {
    // deploy notes on a machine running workerd
    const { fixture } = await openSpace(TestRuntime, { runtimes: ["workerd"] });
    await installNotes(fixture);
    await fixture.simulation.idle();

    // serve it on a bun machine a millisecond later to replace and retire the workerd deployment
    await fixture.simulation.sleep(1);
    await fixture.restart({ runtimes: (machine) => [new TestRuntime(machine)] });
    await fixture.simulation.idle();
    const deployed = await deployments(fixture);
    expect(deployed.map((entry) => [entry.output, entry.runtime, entry.status])).toEqual([
        ["worker", "workerd", "retired"],
        ["server", "bun", "active"],
    ]);
});

test("redeploy on binding change", async () => {
    // deploy notes with the bucket it owns for its files
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const files: Declaration = {
        resource: BucketKind,
        name: "files",
        description: { name: "files", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, files], fixture.environment.crypto),
    );
    await fixture.simulation.idle();
    const owned = nth(await database.select().from(object.bucket.table), 0);

    // rebind the files a millisecond later to a second bucket of the same declaration
    await fixture.simulation.sleep(1);
    const now = fixture.machine.clock.now();
    const second = nth(
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(object.bucket.table)
                    .values({
                        ...owned,
                        id: Identifier.create("bucket", fixture.environment),
                        name: "notes.archive",
                        managerInstallationId: null,
                        managerPackageId: null,
                        managerName: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .returning(),
        ),
        0,
    );
    await selectBinding(fixture, notes.id, "files", { type: "bucket", id: second.id });

    // redeploy with the new target and retire the old deployment
    await fixture.simulation.idle();
    const deployed = await deployments(fixture);
    const bound = await Promise.all(
        deployed.map(async (entry) => {
            const revision = await revisionOf(database, entry.installationRevision.id);
            const taken = revision.bindings.filter((each) => each.name === "files");

            return [entry.id, nth(taken, 0).target];
        }),
    );
    expect({
        deployments: deployed.map((entry) => entry.status),
        captures: bound,
    }).toEqual({
        deployments: ["retired", "active"],
        captures: [
            [nth(deployed, 0).id, owned.id],
            [nth(deployed, 1).id, second.id],
        ],
    });
});

test("refuse a build without outputs", async () => {
    // install notes with its workload only in a bun output
    const { fixture } = await openSpace(TestRuntime, { runtimes: ["workerd"] });
    const { database } = fixture;
    const notes = await installNotes(
        fixture,
        ids.notes,
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );

    // refuse deploying it on a workerd machine
    const message = "workloads main have no output on workerd";
    await fixture.simulation.idle();
    const refused = single(fixture.takeRefusals());
    const installed = await readInstalled(database, notes.id);
    expect({
        deployments: await deployments(fixture),
        refused,
        synced: Object.values(causeOf(installation, installed)),
        applied: object.Installation.revision(installed),
    }).toEqual({
        deployments: [],
        refused: ["NOT_IMPLEMENTED", "RELEASE_UNSUPPORTED", message],
        synced: refusedWith("RELEASE_UNSUPPORTED", message),
        applied: null,
    });
});

test("observe Ready per generation", async () => {
    // deploy notes, then suspend and enable it
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const first = await readInstalled(database, notes.id);
    await installations(fixture).update({ scope: ids.space, id: notes.id, status: "suspended" });
    await fixture.simulation.idle();
    await installations(fixture).update({ scope: ids.space, id: notes.id, status: "enabled" });

    // deploy it again
    await fixture.simulation.idle();
    const next = await readInstalled(database, notes.id);
    expect({
        revisions: [
            object.Installation.revision(first)?.id,
            object.Installation.revision(next)?.id,
        ],
        ready: [readyOf(first), readyOf(next)],
    }).toEqual({
        revisions: [
            object.Installation.revision(first)?.id,
            object.Installation.revision(first)?.id,
        ],
        ready: [
            [first.generation, null, ""],
            [first.generation + 2, null, ""],
        ],
    });
});

test("keep a deployment across restarts shipping other builtins", async () => {
    // link boxes at 2026.10.0, with a newer and an older release in the machine's layer
    const { crypto } = testHost();
    const boxes = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e2",
        name: "@example/boxes",
        version: "2026.10.0",
    });
    const builtin = (version: string) =>
        MemoryBuild.of({ ...boxes, version }, [], crypto, { role: "builtin" });
    const linked = await builtin("2026.10.0");
    const newerBoxes = await builtin("2026.11.0");
    const olderBoxes = await builtin("2026.9.0");
    const { fixture } = await openSpace(TestRuntime, {
        builtins: [newerBoxes, olderBoxes, linked],
    });
    const { database } = fixture;

    // deploy notes linking that release of boxes in its image
    const requires = { [boxes.name]: "2026.10.0" };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main], fixture.environment.crypto, {}, ["main"], requires),
        [linked],
    );
    await fixture.simulation.idle();

    // read what deploy applied and the deployments it runs, as each restart leaves them
    const applied = async () => {
        const installed = await readInstalled(database, notes.id);
        const inputs = present(installed.inputs, "the applied inputs");
        const image = await (await fixture.builds()).image(inputs.image.digest);

        return {
            boxes: BuildImage.resolve(image, image.root, boxes.name),
            inputs,
            synced: Object.values(causeOf(installation, installed)),
            deployments: (await deployments(fixture)).map((entry) => [entry.id, entry.status]),
        };
    };
    const first = await applied();

    // ship the same boxes, then a newer one, then an older one
    const restart = async (shipped: BuildReader) => {
        await fixture.simulation.sleep(1);
        const refused = await TestSpace.refusals(fixture.restart({ builtins: [shipped] }));
        await fixture.simulation.idle();

        return { ...(await applied()), refused };
    };
    const same = await restart(linked);
    const newer = await restart(newerBoxes);
    const older = await restart(olderBoxes);

    // keep the applied inputs, deployments and the image's boxes, as the image fixes its builtins
    expect({ boxes: first.boxes, same, newer, older }).toEqual({
        boxes: await linked.digest(),
        same: { ...first, refused: [] },
        newer: { ...first, refused: [] },
        older: { ...first, refused: [] },
    });
});

/** Declare the notes package with some objects and mounts, as the object package describes it. */
function declaring(objects: object, mounts: object): Declaration {
    return {
        ...requesting({}),
        description: {
            ...testIdentity,
            objects,
            mounts,
            protocols: [],
            views: [],
            capabilities: { main: { reason: testIdentity.description, on: "install" } },
            errors: [],
        },
    };
}

/** Describe a precondition refusal: no deployments, the refusal, and the reason it records. */
function refusedAs(reason: string, message: string) {
    return {
        deployments: [],
        refused: ["PRECONDITION_FAILED", reason, message],
        synced: refusedWith(reason, message),
    };
}

test("refuse undeployable builds", async () => {
    // install notes declaring a database in addition to the space's main database
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const archive: Declaration = {
        resource: DatabaseKind,
        name: "archive",
        description: { name: "archive", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, archive], fixture.environment.crypto),
    );
    const refusedNow = async () => {
        await fixture.simulation.idle();
        const installed = await readInstalled(database, notes.id);

        return {
            deployments: await deployments(fixture),
            refused: single(fixture.takeRefusals()),
            installed,
        };
    };
    const databases = await refusedNow();

    // move it to a build routing hooks on its note type, built without stack's hooks workload
    const hooked = declaring(
        {
            notes: {
                type: { packageId: ids.package, type: "note" },
                hooks: { create: ["handle"] },
            },
        },
        {},
    );
    await recordBuild(fixture, await notesBuild([main, hooked], fixture.environment.crypto));
    const hooks = await refusedNow();

    // move it to a build declaring a mount, built without any workload
    const mounted = declaring({}, { inbox: { path: "/inbox" } });
    await recordBuild(
        fixture,
        await notesBuild([main, mounted], fixture.environment.crypto, {}, []),
    );
    const mounts = await refusedNow();

    // refuse each, deploying nothing and reporting why on the installation
    const of = (at: typeof databases) => ({
        deployments: at.deployments,
        refused: at.refused,
        synced: Object.values(causeOf(installation, at.installed)),
    });
    expect({ databases: of(databases), hooks: of(hooks), mounts: of(mounts) }).toEqual({
        databases: refusedAs(
            "DATABASE_BLOCKED",
            `${ids.package} declares the databases archive: the space's main database keeps every installation's tables`,
        ),
        hooks: refusedAs(
            "HOOK_BLOCKED",
            `${notesPackage.name} routes hooks, but its build's workloads do not serve them`,
        ),
        mounts: refusedAs(
            "MOUNT_BLOCKED",
            `${notesPackage.name} declares mounts, but its build's workloads do not answer them`,
        ),
    });
});

test("run workloads with their capabilities", async () => {
    // install notes with a git workload and three capabilities
    const { fixture, runtime } = await openSpace(TestRuntime);
    const { database } = fixture;
    const base = Sandbox.parse({ run: { commands: ["git"] } });
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                issues: {
                    reason: t`Link issues`,
                    on: "use",
                    sandbox: { network: { connect: ["api.github.com"] } },
                },
                index: {
                    reason: t`Index your notes`,
                    on: "use",
                    sandbox: { files: { access: "read" } },
                },
                scanning: { reason: t`Scan receipts`, on: "use", sandbox: { camera: {} } },
            },
        },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto, base),
    );
    const sandbox = {
        ...base,
        network: { connect: ["api.github.com"] },
        files: { access: "read" },
    };
    const notesDirectory = { path: "/Users/person/Notes", access: "read" as const };
    const grant = async (directories: readonly DirectoryGrant[]) => {
        await installations(fixture).update({
            scope: ids.space,
            id: notes.id,
            directories: [...directories],
        });

        return fixture.simulation.idle();
    };
    const deployed = async () =>
        (await deployments(fixture)).map((entry) => [
            entry.status,
            entry.description.sandbox,
            entry.directories,
        ]);

    // deploy with the capabilities' host abilities
    await fixture.simulation.idle();
    const ungranted = await deployed();

    // refuse writing a directory fs reads, and a directory reaching the host's service sockets
    const refuse = async (message: string, directories: readonly DirectoryGrant[]) => {
        await grant(directories);
        fixture.expectRefusals([["PRECONDITION_FAILED", "CAPABILITY_BLOCKED", message]]);

        return await readiness(database, notes.id);
    };
    const overreaching = await refuse(
        "notes 2026.9.0 enables fs for reading only, refusing to grant writing /Users/person/Notes",
        [{ ...notesDirectory, access: "write" }],
    );
    const socketed = await refuse(
        "notes 2026.9.0 may not be granted directories reaching the host's service sockets in /run, /var/run or all of /tmp: /var/run",
        [{ path: "/var/run", access: "read" }],
    );
    const refusedDeployments = await deployed();

    // grant the directory a millisecond later, and redeploy the workload with it
    await fixture.simulation.sleep(1);
    await grant([notesDirectory]);
    const granted = await deployed();
    expect({
        ungranted,
        overreaching,
        socketed,
        refusedDeployments,
        started: runtime.started.map((started) => [started.sandbox, started.directories]),
        granted,
    }).toEqual({
        ungranted: [["active", sandbox, []]],
        overreaching: [
            "failed",
            "@destack/installation CAPABILITY_BLOCKED: notes 2026.9.0 enables fs for reading only, refusing to grant writing /Users/person/Notes",
        ],
        socketed: [
            "failed",
            "@destack/installation CAPABILITY_BLOCKED: notes 2026.9.0 may not be granted directories reaching the host's service sockets in /run, /var/run or all of /tmp: /var/run",
        ],
        // leave the running deployment as it was through each refused grant
        refusedDeployments: [["active", sandbox, []]],
        started: [
            [sandbox, []],
            [sandbox, [notesDirectory]],
        ],
        granted: [
            ["retired", sandbox, []],
            ["active", sandbox, [notesDirectory]],
        ],
    });
});

test("fail files on workerd", async () => {
    // deploy notes requiring files on a machine running workerd only
    const { fixture } = await openSpace(TestRuntime, { runtimes: ["workerd"] });
    const files = Sandbox.parse({ files: { access: "read" } });
    await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main], fixture.environment.crypto, files),
    );
    await fixture.simulation.idle();

    // record the refusal on the instance
    await fixture.simulation.idle();
    const [recorded] = await instances(fixture);
    expect([recorded?.status, recorded?.reason, recorded?.message]).toEqual([
        "failed",
        "StartFailed",
        "filesystem ability is invalid: missing filesystem in the 'workerd' runtime",
    ]);
});

test("bind once addressed", async () => {
    // install notes calling the tasks installation besides its main database bound to a provisioned database
    const { fixture, runtime } = await openSpace(TestRuntime);
    const { database } = fixture;
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, tasks], fixture.environment.crypto),
    );

    // refuse to deploy while no stack binds the tasks installation to an address
    await fixture.simulation.idle();
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "BINDING_BLOCKED",
            `cannot apply installations '${ids.package} tasks': bind them to their addresses first`,
        ],
    ]);
    const refused = await readiness(database, notes.id);

    // declare the tasks dependency at the address of the notes installation itself and bind it
    const now = fixture.machine.clock.now();
    const record = { scope: ids.space, createdAt: now, updatedAt: now };
    const declared = {
        ...record,
        owner: principal.space.reference(Scope.universe.id, ids.space),
        id: schema
            .identifier("dependency")
            .parse("dependency-01996ab0-0000-7000-8000-000000000021"),
        name: "tasks",
        definitionPackageId: objectPackage.id,
        definitionVersion: "2026.9.0",
        definitionName: "tasks",
        spec: { ...InstallationBindingSpec.parse(tasks.description["spec"]), address: "notes" },
        provider: "http",
        reference: "notes",
    };
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(object.dependency.table)
                .values(
                    Table.completeRow(
                        object.dependency.table,
                        Table.values(object.dependency.table, declared),
                    ),
                ),
    );

    // deploy nothing again while the declared dependency is not selected, then select it
    await fixture.simulation.idle();
    fixture.expectRefusals([]);
    await selectBinding(fixture, notes.id, "tasks", {
        type: "dependency",
        id: declared.id,
    });

    // observe it ready as declared and deploy and run with the database of the installation
    await fixture.simulation.idle();
    const observed = nth(
        await database
            .select()
            .from(object.dependency.table)
            .where(eq(object.dependency.table.id, declared.id)),
        0,
    );
    await fixture.simulation.idle();
    const declaredRun = present(runtime.started[0], "the run with the declared address");
    const dependency = declaredRun.resources.find((entry) => entry.kind === "installation");

    // bind the tasks to the board installation of another space, by its name there
    const example = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000031");
    const board = "board";
    await selectBinding(fixture, notes.id, "tasks", {
        type: "installation",
        name: board,
        spaceId: example,
    });

    // deploy it and run its instance
    await fixture.simulation.idle();
    const deployed = nth(
        (await deployments(fixture)).filter((row) => row.status === "active"),
        0,
    );
    await fixture.simulation.idle();
    const captured = (await revisionOf(database, deployed.installationRevision.id)).bindings.map(
        (entry) => ({
            name: entry.name,
            target: entry.target,
            targetSpaceId: entry.targetSpaceId,
            version: entry.version,
        }),
    );
    const boardRun = present(runtime.started.at(-1), "the run bound to the board");

    // report the missing address, run with the declared address, then with the other space's installation apart from the space's own resources
    expect({
        refused,
        declared: causeOf(object.dependency, observed).reason,
        dependency: [dependency?.name, dependency?.reference, dependency?.provider],
        captured: captured.filter((entry) => entry.name === "tasks"),
        installations: boardRun.installations,
        dependencies: boardRun.resources.filter((entry) => entry.kind === "installation"),
    }).toEqual({
        refused: [
            "failed",
            `@destack/installation BINDING_BLOCKED: cannot apply installations '${ids.package} tasks': bind them to their addresses first`,
        ],
        declared: null,
        dependency: ["tasks", "notes", "http"],
        captured: [{ name: "tasks", target: board, targetSpaceId: example, version: null }],
        installations: [
            {
                packageId: ids.package,
                name: "tasks",
                package: ids.package,
                installation: board,
                scope: example,
            },
        ],
        dependencies: [],
    });
});

test("retain old columns until a purge", async () => {
    // run the first revision of notes whose notes have a color
    const { fixture, approve } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [
        noteType({ body: field.string().optional(), color: field.string().optional() }),
    ];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // deploy a second revision that drops the color in a new edition next to the first, and plan while the first drains
    declared = [noteType({ body: field.string().optional() }, { convert: { 2: {} } })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // approve the installation's upgrade, which converts callers' inputs to the new edition
    await approve(ids.notes);
    await fixture.simulation.idle();
    const [stored] = await database.select().from(object.database.table);
    const [first] = await deployments(fixture);
    const ready = present(stored, "main");

    // expect main synced with the color
    const color = sql`SELECT count(color) FROM ${sql.relation("example__notes__note")}`;
    const hasColor = () => database.exists(color).catch(() => false);
    expect({
        isAppliedAfterRetirement:
            ready.updatedAt >= present(first?.retiredAt, "the first retirement"),
        retired: [causeOf(object.database, ready).reason, ready.plan],
        hasColor: await hasColor(),
    }).toEqual({
        isAppliedAfterRetirement: true,
        retired: [null, null],
        hasColor: true,
    });

    // drop the color on purge
    const store = await fixture.store();
    await store.mutate(store.as(object.database), {
        id: RequestId.create(store.environment),
        calls: [
            object.database.call("purge", {
                ...object.database.target(ready),
                packageId: ids.package,
            }),
        ],
    });
    await fixture.simulation.idle();
    expect(await hasColor()).toBe(false);
});

test("wait for approval on a lossy type change", async () => {
    // run notes whose size is text
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [noteType({ size: field.string().optional() })];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // change the size to a number without a conversion
    declared = [noteType({ size: field.integer().optional() }, { version: "2026.10.0" })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const stored = nth(await database.select().from(object.database.table), 0);

    // expect main waiting on the change
    expect({
        cause: causeOf(object.database, stored),
        plan: stored.plan,
    }).toEqual({
        cause: { message: "waiting for approval of 2 steps", reason: "AwaitingApproval" },
        plan: {
            steps: [
                {
                    action: "delete",
                    detail: "stop the consumers needing 1 draining states",
                    risk: "backward-incompatible",
                    target: "consumer/Draining",
                },
                {
                    action: "replace",
                    detail: "rebuild table: change size",
                    fields: {
                        size: {
                            before: {
                                kind: "text",
                                name: "size",
                                nullable: true,
                                type: "text",
                                value: {
                                    $schema: "https://json-schema.org/draft/2020-12/schema",
                                    type: "string",
                                },
                            },
                            after: {
                                kind: "integer",
                                name: "size",
                                nullable: true,
                                type: "integer",
                                value: {
                                    $schema: "https://json-schema.org/draft/2020-12/schema",
                                    maximum: Number.MAX_SAFE_INTEGER,
                                    minimum: -Number.MAX_SAFE_INTEGER,
                                    type: "integer",
                                },
                            },
                        },
                    },
                    risk: "destructive",
                    target: "table/example__notes__note",
                },
            ],
        },
    });
});

test("withdraw a replaced plan's request", async () => {
    // run notes whose size is text, then wait on changing it to a number
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [noteType({ size: field.string().optional() })];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    declared = [noteType({ size: field.integer().optional() }, { version: "2026.10.0" })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const first = await database
        .select({ state: grantRequest.table.state, permissions: grantRequest.table.permissions })
        .from(grantRequest.table);
    const asked = present(nth(nth(first, 0).permissions, 0).where, "the first rollout")["rollout"];

    // replace the waiting plan with another lossy change
    declared = [noteType({ size: field.boolean().optional() }, { version: "2026.11.0" })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const second = await database
        .select({ state: grantRequest.table.state, permissions: grantRequest.table.permissions })
        .from(grantRequest.table);

    // expect the first request withdrawn and one open for the new plan
    const requests = second
        .map(({ state, permissions }) => ({
            state,
            isFirst: nth(permissions, 0).where?.["rollout"] === asked,
        }))
        .toSorted((left, right) => left.state.localeCompare(right.state));
    expect({ first: first.map(({ state }) => state), requests }).toEqual({
        first: ["open"],
        requests: [
            { state: "open", isFirst: false },
            { state: "withdrawn", isFirst: true },
        ],
    });
});

test("convert narrowed values", async () => {
    // run the first revision of notes whose modes include emacs
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const first = noteType({ mode: field.enum(["standard", "vim", "emacs"]) });
    const narrowed = noteType(
        { mode: field.enum(["standard", "vim"]) },
        {
            version: "2026.10.0",
            convert: {
                2: {
                    mode: Expression.case(
                        Expression.column("mode"),
                        [{ when: "emacs", then: Expression.literal("standard") }],
                        Expression.column("mode"),
                    ),
                },
            },
        },
    );
    let declared: readonly Declaration[] = [first];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const original = nth(await deployments(fixture), 0);
    await fixture.simulation.idle();

    // follow the narrowing revision
    await fixture.simulation.sleep(1);
    declared = [narrowed];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const [retired] = await database
        .select({ retiredAt: object.deployment.table.retiredAt })
        .from(object.deployment.table)
        .where(eq(object.deployment.table.id, original.id));
    const stored = nth(await database.select().from(object.database.table), 0);

    // deploy the replacement once main applied its converted tables
    await fixture.simulation.idle();
    const statuses = (await deployments(fixture)).map(({ id, status }) => ({ id, status }));

    // expect the recreation without approval
    expect({
        isStoppedBeforeConverted:
            present(retired?.retiredAt, "the first retirement") <= stored.updatedAt,
        converted: [causeOf(object.database, stored).reason, stored.plan],
        statuses: statuses.map((entry) => entry.status),
    }).toEqual({
        isStoppedBeforeConverted: true,
        converted: [null, null],
        statuses: ["retired", "active"],
    });
});

test("keep a release serving past a failed migration", async () => {
    // run notes with one note
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [noteType({ body: field.string().optional() })];
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild(declared, fixture.environment.crypto),
    );
    await fixture.simulation.idle();
    const note = sql.relation("example__notes__note");
    const pragma = schema.object({
        name: schema.string(),
        type: schema.string(),
        notnull: schema.number(),
        dflt_value: schema.string().nullable(),
    });
    const columns = schema
        .array(pragma)
        .parse(
            await database.all(
                sql`SELECT name, type, "notnull", dflt_value FROM pragma_table_info('example__notes__note')`,
            ),
        );
    const required = columns.filter((column) => column.notnull === 1 && column.dflt_value === null);
    const values = required.map((column) => (column.type === "INTEGER" ? 0 : `${column.name}-1`));
    const names = sql.join(
        required.map((column) => sql.identifier(column.name)),
        sql`, `,
    );
    const row = sql.join(values, sql`, `);
    await database.transaction((transaction) =>
        transaction.run(sql`INSERT INTO ${note} (${names}) VALUES (${row})`),
    );

    // follow a release with an invalid priority
    await fixture.simulation.sleep(1);
    declared = [
        noteType(
            { body: field.string().optional(), priority: field.enum(["low", "high"]) },
            { convert: { 2: { priority: Expression.literal("urgent") } } },
        ),
    ];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // expect the first release to serve
    const refused = fixture.takeRefusals().map(([code, reason]) => [code, reason]);
    const record = nth(await database.select().from(object.database.table), 0);
    const installed = await installations(fixture).get({ scope: ids.space, id: notes.id });
    expect({
        refused,
        main: [
            causeOf(object.database, record).reason,
            (await database.select().from(object.databaseState.table)).map((state) => state.status),
        ],
        notes: causeOf(installation, installed).reason,
        statuses: (await deployments(fixture)).map((entry) => entry.status),
    }).toEqual({
        refused: [["PRECONDITION_FAILED", "PLAN_BLOCKED"]],
        main: ["Failed", ["applied", "applied", "failed"]],
        notes: "PLAN_BLOCKED",
        statuses: ["active"],
    });
});

test("grant requested permissions", async () => {
    // install notes requesting reading the space and reading where people receive notifications
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const contact = accountObject.user.permission("contact");
    const request = requesting({
        space: { space: [space.permission("read")], universe: [contact] },
    });
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );

    // apply it on a bun machine
    await fixture.simulation.idle();

    // read the installation's role in its space with its permissions, and the space's grants
    const installed = principal.installation.reference(ids.space, notes.id);
    const roles = async () =>
        (
            await database
                .select({
                    scope: accessRole.scope,
                    name: accessRole.name,
                    type: accessRolePermission.type,
                    permission: accessRolePermission.name,
                })
                .from(accessRole)
                .innerJoin(accessRolePermission, eq(accessRolePermission.roleId, accessRole.id))
                .where(eq(accessRole.name, `installation/${notes.id}`))
        ).map((row) => Object.values(row));
    const grants = async () =>
        (await database.select().from(accessGrant))
            .map((each) => Table.record(accessGrant, each))
            .map((row) => ({
                delegator: row.delegator,
                delegate: row.delegate,
                permissions: row.permissions,
            }));
    const granted = { roles: await roles(), grants: await grants() };

    // uninstall it
    await installations(fixture).delete({ scope: ids.space, id: notes.id });
    await fixture.simulation.idle();
    expect({
        granted,
        dropped: { roles: await roles(), grants: await grants() },
    }).toEqual({
        granted: {
            roles: [[ids.space, `installation/${notes.id}`, "space", "read"]],
            // grant the universe-scoped request on the space's authority, in every scope
            grants: [
                {
                    delegator: principal.space.reference(Scope.universe.id, ids.space),
                    delegate: installed,
                    permissions: [{ permission: contact }],
                },
            ],
        },
        dropped: { roles: [], grants: [] },
    });
});

/** Run notes with a revision asking to read the space, and read its rollout request. */
async function holdForAccess() {
    // run notes, then hold the next release's revision asking to read the space
    const { fixture, store } = await openSpace(TestRuntime);
    const { database } = fixture;
    const { crypto } = fixture.environment;
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, requesting({})], crypto),
    );
    await fixture.simulation.idle();
    const request = requesting({ space: { space: [space.permission("read")] } });
    await recordBuild(
        fixture,
        await notesBuild([main, request], crypto, {}, ["main"], {}, "2026.10.0"),
    );
    await fixture.simulation.idle();

    // read the grant request its rollout opened and the one approval it asks
    const [rolled] = await database
        .select()
        .from(object.installation.table)
        .where(eq(object.installation.table.id, notes.id));
    const opened = Table.record(
        grantRequest.table,
        single(
            await database
                .select()
                .from(grantRequest.table)
                .where(eq(grantRequest.table.parentId, present(rolled, "the rollout").id)),
        ),
    );
    const asked = Table.record(
        approval.table,
        single(
            await database
                .select()
                .from(approval.table)
                .where(eq(approval.table.parentId, opened.id)),
        ),
    );

    // decide it as the space's owner
    const decide = async (decision: "approve" | "reject") => {
        const owner = fixture.owner.subject;
        await store.mutate(AccessContext.of(Caller.of(owner), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [approval.call(decision, approval.target(asked))],
        });
        await fixture.simulation.idle();
    };

    return { fixture, database, notes, opened, asked, decide };
}

test("grant held access on approval", async () => {
    // hold a revision asking to read the space, and read the plan it waits on
    const { fixture, database, notes, opened, asked, decide } = await holdForAccess();
    const held = await readInstalled(database, notes.id);
    const plan = present(held.plan, "the waiting plan");

    // read the installation's role permissions before the approval
    const roles = async () =>
        (
            await database
                .select({ permission: accessRolePermission.name })
                .from(accessRole)
                .innerJoin(accessRolePermission, eq(accessRolePermission.roleId, accessRole.id))
                .where(eq(accessRole.name, `installation/${notes.id}`))
        ).map((row) => row.permission);
    const before = await roles();

    // approve it as a manager, then deploy the approved plan
    await decide("approve");
    await fixture.simulation.idle();
    const [decided] = await database
        .select()
        .from(grantRequest.table)
        .where(eq(grantRequest.table.id, opened.id));
    const applied = await readInstalled(database, notes.id);

    // expect the plan to wait, the managers asked for it, and the plan applied once granted
    const digest = await Plan.digest(plan, fixture.environment.crypto);
    expect({
        held: [causeOf(installation, held).reason, plan],
        before,
        asked: asked.approver,
        request: [opened.delegate, opened.permissions, held.rollout],
        state: decided?.state,
        applied: [object.Installation.revision(applied)?.id === applied.desired?.id, await roles()],
    }).toEqual({
        held: [
            "AwaitingApproval",
            {
                steps: [
                    {
                        action: "grant",
                        target: `installation/notes/release/2026.10.0/access/space/space/${space.permission("read").packageId}/space/read`,
                        risk: "privileged",
                        detail: "request read on space",
                    },
                ],
            },
        ],
        before: [],
        asked: { ...principal.space.reference(Scope.universe.id, ids.space), relation: "manage" },
        request: [
            principal.installation.reference(ids.space, notes.id),
            [
                {
                    permission: installation.permission("apply"),
                    scope: ids.space,
                    objectId: notes.id,
                    where: { rollout: digest },
                },
            ],
            digest,
        ],
        state: "approved",
        applied: [true, ["read"]],
    });
});

test("fail a rejected plan", async () => {
    // hold a revision asking to read the space, then reject its plan as a manager
    const { fixture, database, notes, opened, decide } = await holdForAccess();
    await decide("reject");
    await fixture.simulation.idle();
    const refused = single(fixture.takeRefusals());
    const held = await readInstalled(database, notes.id);
    const digest = present(Rollout.digest(opened), "the rollout's plan");

    // fail the installation with the rejection, still running the revision applied before
    expect({
        refused,
        progress: [installation.progress(held), causeOf(installation, held).message],
        upgraded: object.Installation.revision(held)?.id === held.desired?.id,
    }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot approve plan '${digest}': was rejected, so change the installation for another plan`,
        ],
        progress: [
            "failed",
            `@destack/installation PLAN_BLOCKED: cannot approve plan '${digest}': was rejected, so change the installation for another plan`,
        ],
        upgraded: false,
    });
});

test("grant the permissions asked on install", async () => {
    // install notes asking to unsubscribe people's browsers on install, and to rotate their clients on use
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const unsubscribe = accountObject.client.permission("unsubscribe");
    const rotate = accountObject.client.permission("rotate");
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                push: {
                    reason: t`Push notifications`,
                    on: "install",
                    grants: { space: { universe: [unsubscribe] } },
                },
                rotation: {
                    reason: t`Rotate your clients`,
                    on: "use",
                    grants: { space: { universe: [rotate] } },
                },
            },
        },
    };
    await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    await fixture.simulation.idle();

    // grant only the permissions asked on install
    const grants = (await database.select().from(accessGrant)).map((row) => row.permissions);
    expect(grants).toEqual([[{ permission: unsubscribe }]]);
});

test("deploy an entitled capability", async () => {
    // install notes requiring a sync capability that needs the plan's sync feature
    const { fixture } = await openSpace(TestRuntime, { isEnforcingEntitlements: true });
    const { database } = fixture;
    const feature = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1"),
        name: "sync",
    };
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                sync: { reason: t`Sync across devices`, on: "install", features: [feature] },
            },
        },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    const deployed = async () => (await deployments(fixture)).map((row) => row.status);

    // deploy with the account replicated without the feature, then once it is entitled to it
    const plan = Entitlement.shape(ids.account, Scope.universe.id);
    const home = Identifier.create("space", fixture.machine.environment);
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: "database",
            value: null,
            kind: "boolean",
            resource: "database",
        },
        plan,
        home,
        fixture.machine.environment,
    );
    await fixture.simulation.idle();
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "CAPABILITY_BLOCKED",
            "cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    ]);
    const refused = {
        ready: await readiness(database, notes.id),
        deployed: await deployed(),
    };
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: feature.name,
            value: null,
            kind: "boolean",
            resource: null,
        },
        plan,
        home,
        fixture.machine.environment,
    );
    await fixture.simulation.idle();

    // refuse naming the missing feature, then run with the capability
    expect({ refused, entitled: await deployed() }).toEqual({
        refused: {
            ready: [
                "failed",
                "@destack/installation CAPABILITY_BLOCKED: cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
            ],
            deployed: [],
        },
        entitled: ["active"],
    });
});

test("refuse a deployed capability once its entitlement ends", async () => {
    // install notes with a sync capability its account's plan grants
    const { fixture } = await openSpace(TestRuntime, { isEnforcingEntitlements: true });
    const { database } = fixture;
    const feature = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1"),
        name: "sync",
    };
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                sync: { reason: t`Sync across devices`, on: "install", features: [feature] },
            },
        },
    };
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: feature.name,
            value: null,
            kind: "boolean",
            resource: null,
        },
        Entitlement.shape(ids.account, Scope.universe.id),
        Identifier.create("space", fixture.machine.environment),
        fixture.machine.environment,
    );
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    await fixture.simulation.idle();
    const entitled = await readiness(database, notes.id);

    // end the subscription granting the feature, as its replica arrives
    await database.transaction((transaction) =>
        transaction.log.asReplica(async () => {
            await transaction.update(subscription.table).set({ status: "canceled" });
        }),
    );
    await fixture.simulation.idle();

    // deploy it again on the same machine, refusing the capability
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "CAPABILITY_BLOCKED",
            "cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    ]);
    expect({ entitled, ended: await readiness(database, notes.id) }).toEqual({
        entitled: ["current", ""],
        ended: [
            "failed",
            "@destack/installation CAPABILITY_BLOCKED: cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    });
});

test("install required packages", async () => {
    // install notes requiring the setting package, one of the space's own packages
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const notes = await installNotes(fixture);
    const { crypto } = fixture.environment;
    const depend = async (dependency: PackageVersion) =>
        await recordBuild(
            fixture,
            await notesBuild([main], crypto, {}, ["main"], { [dependency.name]: "*" }),
            [await dependencyBuild(dependency, crypto)],
        );

    // require the setting package, then the vault the space lacks
    await depend(PackageVersion.of(settingPackage));
    await fixture.simulation.idle();
    const own = await readiness(database, notes.id);
    await depend(VAULT);
    await fixture.simulation.idle();

    // deploy on the space's own package, then install the vault, which no one chose, and deploy again
    expect({
        own,
        installed: await applications(database),
        deployed: await readiness(database, notes.id),
    }).toEqual({
        own: ["current", ""],
        installed: [
            ["notes", "manual"],
            ["vault", "automatic"],
        ],
        deployed: ["current", ""],
    });
});

test("refuse an excluded range", async () => {
    // install notes requiring the vault its space lacks, which installs vault 2026.9.0
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const notes = await installNotes(fixture, ids.notes, await notesBuild([main], crypto), [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();

    // build notes requiring a newer vault than the space runs
    const requiring = await notesBuild([main], crypto, {}, ["main"], {
        [VAULT.name]: ">=2026.10.0",
    });
    await recordBuild(fixture, requiring, [await dependencyBuild(VAULT, crypto)]);
    await fixture.simulation.idle();
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "DEPENDENCY_BLOCKED",
            "cannot deploy installation 'notes': needs '@example/vault' at '>=2026.10.0', but the space runs '2026.9.0'",
        ],
    ]);

    // refuse naming both versions, keeping the vault as it is
    expect({
        ready: await readiness(database, notes.id),
        installed: await applications(database),
    }).toEqual({
        ready: [
            "failed",
            "@destack/installation DEPENDENCY_BLOCKED: cannot deploy installation 'notes': needs '@example/vault' at '>=2026.10.0', but the space runs '2026.9.0'",
        ],
        installed: [
            ["notes", "manual"],
            ["vault", "automatic"],
        ],
    });
});

test("refuse a deployed installation once a package it requires leaves its range", async () => {
    // install notes requiring a vault before 2026.10.0, which installs vault 2026.9.0
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], {
        [VAULT.name]: "<2026.10.0",
    });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();
    const deployed = await readiness(database, notes.id);

    // move the vault to 2026.10.0
    const next = PackageVersion.parse({ ...VAULT, version: "2026.10.0" });
    await fixture.publish(await MemoryBuild.of(next, [], testHost().crypto));
    const [, vault] = await applicationRows(database);
    await installations(fixture).update({
        scope: ids.space,
        id: present(vault, "the vault").id,
        source: { kind: "release", version: next.version },
    });
    await fixture.simulation.idle();

    // deploy notes again, refusing the vault's new release
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "DEPENDENCY_BLOCKED",
            "cannot deploy installation 'notes': needs '@example/vault' at '<2026.10.0', but the space runs '2026.10.0'",
        ],
    ]);
    expect({ deployed, moved: await readiness(database, notes.id) }).toEqual({
        deployed: ["current", ""],
        moved: [
            "failed",
            "@destack/installation DEPENDENCY_BLOCKED: cannot deploy installation 'notes': needs '@example/vault' at '<2026.10.0', but the space runs '2026.10.0'",
        ],
    });
});

test("refuse uninstalling a required package", async () => {
    // install notes requiring a vault package its space lacks, published at the registry
    const { fixture, uninstall } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], { [VAULT.name]: "*" });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();
    const [, vault] = await applicationRows(database);

    // uninstall the vault while notes requires it, then notes
    const refused = await refusal(uninstall(present(vault, "the vault").id));
    await uninstall(notes.id);
    await fixture.simulation.idle();

    // refuse naming notes, then remove the vault with notes
    expect({ refused, left: await applications(database) }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "DEPENDENT_BLOCKED",
            "cannot uninstall 'vault': needed by 'notes'",
        ],
        left: [],
    });
});

test("remove an uninstall once plan and deploy released it", async () => {
    // install notes with the vault package it requires
    const { fixture, uninstall } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], { [VAULT.name]: "*" });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();

    // uninstall notes, which removes the vault with it
    const { sequence } = await database.log.position();
    await uninstall(notes.id);
    await fixture.simulation.idle();

    // read an installation's writes as their operations and releases, repeats left out
    const { changes } = await database.log.read({ tables: [installation.table], after: sequence });
    const trailOf = (name: string) =>
        changes
            .map((change) => {
                const image = change.operation === "delete" ? change.before : change.after;

                return { name: image["name"], step: [change.operation, image["released"]] };
            })
            .filter((entry) => entry.name === name)
            .map((entry) => entry.step)
            .filter(
                (step, index, all) =>
                    index === 0 || canonicalize(step) !== canonicalize(all[index - 1]),
            );

    // release each by its plan, then remove it at deploy's release
    expect({ notes: trailOf("notes"), vault: trailOf("vault") }).toEqual({
        notes: [
            ["update", []],
            ["update", ["plan"]],
            ["delete", ["plan"]],
        ],
        vault: [
            ["update", []],
            ["update", ["plan"]],
            ["delete", ["plan"]],
        ],
    });
});

test("wait for a resource provider", async () => {
    // install notes binding a vault, whose provider no installation here serves yet
    const { fixture } = await openSpace(TestRuntime);
    const credentials: Declaration = {
        resource: VaultKind,
        name: "credentials",
        description: { name: "credentials", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, credentials], fixture.environment.crypto),
    );

    // wait rather than fail, naming the kind
    await fixture.simulation.idle();
    expect(await readiness(fixture.database, notes.id)).toEqual([
        "waiting",
        "waiting for a provider of vault resources",
    ]);
});

test("wait for an object kind's provider", async () => {
    // install notes needing a connection, and select an existing one before any server here serves connections
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const github: Declaration = {
        resource: ConnectionKind,
        name: "github",
        description: { name: "github", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, github], fixture.environment.crypto),
    );
    await selectBinding(fixture, notes.id, "github", {
        type: "connection",
        id: Identifier.create("connection", fixture.environment),
    });

    // wait rather than fail the revision, naming the kind
    await fixture.simulation.idle();
    expect(await readiness(database, notes.id)).toEqual([
        "waiting",
        "waiting for a provider of connection resources",
    ]);
});

/** Read an installation's deployed generation, and its cause's reason and message. */
function readyOf(installed: Awaited<ReturnType<typeof readInstalled>>) {
    const { reason, message } = causeOf(installation, installed);

    return [installed.conditions[object.DEPLOYED_CONDITION]?.observedGeneration, reason, message];
}

/** The origin the owner's laptop answers at. */
const LAPTOP_ORIGIN = "https://laptop.test";

test("assign a compile's machine", async () => {
    // place the space on its machine with one compile on the owner's laptop and one on the space's runner
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const { id: laptopId } = await fixture.universe.enroll(
        fixture.owner,
        ids.account,
        LAPTOP_ORIGIN,
    );
    const owner = fixture.as(fixture.owner.subject).client(installationPackage);
    const record = async (runner: Identifier<"machine">, directory: string) => {
        // compile a directory of the fixture's commit, its step placed on the runner
        const created = await owner.build.create({
            spaceId: ids.space,
            source: fixtureSource(directory),
            outputs: ["bun"],
        });
        const placed = await fixture.compileStep(created.id);
        const subject = principal.machine.reference(Scope.universe.id, runner);
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(job.table)
                    .set(Table.values(job.table, { runner: subject }))
                    .where(eq(job.table.id, placed.id)),
        );

        return created.id;
    };
    const laptop = await record(laptopId, "laptop");
    await record(fixture.machine.id, ".");

    // assign only the laptop through the machine's uplink, reading the assignments from the universe's rows
    const spacePartition = await fixture.space;
    const projection = new SpaceProjector({
        spaceId: spacePartition.id,
        machineId: spacePartition.machine.id,
        database: spacePartition.database,
        environment: spacePartition.machine.environment,
    }).assignment(spacePartition.remote());
    const reconciliation = {
        key: "key",
        signal: new AbortController().signal,
        changed: async () => {},
        after: [],
    };
    const assignments = async () => {
        // wait for the space's replica of the universe's assignments, which the fixture follows
        const rows = await fixture.universe.storage.database.select().from(assignment.table);
        const wanted = JSON.stringify(rows.map((row) => row.id).toSorted());
        const isReplicated = async () => {
            const replicated = await database
                .select({ id: assignment.table.id })
                .from(assignment.table);

            return JSON.stringify(replicated.map((row) => row.id).toSorted()) === wanted;
        };
        await database.log.waitUntil(isReplicated, new AbortController().signal);

        return rows.map((row) => [row.placementId, row.machineId]);
    };
    await projection.project(ids.space, reconciliation);
    const placed = await database
        .select({ id: placement.table.id })
        .from(placement.table)
        .where(eq(placement.table.spaceId, ids.space));
    expect(await assignments()).toEqual([[nth(placed, 0).id, laptopId]]);

    // withdraw the laptop once its build is cancelled, which ends its compile
    await owner.build.cancel({
        spaceId: ids.space,
        id: laptop,
    });
    await fixture.finished(laptop);
    await projection.project(ids.space, reconciliation);
    expect(await assignments()).toEqual([]);
});
