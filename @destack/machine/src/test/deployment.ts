import { installation } from "@destack/installation/object";
import {
    SERVER_EXPORT,
    InstallationKind,
    type BindingTarget,
    defineObject,
    field,
    type Field,
    type ObjectDefinition,
    ObjectDescription,
    shareable,
} from "@destack/object";
import { and, eq, isNull, ne } from "@destack/db";
import {
    defineKind,
    type Kind,
    type Provisioning,
    Sandbox,
    PackageVersion,
} from "@destack/package";
import type { Crypto } from "@destack/environment";
import objectHandle from "@destack/object/package";
import { MemoryBuild } from "@destack/package/manifest";
import { testIdentity, describedBuild } from "@destack/object/test";
import { RequestId } from "@destack/sync";
import type { DatabaseConnection } from "@destack/db/database";
import { Identifier, nth, present, schema } from "@destack/schema";
import { type GrantDeclaration } from "@destack/access";
import { space, HOME_INSTALLATION } from "@destack/account/object";
import type { ServerRuntime } from "@destack/package/runtime";
import { BuildReader, BuildManifest } from "@destack/package/manifest";
import * as object from "@destack/installation/object";
import type { InstanceExit, InstanceSpec } from "../runtime/index.ts";
import {
    readInstalled,
    fixtureOutputs,
    ids,
    insertInstallation,
    TestRuntime,
    TestSpace,
    type SpaceFixtureOptions,
    workload,
    causeOf,
} from "./index.ts";
import { argument, plural, t } from "@destack/locale";
import installationPackage from "@destack/installation/package";

/** The notes package the scenarios install. */
export const notesPackage = PackageVersion.parse({
    id: ids.package,
    name: "@example/notes",
    version: "2026.9.0",
});

/** The package defining object types, resource kinds and triggers. */
export const objectPackage = PackageVersion.parse({
    id: objectHandle.id,
    name: "@destack/object",
    version: "2026.9.0",
});

/** The main workload of the notes build. */
export const mainWorkload = { ...workload, resources: [] };

/** A package an application depends on, which its space may lack. */
export const VAULT = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000f2",
    name: "@example/vault",
    version: "2026.9.0",
});

/** A declaration of the notes build: a resource of its kind, or another kind's with its definer. */
export type Declaration = (
    | {
          /** The provisioned kind of the resource. */
          readonly resource: Kind<schema.Schema, Provisioning>;
      }
    | {
          /** The declaration kind. */
          readonly kind: "package" | "handler" | "trigger" | "object" | "setting";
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
export const VaultKind = defineKind(
    { name: "vault", provisioned: { spec: schema.object({}) } },
    { package: objectPackage },
);

/** Connections, which no server here serves. */
export const ConnectionKind = defineKind(
    { name: "connection", provisioned: { spec: schema.object({}), management: "external" } },
    { package: objectPackage },
);

/** Declare the notes package's note type with some fields, as the object package describes it. */
export function noteType(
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
export const main = noteType({ body: field.string().optional() });

/** The tasks binding, calling an installation of the notes package. */
export const tasks: Declaration = {
    resource: InstallationKind,
    name: "tasks",
    description: { name: "tasks", spec: { package: ids.package } },
};

/** Write an installable build of another package: its description, a space type and a server. */
export async function dependencyBuild(owner: PackageVersion, crypto: Crypto): Promise<BuildReader> {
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

    // bundle a minimal server export for the dependency build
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
        ...describedBuild(declared, outputs),
        outputs,
    });
}

/** The notes package's declaration, requesting permissions by scope and a sandbox. */
export function requesting(grants: GrantDeclaration, sandbox: Sandbox = {}): Declaration {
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
            capabilities: {
                main: { reason: testIdentity.description, on: "install", grants, sandbox },
            },
            errors: [],
        },
    };
}

/** Write the notes build: its workloads in bun and workerd outputs, asking for a sandbox. */
export async function notesBuild(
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
        sandbox,
        resources: declared
            .filter((entry) => "resource" in entry)
            .map((entry) => ({
                packageId: ids.package,
                name: entry.name,
            })),
    };
    const output = (runtime: string) => ({
        runtime,
        emit: true,
        workloads: Object.fromEntries(workloads.map((name) => [name, used])),
        views: {},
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
    // bundle a minimal server export for the dependency build
    const outputs = fixtureOutputs({ server: output("bun"), worker: output("workerd") });
    const built = await MemoryBuild.of({ ...notesPackage, version }, listed, crypto, {
        outputs,
        requires,
        ...describedBuild(listed, outputs),
    });

    return built;
}

/** A runtime that counts attempts of a runner that exits before serving. */
export class FailingRuntime extends TestRuntime {
    /** The starts attempted. */
    attempts = 0;

    /** Fail to start. */
    override async start(): Promise<void> {
        this.attempts += 1;
        throw new Error("runner exited before serving");
    }
}

/** A runtime whose starts never end. */
export class StalledRuntime extends TestRuntime {
    /** Record a run started, never ending its start. */
    override async start(run: InstanceSpec): Promise<void> {
        await super.start(run);
        await Promise.withResolvers<void>().promise;
    }
}

/** A runtime whose first start fails, and whose running instances exit when told. */
export class ExitingRuntime extends TestRuntime {
    /** The starts attempted. */
    attempts = 0;
    /** The exit of each running instance. */
    readonly #exits = new Map<string, PromiseWithResolvers<InstanceExit>>();

    /** Fail the first start, and run the later ones until they exit. */
    override async start(run: InstanceSpec): Promise<void> {
        // fail the first start attempt and track later runs until exit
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
export async function installNotes(
    fixture: TestSpace,
    id: Identifier<"installation"> = ids.notes,
    build?: BuildReader,
    builds: readonly BuildReader[] = [],
) {
    // record the build and insert the notes installation row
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
export function installations(fixture: TestSpace) {
    return fixture.as(fixture.owner.subject).client(installationPackage).installation;
}

/** Record a build that each installation of its package moves to, and let the space deploy it. */
export async function recordBuild(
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
export async function submitRevision(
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
export async function openSpace<Runtime extends TestRuntime>(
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
export async function selectBinding(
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

/** Insert an unmanaged copy of the space's first bucket, and answer both. */
export async function archiveBucket(fixture: TestSpace) {
    // read the bucket, then insert its copy under another name
    const { database } = fixture;
    const owned = nth(await database.select().from(object.bucket.table), 0);
    const now = fixture.machine.clock.now();
    const inserted = await database.transaction(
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
                    managerObject: null,
                    createdAt: now,
                    updatedAt: now,
                })
                .returning(),
    );

    return { owned: owned.id, archived: nth(inserted, 0).id };
}

/** Read the revision a deployment runs. */
export async function revisionOf(
    database: DatabaseConnection,
    id: Identifier<"installation-revision">,
) {
    const [revision] = await database
        .select()
        .from(object.installationRevision.table)
        .where(eq(object.installationRevision.table.id, id));

    return present(revision, `revision ${id}`);
}

/** Read the space's live applications by name, with why each is there. */
export async function applications(
    database: DatabaseConnection,
): Promise<(readonly [string, string])[]> {
    return (await applicationRows(database)).map((row) => [row.name, row.kind] as const);
}

/** Read the space's live installations, its Home left out, ordered by name. */
export async function applicationRows(database: DatabaseConnection) {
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
export async function deployments(fixture: TestSpace) {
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
export async function instances(fixture: TestSpace) {
    // list every instance, keeping the ones of the listed deployments
    const kept = new Set((await deployments(fixture)).map((row) => row.id));
    const rows = await fixture
        .as(fixture.owner.subject)
        .client(installationPackage)
        .instance.findMany({ scope: fixture.id, orderBy: { createdAt: "asc", id: "asc" } });

    return rows.filter((row) => kept.has(row.deployment.id));
}

/** Read how far an installation is, with what its reason says. */
export async function readiness(database: DatabaseConnection, id: Identifier<"installation">) {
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

/** Read an installation's deployed generation, and its cause's reason and message. */
export function readyOf(installed: Awaited<ReturnType<typeof readInstalled>>) {
    const { reason, message } = causeOf(installation, installed);

    return [installed.conditions[object.DEPLOYED_CONDITION]?.observedGeneration, reason, message];
}
