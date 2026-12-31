import installationPackage from "@destack/installation/package";
import { installation } from "@destack/installation/object";
import type { Runtime } from "../runtime/runtime.ts";
import {
    defineObject,
    field,
    InstallationBindingSpec,
    nested,
    ObjectDescription,
    tracked,
} from "@destack/object";
import { BucketKind } from "@destack/bucket/declare";
import { DatabaseKind, eq, isNotNull, sql, Table } from "@destack/db";
import { ReleaseTypes } from "../space/database.ts";
import { SpaceStore } from "../space/store.ts";
import { Space } from "../space/space.ts";
import { Sandbox, type DirectoryGrant, PackageVersion } from "@destack/package";
import { testHost } from "@destack/test/host";
import { MemoryBuild } from "@destack/package/manifest";
import { ResourceState } from "@destack/object";
import { describedBuild, testIdentity } from "@destack/object/test";
import { Scope, RequestId } from "@destack/sync";
import { expect, refusal, single, test, vi } from "@destack/test";
import { MachineError } from "../error/index.ts";
import type { DatabaseConnection } from "@destack/db/database";
import { Identifier, nth, present, schema } from "@destack/schema";
import { accessRelationship, principal, Relationship, relation, through } from "@destack/access";
import { space } from "@destack/account/object";
import { PackageError } from "@destack/package/error";
import { BuildImage, BuildReader } from "@destack/package/manifest";
import * as object from "@destack/installation/object";
import {
    readInstalled,
    refusedWith,
    fixtureBuild,
    fixtureOutputs,
    ids,
    TestRuntime,
    TestSpace,
    causeOf,
    insertInstallation,
} from "../test/index.ts";
import { t } from "@destack/locale";

import {
    archiveBucket,
    type Declaration,
    deployments,
    ExitingRuntime,
    FailingRuntime,
    StalledRuntime,
    installations,
    installNotes,
    instances,
    main,
    mainWorkload,
    notesBuild,
    notesPackage,
    noteType,
    objectPackage,
    openSpace,
    readiness,
    readyOf,
    recordBuild,
    requesting,
    revisionOf,
    selectBinding,
    submitRevision,
    tasks,
    dependencyBuild,
    VAULT,
} from "../test/deployment.ts";

/** The types the releases of notes declare. */
const TYPES: ReadonlySet<string> = new Set(["note", "folder", "card"]);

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
        "main's state",
    );
    const bound = await (await fixture.space).blobs.readJson(required, ReleaseTypes);
    expect({
        main: [applied.name, applied.ownerId, causeOf(object.database, applied).reason],
        types: bound.types.map((type) => type.name),
        instance: [running.deployment.id, running.status],
    }).toEqual({
        main: ["main", ids.space, null],
        types: ["note"],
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

    // share a note
    const owned = fixture.owner.subject;
    const relationshipId = Identifier.create("relationship", fixture.environment);
    const shared = Relationship.encode({
        id: relationshipId,
        object: { packageId: ids.package, type: "note", scope: ids.space, id: "note-1" },
        relation: "reader",
        subject: owned,
        createdAt: 0,
        expiresAt: null,
    });
    await database.transaction(async (transaction) => {
        await transaction.run(
            sql`INSERT INTO ${sql.relation("example__notes__note")}
                (id, scope, created_at, updated_at, owner_package_id, owner_type, owner_scope, owner_id)
                VALUES ('note-1', ${ids.space}, 0, 0, ${owned.packageId}, ${owned.type}, ${owned.scope}, ${owned.id})`,
        );
        await transaction
            .insert(accessRelationship)
            .values(
                Table.completeRow(accessRelationship, Table.values(accessRelationship, shared)),
            );
    });

    // remove it with its data, once its owner stepped up
    const owner = fixture.as(fixture.owner.subject);
    const purge = async (caller: typeof owner) =>
        await caller.client(installationPackage).installation.purge({
            scope: ids.space,
            id: notes.id,
        });
    const [, reason] = await refusal(purge(owner));
    expect(reason).toBe("ASSURANCE_UNAUTHENTICATED");
    await purge(owner.stepUp());
    await fixture.simulation.idle();

    // expect the installation, its tables and the relationship gone
    const remaining = await database
        .select({ name: installation.table.name })
        .from(installation.table)
        .where(isNotNull(installation.table.name))
        .orderBy(installation.table.name);
    expect({
        installations: remaining,
        isTable: await isTable(database, "example__notes__note"),
        relationships: await database
            .select({ id: accessRelationship.id })
            .from(accessRelationship)
            .where(eq(accessRelationship.id, relationshipId)),
    }).toEqual({ installations: [{ name: "home" }], isTable: false, relationships: [] });
});

test("purge an app beside a new one", async () => {
    // install and deploy notes, and record a build of a second app
    const { fixture } = await openSpace(TestRuntime);
    const { database, environment } = fixture;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const { build } = await recordBuild(
        fixture,
        await dependencyBuild(VAULT, environment.crypto),
        [],
    );
    const vault = Identifier.create("installation", environment);

    // remove notes with its data and install the second app at once
    const now = fixture.machine.clock.now();
    await database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ reclaim: "delete", deletedAt: now, generation: notes.generation + 1 })
            .where(eq(installation.table.id, notes.id));
        await insertInstallation(
            transaction,
            {
                id: vault,
                scope: ids.space,
                packageId: VAULT.id,
                name: "vault",
                source: { kind: "build", build },
                version: object.build.reference(ids.space, build),
                installer: fixture.owner.subject,
            },
            now,
        );
    });
    await fixture.simulation.idle();

    // expect notes gone with its tables, and the second app running
    const remaining = await database
        .select({ name: installation.table.name })
        .from(installation.table)
        .where(isNotNull(installation.table.name))
        .orderBy(installation.table.name);
    expect({
        installations: remaining,
        isTable: await isTable(database, "example__notes__note"),
        ready: (await readInstalled(database, vault)).conditions["ready"]?.status,
    }).toEqual({
        installations: [{ name: "home" }, { name: "vault" }],
        isTable: false,
        ready: "true",
    });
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
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const applied = await readInstalled(fixture.database, notes.id);

    // restart the machine with an idle runtime and reconcile again
    const after = new TestRuntime({
        scheduler: fixture.environment.scheduler,
        builds: await fixture.builds(),
    });
    await fixture.restart({ runtime: () => after });
    await fixture.simulation.idle();
    const restarted = await readInstalled(fixture.database, notes.id);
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

test("open a space while an app's start never ends", async () => {
    // run notes, then restart the machine with a runtime that never ends a start
    const { fixture } = await openSpace(TestRuntime);
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const stalled = new StalledRuntime({
        scheduler: fixture.environment.scheduler,
        builds: await fixture.builds(),
    });
    await fixture.restart({ runtime: () => stalled });

    // answer the owner's calls while the start of notes still runs
    const listed = await installations(fixture).findMany({ scope: ids.space });
    expect({
        health: (await fixture.space).health.status,
        listed: listed.map((each) => each.name).toSorted(),
        started: stalled.started.map((run) => run.installationId),
    }).toEqual({ health: "up", listed: ["home", "notes"], started: [notes.id] });
});

/** Declare cards with history in folders without it, which a store refuses. */
function refusedTypes(): Declaration[] {
    // define both types, the cards tracked in the untracked folders
    const folder = defineObject(
        {
            name: "folder",
            plural: "folders",
            title: t`Folder`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller() },
            access: { permissions: { read: relation("owner") } },
        },
        undefined,
        { package: notesPackage },
    );
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`Card`,
            scope: space,
            fields: {},
            access: { permissions: { read: through("parent", "read") } },
            traits: [nested({ in: folder, add: "read" }), tracked({ by: "read" })],
        },
        undefined,
        { package: notesPackage },
    );

    // describe them for the release's build
    return [folder, card].map((type) => ({
        kind: "object",
        definer: objectPackage,
        name: type.name,
        description: ObjectDescription.of(type),
    }));
}

/** Declare a release's types, and the notes package serving them. */
function serving(types: readonly Declaration[]): Declaration[] {
    const served = requesting({});
    const objects = Object.fromEntries(
        types.map(({ name }) => [name, { packageId: ids.package, type: name }]),
    );

    return [...types, { ...served, description: { ...served.description, objects } }];
}

/** Install a release of a publisher, and read which accounts its runs are separated by. */
async function openRelease() {
    const { fixture, runtime } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const released = await notesBuild([main], crypto, {}, ["main"], {}, "2027.1.0");
    const id = await fixture.install(released);
    const [subpath] = nth(Object.entries(await released.exports("bun")), 0);
    const served: Runtime = runtime;
    const partition = await fixture.space;
    const run = async (account: string) =>
        await partition.runExport(ids.package, { subpath, name: "list" }, [], {}, account);
    const separated = async () => {
        const running = vi.spyOn(served, "run").mockResolvedValue(null);
        for (const account of ["ada", "ben"]) {
            await run(account);
        }
        const accounts = running.mock.calls.map((called) => called[5]);
        running.mockRestore();

        return accounts;
    };

    return { fixture, id, served, run, separated };
}

test("share the isolate of a publisher's release alone", async () => {
    // run the publisher's release, then a build of the space's own with its name and version
    const { fixture, id, separated } = await openRelease();
    const released = await separated();
    const declared = [main, noteType({ body: field.string() })];
    const { crypto } = fixture.environment;
    const own = await notesBuild(declared, crypto, {}, ["main"], {}, "2027.1.0");
    await submitRevision(fixture, id, own);
    await fixture.approve(id);
    await fixture.settle();
    expect({ released, own: await separated() }).toEqual({
        released: [null, null],
        own: ["ada", "ben"],
    });
});

test("leave the shared isolates of a package after one ended", async () => {
    // end the isolate of one account, and run every account of the space apart after it
    const { served, run, separated } = await openRelease();
    const ended = MachineError.of("ISOLATE_UNAVAILABLE", "isolate is unavailable: ended");
    const running = vi.spyOn(served, "run").mockRejectedValue(ended);
    const [, reason] = await refusal(run("ada"));
    running.mockRestore();
    expect({ reason, after: await separated() }).toEqual({
        reason: "ISOLATE_UNAVAILABLE",
        after: ["ada", "ben"],
    });
});

test("serve the earlier revision of a release the store refuses", async () => {
    // run the first release of notes
    const { fixture, approve } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const notes = await installNotes(fixture, ids.notes, await notesBuild(serving([main]), crypto));
    await fixture.simulation.idle();
    const read = async () => {
        // read what the space deploys and serves of notes, and which types its store serves
        await fixture.simulation.idle();
        const { deployed, current, conditions } = await readInstalled(fixture.database, notes.id);
        const store = await fixture.store();

        return {
            deployed: deployed?.id,
            current: current?.id,
            ready: conditions["ready"]?.reason,
            types: store.objects.map(({ name }) => name).filter((name) => TYPES.has(name)),
        };
    };
    const first = await read();
    const { telemetry } = fixture.simulation;
    const applies = () =>
        telemetry.spans.filter(({ name }) => name === "destack.space.serve.apply").length;

    // deploy a release whose cards read through folders without history
    const before = applies();
    const refused = await submitRevision(
        fixture,
        notes.id,
        await notesBuild(serving([main, ...refusedTypes()]), crypto),
    );
    const held = await read();
    const captured = fixture.takeRefusals().length;
    const applied = applies() - before;

    // restart the space, which serves the first release from its opening
    const opening = vi.spyOn(SpaceStore.prototype, "open");
    await fixture.restart({});
    const [, clients] = nth(opening.mock.calls, 0);
    const opened = clients
        .flatMap(({ declarations }) => declarations.filter(({ kind }) => kind === "object"))
        .map(({ description }) => description["name"]);
    opening.mockRestore();
    const restarted = await read();

    // deploy a release without them
    const titled = noteType({ body: field.string().optional(), title: field.string().optional() });
    const next = await submitRevision(
        fixture,
        notes.id,
        await notesBuild(serving([titled]), crypto),
    );
    await fixture.simulation.idle();
    await approve(notes.id);

    // expect the first release to serve until the next, the refused one applied once
    const unchanged = { ...first, deployed: refused.id, ready: "Refused" };
    expect({ first, held, captured, applied, opened, restarted, next: await read() }).toEqual({
        first: { ...first, current: first.deployed, ready: "Synced", types: ["note"] },
        held: unchanged,
        captured: 1,
        applied: 2,
        opened: ["note"],
        restarted: unchanged,
        next: { deployed: next.id, current: next.id, ready: "Synced", types: ["note"] },
    });
});

/** Restart a space with an engine that refuses a build's declarations, and read what it serves. */
async function restartRefusing(
    fixture: TestSpace,
    refused: BuildReader,
    id: Identifier<"installation">,
) {
    // refuse the build's declarations alone
    const { digest } = refused.manifest.lists.declarations;
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each reader
    const { declarations } = BuildReader.prototype;
    using _ = vi.spyOn(BuildReader.prototype, "declarations").mockImplementation(async function (
        this: BuildReader,
    ) {
        if (this.manifest.lists.declarations.digest === digest) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                "declaration 'note' is invalid: must have a package",
            );
        }

        return await declarations.call(this);
    });
    const refusals = await TestSpace.refusals(fixture.restart({}));

    // read what the space serves of the installation
    const { current, conditions } = await readInstalled(fixture.database, id);
    const { reason, message } = present(conditions["ready"], "the ready condition");
    const store = await fixture.store();

    return {
        current: current?.id,
        ready: [reason, message],
        health: (await fixture.space).health.reason,
        types: store.objects.map(({ name }) => name).filter((name) => TYPES.has(name)),
        refusals,
    };
}

test("serve the earlier revision of a release the engine refuses", async () => {
    // run a release of notes, and submit one whose change of a type waits for approval
    const { fixture } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const text = await notesBuild(serving([noteType({ size: field.string().optional() })]), crypto);
    const notes = await installNotes(fixture, ids.notes, text);
    await fixture.simulation.idle();
    const first = await readInstalled(fixture.database, notes.id);
    const number = noteType({ size: field.integer().optional() }, { version: "2026.10.0" });
    const build = await notesBuild(serving([number]), crypto);
    await submitRevision(fixture, notes.id, build);

    // restart with an engine that refuses the later one
    expect(await restartRefusing(fixture, build, notes.id)).toEqual({
        current: first.current?.id,
        ready: ["Synced", ""],
        health: "the space serves its installed set",
        types: ["note"],
        refusals: [
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                "declaration 'note' is invalid: must have a package",
            ],
        ],
    });
});

test.each([
    ["is lost", Object.assign(new Error("the connection is lost"), { code: "ECONNRESET" })],
    ["is not available", PackageError.of("FILE_UNAVAILABLE", "file is unavailable")],
])("keep an installation running while its build %s", async (_, failure) => {
    // run notes
    const { fixture } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const notes = await installNotes(fixture, ids.notes, await notesBuild(serving([main]), crypto));
    await fixture.simulation.idle();
    const first = await readInstalled(fixture.database, notes.id);

    // install a second app while reading the build of notes fails for a moment
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each partition
    const { root } = Space.prototype;
    let isLost = true;
    using reading = vi.spyOn(Space.prototype, "root").mockImplementation(async function (
        this: Space,
        packageId,
        image,
    ) {
        if (isLost && packageId === ids.package) {
            throw failure;
        }

        return await root.call(this, packageId, image);
    });
    const { build } = await recordBuild(fixture, await dependencyBuild(VAULT, crypto), []);
    const vault = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-0000000000f9");
    await insertInstallation(
        fixture.database,
        {
            id: vault,
            scope: ids.space,
            packageId: VAULT.id,
            name: "vault",
            source: { kind: "build", build },
            version: object.build.reference(ids.space, build),
            installer: fixture.owner.subject,
        },
        fixture.machine.clock.now(),
    );
    await fixture.simulation.sleep(3_000);

    // read what the space serves of both
    const read = async () => {
        const rows = [
            await readInstalled(fixture.database, notes.id),
            await readInstalled(fixture.database, vault),
        ];
        const store = await fixture.store();

        return {
            ready: rows.map((row) => row.conditions["ready"]?.reason),
            isKept: rows[0]?.current?.id === first.current?.id,
            types: store.objects.map(({ name }) => name).filter((name) => TYPES.has(name)),
            health: (await fixture.space).health.reason,
        };
    };
    const failing = await read();
    expect(reading.mock.calls.some(([packageId]) => packageId === ids.package)).toBe(true);
    isLost = false;

    // serve both, during the failure and after it
    await fixture.simulation.sleep(120_000);
    const both = {
        ready: ["Synced", "Synced"],
        isKept: true,
        types: ["note"],
        health: "the space serves its installed set",
    };
    expect([failing, await read()]).toEqual([both, both]);
});

test("open a space without an installation whose build the engine refuses", async () => {
    // run notes
    const { fixture } = await openSpace(TestRuntime);
    const build = await notesBuild(serving([main]), fixture.environment.crypto);
    const notes = await installNotes(fixture, ids.notes, build);
    await fixture.simulation.idle();

    // restart with an engine that refuses its build, which leaves it out and says why
    const why = "declaration 'note' is invalid: must have a package";
    expect(await restartRefusing(fixture, build, notes.id)).toEqual({
        current: undefined,
        ready: ["LoadFailed", why],
        health: "the space serves its installed set except notes",
        types: [],
        refusals: [
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                "cannot serve installation 'notes': its build did not open",
            ],
            ["BAD_REQUEST", "DEFINITION_INVALID", why],
        ],
    });

    // restart with an engine that reads it, which serves it again
    await fixture.restart({});
    const served = await readInstalled(fixture.database, notes.id);
    const store = await fixture.store();
    expect([
        served.conditions["ready"]?.reason,
        store.objects.map(({ name }) => name).filter((name) => TYPES.has(name)),
    ]).toEqual(["Synced", ["note"]]);
});

test("open a space without an installation whose build expired", async () => {
    // run notes with a note, and a second app
    const { fixture } = await openSpace(TestRuntime);
    const { crypto, clock } = fixture.environment;
    const notes = await installNotes(fixture, ids.notes, await notesBuild(serving([main]), crypto));
    const { build } = await recordBuild(fixture, await dependencyBuild(VAULT, crypto), []);
    const vault = Identifier.create("installation", fixture.environment);
    await insertInstallation(
        fixture.database,
        {
            id: vault,
            scope: ids.space,
            packageId: VAULT.id,
            name: "vault",
            source: { kind: "build", build },
            version: object.build.reference(ids.space, build),
            installer: fixture.owner.subject,
        },
        clock.now(),
    );
    await fixture.simulation.idle();
    const note = sql.relation("example__notes__note");
    const { packageId, type, scope, id: owner } = fixture.owner.subject;
    await fixture.database.transaction(async (transaction) => {
        await transaction.run(
            sql`INSERT INTO ${note}
                (id, scope, body, created_at, updated_at, owner_package_id, owner_type, owner_scope, owner_id)
                VALUES ('note-1', ${ids.space}, 'Milk', 0, 0, ${packageId}, ${type}, ${scope}, ${owner})`,
        );
    });

    // read what the space serves and stores of notes
    const read = async () => ({
        ready: [
            (await readInstalled(fixture.database, notes.id)).conditions["ready"]?.reason,
            (await readInstalled(fixture.database, vault)).conditions["ready"]?.reason,
        ],
        why: (await readInstalled(fixture.database, notes.id)).conditions["ready"]?.message,
        health: (await fixture.space).health.reason,
        bodies: (await fixture.database.all(sql`SELECT body FROM ${note}`)).map(({ body }) => body),
        states: ResourceState.applied(
            await object.Database.states(
                fixture.database.snapshot(),
                await object.Database.main(fixture.database.snapshot(), ids.space),
            ),
        ),
    });
    const before = await read();
    expect(before).toMatchObject({ ready: ["Synced", "Synced"], bodies: ["Milk"] });

    // expire the build of notes, and start the space again
    const { source } = await readInstalled(fixture.database, notes.id);
    const { table } = object.build;
    const built = source.kind === "build" ? source.build : undefined;
    const setExpired = async (expiredAt: number | null) => {
        await fixture.database.transaction(async (transaction) => {
            await transaction
                .update(table)
                .set({ expiredAt })
                .where(eq(table.id, present(built, "the build of notes")));
        });
    };
    await setExpired(clock.now());
    const refusals = await TestSpace.refusals(fixture.restart({}));
    const why = `build '${built}' not found`;
    expect(await read()).toEqual({
        ...before,
        ready: ["LoadFailed", "Synced"],
        why,
        health: "the space serves its installed set except notes",
    });
    expect(refusals).toEqual([
        [
            "NOT_FOUND",
            "BUILD_NOT_FOUND",
            "cannot serve installation 'notes': its build did not open",
        ],
        ["NOT_FOUND", "BUILD_NOT_FOUND", why],
    ]);

    // make the build live, which the space serves without another start
    const served = await fixture.space;
    await setExpired(null);
    await fixture.simulation.idle();
    expect(await read()).toEqual(before);
    expect(await fixture.space).toBe(served);
});

test("serve the earlier revision of a release that fails to start", async () => {
    // run the first release of notes, then lose the bundles of every later one
    const { fixture, approve } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const notes = await installNotes(fixture);
    await fixture.simulation.idle();
    const first = await readInstalled(fixture.database, notes.id);
    const lost = new Error("the bundle is lost");
    const bundle = vi.spyOn(fixture.machine.cache.store, "bundle").mockRejectedValue(lost);
    const read = async () => {
        // read what the space deploys and serves of notes, and whether it reports it
        const { deployed, current, conditions } = await readInstalled(fixture.database, notes.id);

        return {
            deployed: deployed?.id,
            current: current?.id,
            ready: [conditions["ready"]?.reason, conditions["ready"]?.message],
            health: (await fixture.space).health.reason,
        };
    };

    // deploy a second release, then find its bundles again
    const titled = noteType({ body: field.string().optional(), title: field.string().optional() });
    const next = await submitRevision(fixture, notes.id, await notesBuild([titled], crypto));
    await fixture.simulation.idle();
    await approve(notes.id);
    await fixture.simulation.idle();
    const held = await read();
    const captured = fixture.telemetry.take().map(({ message }) => message);
    bundle.mockRestore();
    await fixture.simulation.sleep(60_000);
    await fixture.simulation.idle();

    // expect the first release to serve until the second one starts
    expect({ held, captured, started: await read() }).toEqual({
        held: {
            deployed: next.id,
            current: first.desired?.id,
            ready: ["StartFailed", lost.message],
            health: "the space serves its installed set except notes",
        },
        captured: ["cannot serve installation 'notes': its server did not start"],
        started: {
            deployed: next.id,
            current: next.id,
            ready: ["Synced", ""],
            health: "the space serves its installed set",
        },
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

    // rebind the files a millisecond later to a second bucket of the same declaration
    await fixture.simulation.sleep(1);
    const { owned, archived } = await archiveBucket(fixture);
    await selectBinding(fixture, notes.id, "files", { type: "bucket", id: archived });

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
            [nth(deployed, 0).id, owned],
            [nth(deployed, 1).id, archived],
        ],
    });
});

test("refuse a build without outputs", async () => {
    // install notes with its workload only in a bun output
    const { fixture } = await openSpace(TestRuntime, { runtime: "browser" });
    const { database } = fixture;
    const notes = await installNotes(
        fixture,
        ids.notes,
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );

    // refuse deploying it on a machine without that output's runtime
    const message = "workloads main have no output on browser";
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
    // link the boxes the machine ships at 2026.10.0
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
    const { fixture } = await openSpace(TestRuntime, { builtins: [linked] });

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
        const installed = await readInstalled(fixture.database, notes.id);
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

    // move it to a build with a handler of its note type, built without the workload running it
    const handled = declaring(
        {
            notes: { packageId: ids.package, type: "note" },
        },
        {},
    );
    const handler: Declaration = {
        kind: "handler",
        definer: PackageVersion.of(objectPackage),
        name: "note",
        description: {
            type: { packageId: ids.package, type: "note" },
            phases: { create: ["handle"] },
        },
    };
    await recordBuild(
        fixture,
        await notesBuild([main, handled, handler], fixture.environment.crypto),
    );
    const handlers = await refusedNow();

    // move it to a build declaring a mount, built without any workload
    const mounted = declaring({}, { inbox: { path: "/inbox" } });
    await recordBuild(
        fixture,
        await notesBuild([main, mounted], fixture.environment.crypto, {}, []),
    );
    const mounts = await refusedNow();

    // move it to a build listing a page type, which it does not export
    const listed = declaring({ pages: { packageId: ids.package, type: "page" } }, {});
    await recordBuild(fixture, await notesBuild([main, listed], fixture.environment.crypto));
    const objects = await refusedNow();

    // refuse each, deploying nothing and reporting why on the installation
    const of = (at: typeof databases) => ({
        deployments: at.deployments,
        refused: at.refused,
        synced: Object.values(causeOf(installation, at.installed)),
    });
    expect({
        databases: of(databases),
        handlers: of(handlers),
        mounts: of(mounts),
        objects: of(objects),
    }).toEqual({
        databases: refusedAs(
            "DATABASE_BLOCKED",
            `${ids.package} declares the databases archive: the space's main database keeps every installation's tables`,
        ),
        handlers: refusedAs(
            "HANDLER_BLOCKED",
            `${notesPackage.name} has handlers, but its build's workloads do not run them`,
        ),
        mounts: refusedAs(
            "MOUNT_BLOCKED",
            `${notesPackage.name} declares mounts, but its build's workloads do not answer them`,
        ),
        objects: refusedAs(
            "BUILD_BLOCKED",
            `cannot deploy '${notesPackage.name}': missing export of object 'page'`,
        ),
    });
});

test("run workloads with their capabilities", async () => {
    // install notes with four capabilities, whose workload asks for every host on its own
    const { fixture, runtime } = await openSpace(TestRuntime);
    const { database } = fixture;
    const base = Sandbox.parse({ run: { commands: ["git"] } });
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                history: { reason: t`Read your changes`, on: "install", sandbox: base },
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
        await notesBuild([main, request], fixture.environment.crypto, {
            network: { connect: ["*"] },
        }),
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

test("start the handler of a first install with its first request, an update's at once", async () => {
    // build a package with a handler workload at two versions
    const { fixture, runtime, approve } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const handlerBuild = async (version: string) => {
        const handlerWorkload = { ...mainWorkload, kind: "handler" as const };
        const outputs = fixtureOutputs({
            server: {
                runtime: "bun",
                emit: true,
                workloads: { handler: handlerWorkload },
                views: {},
            },
        });
        const declared = [
            {
                kind: "package",
                kindPackageId: objectPackage.id,
                module: "src/resource.ts",
                name: "notes",
                description: requesting({}).description,
            },
        ];

        return await MemoryBuild.of({ ...notesPackage, version }, declared, crypto, {
            outputs,
            ...describedBuild(declared, outputs),
        });
    };

    // install it first, with no running version to protect
    const notes = await installNotes(fixture, ids.notes, await handlerBuild("2026.9.0"));
    await fixture.simulation.idle();
    const firstInstalled = await readInstalled(fixture.database, notes.id);
    const firstStandby = present(runtime.started[0], "first handler start").isStandby;

    // update it, starting the new handler at once
    await submitRevision(fixture, notes.id, await handlerBuild("2026.10.0"));
    await fixture.simulation.idle();
    await approve(notes.id);
    await fixture.simulation.idle();
    const secondStandby = present(runtime.started[1], "updated handler start").isStandby;

    expect({
        firstStandby,
        firstServed: firstInstalled.current?.id === firstInstalled.desired?.id,
        firstProgress: object.installation.progress(firstInstalled),
        secondStandby,
    }).toEqual({
        firstStandby: true,
        firstServed: true,
        firstProgress: "current",
        secondStandby: false,
    });
});
