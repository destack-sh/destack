import {
    installation,
    build,
    DEPLOYED_CONDITION,
    Build,
    deployment,
    installationRevision,
    instance,
    Installation,
    type InstallationRevision,
    databaseState,
} from "@destack/installation/object";
import type { Environment } from "@destack/environment";
import { type Database, eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { testSimulation } from "@destack/object/test";
import { Digest, Identifier, present, schema } from "@destack/schema";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { release } from "@destack/registry/object";
import { type InstallationSource, type Resource, SYNCED } from "@destack/object";
import type { PackageId } from "@destack/package";
import { account, HOME_INSTALLATION, space } from "@destack/account/object";
import { ids, spaceDatabase } from "./space.ts";
import { onTestFinished } from "@destack/test";
import { INSTALLATIONS } from "@destack/account/test";
import { workload } from "./build.ts";
import type { Machine } from "../machine/machine.ts";

/** Open a migrated space database with the space's scope and row, in a world of its own. */
export async function openSpaceDatabase(declared: Database = spaceDatabase): Promise<{
    readonly database: DatabaseConnection;
    readonly crypto: Environment["crypto"];
    readonly now: number;
}> {
    // open the space's database
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(declared, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const now = world.clock.now();

    // record the account in the universe and the space inside it
    await database.transaction(async (transaction) => {
        await transaction.insert(Scope.table).values({
            scope: ids.account,
            parent: Scope.universe.id,
            ancestors: [Scope.universe.id],
            partition: Scope.universe.id,
            packageId: account.package.id,
            type: account.name,
        });
        await transaction.insert(Scope.table).values({
            scope: ids.space,
            parent: ids.account,
            ancestors: [ids.account, Scope.universe.id],
            partition: ids.space,
            packageId: space.package.id,
            type: space.name,
        });
        await transaction.insert(space.table).values(
            Table.completeRow(
                space.table,
                Table.values(space.table, {
                    id: ids.space,
                    scope: ids.account,
                    name: "notes",
                    title: "notes",
                    installations: INSTALLATIONS,
                    createdAt: now,
                    updatedAt: now,
                }),
            ),
        );
    });

    return { database, crypto: world.crypto, now };
}

/** Record an installed package by its source and the row it resolves to. */
export async function insertInstallation(
    database: DatabaseConnection,
    installed: {
        readonly id: Identifier<"installation">;
        readonly scope: Identifier<"space">;
        readonly packageId: PackageId;
        readonly name: string;
        readonly source: InstallationSource;
        readonly version: ObjectReference | undefined;
        readonly installer: Subject;
    },
    now: number,
): Promise<Installation> {
    // write the installation following its source, by the installer
    const { id, scope, packageId, name, source, version, installer } = installed;
    const record = {
        id,
        scope,
        createdAt: now,
        updatedAt: now,
        createdBy: Subject.object(installer),
        updatedBy: Subject.object(installer),
    };

    return await database.transaction(async (transaction) => {
        // write the source, the row it resolves to, and a branch's directory
        const [inserted] = await transaction
            .insert(installation.table)
            .values(
                Table.completeRow(
                    installation.table,
                    Table.values(installation.table, {
                        ...record,
                        packageId,
                        name,
                        source,
                        version: version ?? null,
                        trust: "untrusted",
                    }),
                ),
            )
            .returning();

        return Table.record(installation.table, present(inserted, `the installation ${id}`));
    });
}

/** Write a desired state of a space's main database. */
export async function insertState(
    database: DatabaseConnection,
    main: Pick<Resource, "id" | "scope">,
    state: Digest,
    status: "pending" | "applied",
    now: number,
): Promise<void> {
    await database.transaction(async (transaction) => {
        await transaction.insert(databaseState.table).values(
            Table.completeRow(
                databaseState.table,
                Table.values(databaseState.table, {
                    id: databaseState.generateId(database.state.environment),
                    scope: main.scope,
                    createdAt: now,
                    updatedAt: now,
                    resource: { id: main.id },
                    state,
                    phase: "active",
                    status,
                }),
            ),
        );
    });
}

/** Read an installation. */
export async function readInstalled(
    database: DatabaseConnection,
    id: Identifier<"installation">,
): Promise<Installation> {
    const [row] = await database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, id));

    return Table.record(installation.table, present(row, `the installation ${id}`));
}

/** The reason and message a stack refusal records on an installation. */
export function refusedWith(reason: string, message: string): readonly [string, string] {
    return [reason, `@destack/installation ${reason}: ${message}`];
}

/** Read the space's Home, installed at its creation. */
export async function readHome(database: DatabaseConnection): Promise<Installation> {
    const [home] = await database
        .select()
        .from(installation.table)
        .where(eq(installation.table.name, HOME_INSTALLATION));

    return Table.record(installation.table, present(home, "the space's Home"));
}

/** Record a release as a space's build, pulled and succeeded. */
export async function insertRelease(
    database: DatabaseConnection,
    scope: Identifier<"space">,
    released: { readonly package: PackageId; readonly version: string; readonly image: Digest },
    outputs: readonly string[],
    machine: Machine,
): Promise<{ readonly id: Identifier<"build">; readonly image: Digest }> {
    // answer the space's live build of the release
    const { image } = released;
    const source = { kind: "release" as const, ...released };
    const live = await Build.find(database.snapshot(), scope, {
        source,
        outputs: null,
        version: null,
        ...machine.toolchain,
    });
    if (live !== undefined) {
        return { id: live.id, image };
    }

    // else record the build succeeded at the release's image
    const now = machine.clock.now();
    const id = Identifier.create("build", machine.environment);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values({
                id,
                scope,
                source,
                key: Build.key({
                    source,
                    outputs: null,
                    version: null,
                    ...machine.toolchain,
                }),
                outputs: [...outputs],
                state: "succeeded",
                image,
                startedAt: now,
                finishedAt: now,
                createdAt: now,
                updatedAt: now,
            }),
    );
    await insertBuildScope(database, scope, id);

    return { id, image };
}

/** Insert a build's own scope inside its space's. */
export async function insertBuildScope(
    database: DatabaseConnection,
    spaceId: Identifier<"space">,
    buildId: Identifier<"build">,
): Promise<void> {
    const [spaceScope] = await database
        .select()
        .from(Scope.table)
        .where(eq(Scope.table.scope, spaceId));
    const parent = present(spaceScope, `the scope of ${spaceId}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values({
                scope: buildId,
                parent: spaceId,
                ancestors: [spaceId, ...parent.ancestors],
                partition: parent.partition,
                packageId: build.package.id,
                type: build.name,
            }),
    );
}

/** A release row of the notes package, followed and never resolved by database tests. */
export const NOTES_RELEASE = release.reference(
    Scope.universe.id,
    "release-01996ab0-0000-7000-8000-0000000000e3",
);

/** The notes installation's one running instance. */
export const NOTES_INSTANCE = schema
    .identifier("instance")
    .parse("instance-01996ab0-0000-7000-8000-0000000000e2");

/** Install the notes release in the space and run one instance of it, answering the instance. */
export async function runNotes(
    database: DatabaseConnection,
    released: {
        readonly id: Identifier<"build">;
        readonly recorded: Pick<InstallationRevision, "release" | "declarations">;
    },
    followed: { readonly source: InstallationSource; readonly version: ObjectReference },
    installer: Subject,
    environment: Environment,
): Promise<Identifier<"instance">> {
    // install the release, deploy it and run its instance
    const revisionId = await installNotes(database, released, followed, installer, environment);
    await deployNotes(database, revisionId, environment);

    return NOTES_INSTANCE;
}

/** Install the notes package in the space, following its release's revision. */
async function installNotes(
    database: DatabaseConnection,
    released: {
        readonly id: Identifier<"build">;
        readonly recorded: Pick<InstallationRevision, "release" | "declarations">;
    },
    followed: { readonly source: InstallationSource; readonly version: ObjectReference },
    installer: Subject,
    environment: Environment,
): Promise<Identifier<"installation-revision">> {
    // record the notes installation in the space, at the world's time
    const now = environment.clock.now();
    const notes = { id: ids.notes, scope: ids.space, packageId: ids.package, name: "notes" };
    await insertInstallation(database, { ...notes, ...followed, installer }, now);

    // follow the installation's release
    const revisionId = Identifier.create("installation-revision", environment);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(installationRevision.table).values({
                id: revisionId,
                scope: ids.space,
                createdAt: now,
                updatedAt: now,
                installationId: ids.notes,
                buildId: released.id,
                dependencies: [],
                states: {},
                ...released.recorded,
                generation: 1,
                bindings: [],
                requirements: [],
                digest: Digest.parse("e".repeat(64)),
            }),
    );
    // observe it deployed at its first generation
    const deployed = {
        status: "true",
        reason: SYNCED,
        message: "",
        observedGeneration: 1,
        changedAt: now,
    } as const;
    await database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ desiredId: revisionId, conditions: { [DEPLOYED_CONDITION]: deployed } })
            .where(eq(installation.table.id, ids.notes));
    });

    return revisionId;
}

/** Deploy the notes installation's revision and run one instance of it. */
async function deployNotes(
    database: DatabaseConnection,
    revisionId: Identifier<"installation-revision">,
    environment: Environment,
): Promise<void> {
    // deploy the revision at the world's time
    const now = environment.clock.now();
    const record = { scope: ids.space, createdAt: now, updatedAt: now };
    const deploymentId = Identifier.create("deployment", environment);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(deployment.table).values({
                ...record,
                id: deploymentId,
                installationId: ids.notes,
                packageId: ids.package,
                installationRevisionId: revisionId,
                output: "server",
                workload: "main",
                runtime: "bun",
                release: "2026.9.0",
                description: workload,
                activatedAt: now,
            }),
    );

    // run one instance of it
    const machineId = schema
        .identifier("machine")
        .parse("machine-01996ab0-0000-7000-8000-0000000000e1");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(instance.table).values({
                ...record,
                id: NOTES_INSTANCE,
                deploymentId,
                machineScope: Scope.universe.id,
                machineId,
                status: "running",
                observedAt: now,
                startedAt: now,
            }),
    );
}
