import { installation } from "./installation.ts";
import { none, through } from "@destack/access";
import { and, eq, isNotNull, isNull, or, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { Decision, defineObject, field, type ObjectOf, presentable } from "@destack/object";
import { PackageId, PackageBuild } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import {
    Digest,
    type DigestCrypto,
    Identifier,
    present,
    schema,
    type Uuid,
    Version,
} from "@destack/schema";
import { build, Build } from "./build.ts";
import { space } from "@destack/account/object";
import { InstallationError } from "../error/index.ts";
import { Binding } from "./binding.ts";
import { ResourceRequirement } from "./requirement.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectReference } from "@destack/sync";

/** The revision namespace: the DNS namespace's UUIDv8 of installation-revision.destack.app. */
const REVISION_NAMESPACE: Uuid = "472ed1a0-20d1-8e8e-b9d9-c6879123e146";

/** An evaluation of an installation's selected build. */
export const installationRevision = defineObject(
    {
        name: "installation-revision",
        plural: "installationRevisions",
        title: t`${plural(argument("count"), { one: "installation revision", other: "installation revisions" })}`,
        restore: "missing",
        scope: space,
        fields: {
            /** The evaluated installation. */
            installation: field
                .reference((): ObjectOf<{ identity: "installation" }> => installation, {
                    delete: "cascade",
                })
                .local()
                .labeled(t.context("label")`installation`),
            /** The latest build of its image: compiled here or pulled as a release. */
            build: field
                .reference((): ObjectOf<{ identity: "build" }> => build, {
                    delete: "restrict",
                })
                .local()
                .labeled(t.context("label")`build`),
            /** The installable packages its build depends on, at the builds its image has. */
            dependencies: field.json(schema.array(PackageBuild)),
            /** The state each declaration requires, such as main's tables, by name. */
            states: field.blobMap().hidden().guard({ read: "control" }),
            /** The release of the build's package, which the next upgrade plans from. */
            release: field.string(Version).labeled(t.context("label")`release`),
            /** The build's declarations as a blob, which the next upgrade compares against. */
            declarations: field.blob().hidden().guard({ read: "control" }),
            /** The targets its package's declarations run with, by package and declaration name. */
            bindings: field
                .json(schema.array(schema.lazy(() => Binding)))
                .guard({ read: "control" }),
            /** The resources its build declares, which a later revision keeps while it runs. */
            requirements: field.json(schema.array(ResourceRequirement)),
            /** The installation's generation the revision was made at. */
            generation: field.integer().hidden(),
            /** The SHA-256 digest of the build's image and the bindings. */
            digest: field.string(Digest).hidden(),
        },
        constraints: {
            installationId: { kind: "unique", on: ["installation", "id"] },
            digest: { kind: "unique", on: ["installation", "digest"] },
            digestForm: {
                kind: "check",
                condition: { digest: { length: 64, characters: "0-9a-f" } },
            },
        },
        access: {
            permissions: {
                read: through("installation", "read"),
                list: through("installation", "read"),
                create: none(),
                write: none(),
                control: through("installation", "control"),
            },
        },
        traits: [presentable({ title: "release" })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            visibility: "package",
            fields: [
                "installation",
                "build",
                "dependencies",
                "states",
                "release",
                "declarations",
                "bindings",
                "requirements",
                "generation",
                "digest",
            ],
            input: schema.object({
                /** The package whose build the revision evaluates. */
                packageId: PackageId,
            }),
        }),
        update: method.update({ visibility: "package", fields: ["build"] }),
    }),
);

/** An evaluation applied to an installation. */
export type InstallationRevision = SelectRecord<typeof installationRevision.table>;

/** What a revision records of its build: dependencies, states, release and declarations. */
export type InstallationRevisionSpec = Pick<
    InstallationRevision,
    "dependencies" | "states" | "release" | "declarations"
>;

/** The release an installation's source resolves to here. */
export const Resolution = schema.object({
    /** Whether the space read what the source follows, or was refused it. */
    isSynced: schema.boolean(),
    /** What its source resolves to: a row, or null for the distribution's; null while none. */
    resolved: schema.object({ version: ObjectReference.nullable() }).nullable(),
    /** The wait for an engine that runs the selected release, null for none. */
    waiting: Decision.nullable(),
    /** The image of the release pulled onto the machine, null without a pull. */
    pulled: Digest.nullable(),
});
/** The release an installation's source resolves to on this machine. */
export type Resolution = schema.Infer<typeof Resolution>;

/** The revisions of an installation: one per distinct build and stack evaluation. */
export const InstallationRevision = {
    /** Read the build row a revision evaluated. */
    async build(
        snapshot: Pick<Snapshot, "read">,
        revisionId: Identifier<"installation-revision">,
    ): Promise<SelectRecord<typeof build.table> & { readonly image: Digest }> {
        // read the revision, refusing an unknown one
        const revision = await snapshot
            .read(installationRevision.table)
            .findFirst({ where: { id: revisionId } });
        if (revision === undefined) {
            throw InstallationError.of("REVISION_NOT_FOUND", `revision '${revisionId}' not found`);
        }

        return await Build.require(snapshot, revision.scope, revision.build.id);
    },

    /** Read the build a revision of a package evaluated from the space's builds. */
    async reader(
        snapshot: Pick<Snapshot, "read">,
        revisionId: Identifier<"installation-revision">,
        packageId: PackageId,
        builds: { readonly root: (packageId: PackageId, image: Digest) => Promise<BuildReader> },
    ): Promise<BuildReader> {
        const built = await InstallationRevision.build(snapshot, revisionId);

        return builds.root(packageId, built.image);
    },

    /** List the stored builds that installations run, are about to run or ran before. */
    async recent(database: DatabaseConnection): Promise<
        {
            readonly installationId: Identifier<"installation">;
            readonly build: Identifier<"build">;
            readonly image: Digest;
        }[]
    > {
        // read the builds of the revisions that installations refer to
        const { id, installationId, buildId } = installationRevision.table;
        const { desiredId, deployedId, currentId, previousId } = installation.table;
        const revisions = await database
            .select({ installationId, build: buildId, image: build.table.image })
            .from(installationRevision.table)
            .innerJoin(installation.table, eq(installation.table.id, installationId))
            .innerJoin(build.table, eq(build.table.id, buildId))
            .where(
                and(
                    or(
                        eq(id, desiredId),
                        eq(id, deployedId),
                        eq(id, currentId),
                        eq(id, previousId),
                    ),
                    isNull(build.table.expiredAt),
                    isNotNull(build.table.image),
                ),
            );

        return revisions.map((revision) => ({
            ...revision,
            image: present(revision.image, "the image of a revision's build"),
        }));
    },

    /** Digest a build's image and its bindings, which decide a revision. */
    digest(image: Digest, bindings: readonly Binding[], crypto: DigestCrypto): Promise<Digest> {
        return Digest.json({ image, bindings }, crypto);
    },

    /** Identify an installation's revision of a digest, the same everywhere, as git its objects. */
    id(
        installationId: Identifier<"installation">,
        digest: Digest,
        crypto: DigestCrypto,
    ): Promise<Identifier<"installation-revision">> {
        const name = `${installationId}/${digest}`;

        return Identifier.hash("installation-revision", REVISION_NAMESPACE, name, crypto);
    },
};
