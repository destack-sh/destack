import { Installation, installation } from "./installation.ts";
import { none, through } from "@destack/access";
import { and, eq, gte, isNotNull, isNull, lt, max, or, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { defineObject, field, type ObjectOf, presentable } from "@destack/object";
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

/** An immutable evaluation of an installation's selected build. */
export const installationRevision = defineObject(
    {
        name: "installation-revision",
        plural: "installationRevisions",
        title: t`${plural(argument("count"), { one: "installation revision", other: "installation revisions" })}`,
        scope: space,
        fields: {
            /** The evaluated installation. */
            installation: field
                .reference((): ObjectOf<{ identity: "installation" }> => installation, {
                    delete: "cascade",
                })
                .local()
                .labeled(t.context("label")`installation`),
            /** The space's build evaluated: compiled here or pulled as a release. */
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
            /** The SHA-256 digest of the build and the bindings. */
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
    }),
);

/** An immutable evaluation applied to an installation. */
export type InstallationRevision = SelectRecord<typeof installationRevision.table>;

/** What a revision records of its build: dependencies, states, release and declarations. */
export type InstallationRevisionSpec = Pick<
    InstallationRevision,
    "dependencies" | "states" | "release" | "declarations"
>;

/** The release an installation's source resolves to here. */
export const Resolution = schema.object({
    /** Whether the space read what the source follows, or was refused it. */
    isReplicated: schema.boolean(),
    /** What its source resolves to: a row, or null for the distribution's; null while none. */
    resolved: schema.object({ version: ObjectReference.nullable() }).nullable(),
    /** The image of the release pulled onto the machine, null without a pull. */
    pulled: Digest.nullable(),
});
/** The release an installation's source resolves to on this machine. */
export type Resolution = schema.Infer<typeof Resolution>;

/** An image an installation ran, whose pages may still be open. */
export interface ServedImage {
    /** The installation. */
    readonly installationId: Identifier<"installation">;
    /** The image. */
    readonly image: Digest;
}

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

    /** Read the revision an installation follows, absent before its first. */
    async followed(
        database: DatabaseConnection,
        target: Pick<Installation, "desired">,
    ): Promise<InstallationRevision | undefined> {
        const followed = target.desired;
        if (followed === null) {
            return undefined;
        }

        return await database
            .snapshot()
            .read(installationRevision.table)
            .findFirst({ where: { id: followed.id } });
    },

    /** List what open pages of a space may run: its revisions' images since a time, and before. */
    async served(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        since: number,
    ): Promise<ServedImage[]> {
        // find the last built revision of each installation before the time, which it ran then
        const { installationId, createdAt, scope, buildId } = installationRevision.table;
        const built = and(
            eq(scope, spaceId),
            isNull(build.table.expiredAt),
            isNotNull(build.table.image),
        );
        const before = await database
            .select({ installationId, createdAt: max(createdAt) })
            .from(installationRevision.table)
            .innerJoin(build.table, eq(build.table.id, buildId))
            .where(and(built, lt(createdAt, since)))
            .groupBy(installationId);

        // read its image and those of every revision since
        const ran = before.map((each) =>
            and(
                eq(installationId, each.installationId),
                eq(createdAt, present(each.createdAt, "a time")),
            ),
        );
        const revisions = await database
            .selectDistinct({ installationId, image: build.table.image })
            .from(installationRevision.table)
            .innerJoin(build.table, eq(build.table.id, buildId))
            .where(and(built, or(gte(createdAt, since), ...ran)));

        return revisions.map((revision) => ({
            installationId: revision.installationId,
            image: present(revision.image, "a built revision's image"),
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
