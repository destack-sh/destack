import {
    ChannelName,
    PackageDirectory,
    defineObject,
    field,
    LATEST_CHANNEL,
    type ResultsOf,
} from "@destack/object";
import { and, desc, eq, isNull, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { none, principal, through } from "@destack/access";
import { PackageId, PackageRelease } from "@destack/package";
import type { Call } from "@destack/sync";
import {
    canonicalize,
    Commit,
    Digest,
    type Identifier,
    present,
    schema,
    Version,
} from "@destack/schema";
import { space, AccountReference } from "@destack/account/object";
import { Failure } from "@destack/error";
import { installationRevision } from "./revision.ts";
import { InstallationError } from "../error/index.ts";
import { argument, plural, t } from "@destack/locale";
import { defineJob, defineWorkflow } from "@destack/workflow";

/** The succeeded builds a space retains per package source: ten builds of about 1 MB keep 10 MB. */
export const RETAINED_BUILDS = 10;

/** Where a build stands: compiling, or finished one of three ways. */
export const BUILD_STATES = ["running", "succeeded", "failed", "cancelled"] as const;

/** The states of a live build, which a creation of its key answers: a failed build is rebuilt. */
export const LIVE_BUILD_STATES = ["running", "succeeded"] as const;

/** The states of a build that ended. */
export const FINISHED_BUILD_STATES = ["succeeded", "failed", "cancelled"] as const;

/** The source a build has: a commit, a release, or a computer's checkout. */
export const BuildSource = schema.discriminatedUnion("kind", [
    schema.object({
        /** Committed repository history. */
        kind: schema.literal("commit"),
        /** The registered repository retaining the commit. */
        repository: schema.identifier("repository"),
        /** The complete Git commit object identifier. */
        commit: Commit,
        /** The package directory within the repository. */
        directory: PackageDirectory,
    }),
    schema.object({
        /** A published release, pulled from its registry rather than compiled here. */
        kind: schema.literal("release"),
        /** The released package. */
        package: PackageId,
        /** The released version. */
        version: Version,
        /** The digest of the release's image: its build and every build it runs with. */
        image: Digest,
    }),
    schema.object({
        /** A computer's working tree. */
        kind: schema.literal("checkout"),
        /** The computer holding the checkout. */
        machine: schema.identifier("machine"),
        /** The checkout. */
        checkout: schema.identifier("checkout"),
        /** The package of the checkout's member compiled. */
        package: PackageId,
        /** The digest of the declarations the machine serves from the checkout. */
        declarations: Digest,
    }),
]);
/** The source a build has. */
export type BuildSource = schema.Infer<typeof BuildSource>;

/** What a build's compile answers: the image stored and the outputs it compiled. */
export const CompileOutput = schema.object({
    /** The digest of the stored image. */
    image: Digest,
    /** The outputs compiled. */
    outputs: schema.array(schema.string().min(1)).min(1),
});
/** What a build's compile answers. */
export type CompileOutput = schema.Infer<typeof CompileOutput>;

/** One compilation of a package's source into a stored build, which its compile run fills. */
export const build = defineObject(
    {
        name: "build",
        plural: "builds",
        title: t`${plural(argument("count"), { one: "build", other: "builds" })}`,
        restore: "missing",
        scope: space,
        fields: {
            /** The source compiled. */
            source: field.json(BuildSource),
            /** The outputs, by the names the exports imply; every one while absent. */
            outputs: field.json(schema.array(schema.string().min(1))).optional(),

            /** Where the build stands. */
            state: field.enum(BUILD_STATES),
            /** The version the build releases its package at, absent for a development build. */
            version: field.string(Version).optional(),
            /** The canonical form of the source, outputs and version, one live build's each. */
            key: field.string(),
            /** The commit of a commit build, which the followers of its references join on. */
            commit: field.string(Commit).optional(),
            /** The checkout of a checkout build, which installations selecting it resolve by. */
            checkout: field.string(schema.identifier("checkout")).optional(),
            /** The machine compiling a commit or checkout build. */
            runner: field.reference(principal.machine).optional(),
            /** The stored build's image once succeeded, kept until retention expires it. */
            image: field.blob({ while: { expiredAt: { isNull: true } } }).optional(),
            /** Why the build failed, once failed. */
            failure: field.json(Failure).optional(),
            /** The start of the build's run, in UTC epoch milliseconds. */
            startedAt: field.time(),
            /** The finish, in UTC epoch milliseconds. */
            finishedAt: field.time().optional(),
            /** When retention removed the succeeded build's files, in UTC epoch milliseconds. */
            expiredAt: field.time().optional(),
        },
        constraints: {
            state: { kind: "index", on: ["state"] },
            live: { kind: "index", on: ["scope", "expiredAt", "state"] },
            source: {
                kind: "index",
                on: ["scope", "key"],
                unique: true,
                where: { state: { in: [...LIVE_BUILD_STATES] }, expiredAt: { isNull: true } },
            },
            image: {
                kind: "check",
                condition: {
                    OR: [
                        { state: "succeeded", image: { isNotNull: true } },
                        { state: { ne: "succeeded" }, image: { isNull: true } },
                    ],
                },
            },
            failure: {
                kind: "check",
                condition: {
                    OR: [
                        { state: "failed", failure: { isNotNull: true } },
                        { state: { ne: "failed" }, failure: { isNull: true } },
                    ],
                },
            },
            runner: {
                kind: "check",
                condition: {
                    OR: [
                        { commit: { isNotNull: true }, runner: { isNotNull: true } },
                        { checkout: { isNotNull: true }, runner: { isNotNull: true } },
                        {
                            commit: { isNull: true },
                            checkout: { isNull: true },
                            runner: { isNull: true },
                        },
                    ],
                },
            },
            expiry: {
                kind: "check",
                condition: { OR: [{ expiredAt: { isNull: true } }, { state: "succeeded" }] },
            },
            outputs: {
                kind: "check",
                condition: {
                    OR: [
                        { outputs: { isNotNull: true } },
                        { state: { in: ["running", "failed", "cancelled"] } },
                    ],
                },
            },
            finish: {
                kind: "check",
                condition: {
                    OR: [
                        {
                            state: { in: ["succeeded", "failed", "cancelled"] },
                            finishedAt: { isNotNull: true },
                        },
                        {
                            state: { notIn: ["succeeded", "failed", "cancelled"] },
                            finishedAt: { isNull: true },
                        },
                    ],
                },
            },
        },
        container: "scope",
        access: {
            permissions: {
                read: through("scope", "read"),
                create: none(),
                write: none(),
                push: none(),
            },
        },
    },
    (method) => ({
        create: method.create({
            fields: ["source", "outputs", "version", "runner"],
            onConflict: { key: "source" },
        }),
        cancel: method.update({ fields: [] }),
        update: method.update({ visibility: "package" }),
        /** Publish the succeeded build and its unpublished dependencies for the caller. */
        publish: method.mutation({
            title: t.context("action")`Publish`,
            success: t`${argument("objects")} published`,
            failure: t`Could not publish ${argument("objects")}`,
            icon: "upload",
            permission: "push",
            input: schema.object({
                /** The account publishing the build's package. */
                account: AccountReference,
                /** The channel each release moves, latest unless named. */
                channel: ChannelName.default(LATEST_CHANNEL),
            }),
            output: schema.object({ releases: schema.array(PackageRelease) }),
            prepared: schema.object({ releases: schema.array(PackageRelease) }),
        }),
    }),
);

/** What a build is keyed by: its source, outputs, version, compiling Destack release and layer. */
export interface BuildKey {
    /** The source compiled. */
    readonly source: BuildSource;
    /** The outputs compiled, null for every one. */
    readonly outputs: readonly string[] | null;
    /** The version released, null for a development build. */
    readonly version: string | null;
    /** The Destack release whose toolchain compiles it, so a platform upgrade builds again. */
    readonly destack: string;
    /** The layer of builtin files its image relies on, so a new distribution builds again. */
    readonly layer: Digest | null;
}

/** A build's state with the image and failure the table's checks require of it. */
export type BuildState =
    | { readonly state: "succeeded"; readonly image: Digest; readonly failure: null }
    | { readonly state: "failed"; readonly image: null; readonly failure: Failure }
    | {
          readonly state: "running" | "cancelled";
          readonly image: null;
          readonly failure: null;
      };

/** One recorded build: a succeeded build has its image, a failed build its failure. */
export type Build = Omit<SelectRecord<typeof build.table>, keyof BuildState> & BuildState;

/** What build retention retains and drops. */
export interface BuildRetention {
    /** The images of the retained builds, releases among them. */
    readonly retained: ReadonlySet<Digest>;
    /** The unexpired builds retention drops. */
    readonly expired: readonly {
        readonly id: Identifier<"build">;
        readonly scope: Identifier<"space">;
    }[];
}

/** The builds a space has: compiled from a commit, or pulled as a release. */
export const Build = {
    /** Narrow a build row by its state, failing on a row the table's checks refuse. */
    of<Row extends Pick<SelectRecord<typeof build.table>, "id" | keyof BuildState>>(
        row: Row,
    ): Omit<Row, keyof BuildState> & BuildState {
        const { state, image, failure } = row;

        // accept a succeeded build with its image
        if (state === "succeeded" && image !== null && failure === null) {
            return { ...row, state, image, failure };
        }
        // accept a failed build with its failure
        else if (state === "failed" && image === null && failure !== null) {
            return { ...row, state, image, failure };
        }
        // accept an unfinished or cancelled build without either
        else if (
            state !== "succeeded" &&
            state !== "failed" &&
            image === null &&
            failure === null
        ) {
            return { ...row, state, image, failure };
        }
        // refuse a row the table's checks refuse
        else {
            throw new TypeError(
                `build '${row.id}' is '${state}' with a mismatched image or failure`,
            );
        }
    },

    /** Report whether a build ended. */
    isFinished(entry: Pick<SelectRecord<typeof build.table>, "state">): boolean {
        return FINISHED_BUILD_STATES.some((state) => state === entry.state);
    },

    /** Read a build's image. */
    image(
        entry: Pick<SelectRecord<typeof build.table>, "id" | "expiredAt" | keyof BuildState>,
    ): Digest {
        // read a succeeded build's image until retention removes its files
        const narrowed = Build.of(entry);
        if (narrowed.state === "succeeded" && narrowed.expiredAt === null) {
            return narrowed.image;
        }
        // refuse an expired build
        else if (narrowed.state === "succeeded") {
            throw InstallationError.of("BUILD_NOT_FOUND", `build '${narrowed.id}' not found`);
        }
        // refuse a failed build with its failure
        else if (narrowed.state === "failed") {
            throw Failure.error(narrowed.failure);
        }
        // refuse a build without an image
        else {
            throw InstallationError.of(
                "BUILD_UNAVAILABLE",
                `build '${narrowed.id}' is unavailable: '${narrowed.state}'`,
            );
        }
    },

    /** Find the running or succeeded build of a source, its outputs and version in a space. */
    async find(
        snapshot: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        keyed: BuildKey,
    ): Promise<Build | undefined> {
        const found = await snapshot.read(build.table).findFirst({
            where: {
                scope: spaceId,
                key: Build.key(keyed),
                state: { in: [...LIVE_BUILD_STATES] },
                expiredAt: { isNull: true },
            },
        });

        return found === undefined ? undefined : Build.of(found);
    },

    /** Find the latest uncancelled build of a source, its outputs and version in a space. */
    async latest(
        snapshot: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        keyed: BuildKey,
    ): Promise<Build | undefined> {
        const found = await snapshot.read(build.table).findFirst({
            where: { scope: spaceId, key: Build.key(keyed), state: { ne: "cancelled" } },
            orderBy: { id: "desc" },
        });

        return found === undefined ? undefined : Build.of(found);
    },

    /** Write the canonical form of a source, its outputs and version, the key of its live build. */
    key(keyed: BuildKey): string {
        const { source, outputs, version, destack, layer } = keyed;

        return canonicalize({ source, outputs, version, destack, layer });
    },

    /** Require a space's build with its image, as a revision evaluates it. */
    async require(
        snapshot: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        buildId: Identifier<"build">,
    ): Promise<SelectRecord<typeof build.table> & { readonly image: Digest }> {
        // require the space's build, refusing one without its files
        const found = await Build.get(snapshot, spaceId, buildId);

        return { ...found, image: Build.image(found) };
    },

    /** Read a space's build in any state, refusing one the space does not have. */
    async get(
        snapshot: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        buildId: Identifier<"build">,
    ): Promise<Build> {
        const [found] = await snapshot
            .read(build.table)
            .findMany({ where: { scope: spaceId, id: buildId } });
        if (found === undefined) {
            throw InstallationError.of("BUILD_NOT_FOUND", `build '${buildId}' not found`);
        }

        return Build.of(found);
    },

    /** Find a space's recorded build of a package release by version, reusing pre-read builds. */
    async findRelease(
        reader: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
        packageId: PackageId,
        version: string,
        builds?: readonly Build[],
    ): Promise<Build | undefined> {
        // reuse pre-read live builds when provided, else read the space's live succeeded builds
        const candidates =
            builds ??
            (
                await reader.read(build.table).findMany({
                    where: { scope: spaceId, state: "succeeded", expiredAt: { isNull: true } },
                })
            ).map((row) => Build.of(row));

        return candidates.find(
            (row) =>
                row.source.kind === "release" &&
                row.source.package === packageId &&
                row.source.version === version,
        );
    },

    /** Read a space's build of a release, created pulled and born succeeded the first time. */
    async release(
        reader: Pick<Snapshot, "read">,
        mutate: <const Calls extends readonly Call[]>(calls: Calls) => Promise<ResultsOf<Calls>>,
        spaceId: Identifier<"space">,
        release: {
            readonly package: PackageId;
            readonly version: string;
            readonly image: Digest;
        },
    ): Promise<{ readonly id: Identifier<"build">; readonly image: Digest }> {
        // create it pulled from the registry the first time, else take its live build
        const { package: packageId, version, image } = release;
        const source = { kind: "release" as const, package: packageId, version, image };
        const [created] = await mutate([build.call("create", { ...build.in(spaceId), source })]);
        const { id } = created;

        return Build.require(reader, spaceId, id);
    },

    /** Read the latest builds of each source that retention retains. */
    async retention(database: DatabaseConnection, count: number): Promise<BuildRetention> {
        // read each build revisions apply once
        const revisions = await database
            .selectDistinct({ build: installationRevision.table.buildId })
            .from(installationRevision.table);
        const appliedBuilds = new Set(revisions.map((revision) => revision.build));
        const retained = new Set<Digest>();

        // group the unexpired builds by space and package source, newest first
        const builds = await database
            .select({
                id: build.table.id,
                scope: build.table.scope,
                source: build.table.source,
                image: build.table.image,
            })
            .from(build.table)
            .where(and(eq(build.table.state, "succeeded"), isNull(build.table.expiredAt)))
            .orderBy(desc(build.table.finishedAt), desc(build.table.id));
        const groups = Map.groupBy(builds, (row) =>
            JSON.stringify([row.scope, sourcePackage(row.source)]),
        );

        // retain each group's latest builds
        const expired: { readonly id: Identifier<"build">; readonly scope: Identifier<"space"> }[] =
            [];
        for (const rows of groups.values()) {
            for (const [position, row] of rows.entries()) {
                // retain the latest builds and every applied one, and expire the rest
                const id = schema.identifier("build").parse(row.id);
                if (position < count || appliedBuilds.has(id)) {
                    retained.add(present(row.image, "a succeeded build's image"));
                } else {
                    expired.push({ id, scope: schema.identifier("space").parse(row.scope) });
                }
            }
        }

        return { retained, expired };
    },
};

/** Read the package a build source has: a repository's directory, a release, or a checkout. */
function sourcePackage(source: BuildSource): readonly string[] {
    // group a repository's builds by its directory
    if (source.kind === "commit") {
        return [source.kind, source.repository, source.directory];
    }
    // group a release's builds by its package
    else if (source.kind === "release") {
        return [source.kind, source.package];
    }
    // group a checkout's builds by checkout
    else {
        return [source.kind, source.machine, source.checkout];
    }
}

/** Input of a build compile workflow or job. */
const CompileInput = schema.object({
    /** The build compiled. */
    build: schema.identifier("build"),
});

/** Compile a build's source on a runner machine. */
export const buildCompile = defineJob({
    name: "compile-build",
    title: t.context("title")`Compile build`,
    input: CompileInput,
    output: CompileOutput,
    runtime: "bun",
});

/** Compile a build's source on a runner, storing its image and recording it on the build. */
export const compile = defineWorkflow({
    name: "compile",
    title: t.context("title")`Compile`,
    input: CompileInput,
    output: CompileOutput,
});
