import type { DatabaseConnection } from "@destack/db/database";
import { type BuildReader, BuildImage, BuildManifest } from "@destack/package/manifest";
import type { Environment } from "@destack/environment";
import { Digest, Identifier, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { NpmTarball } from "@destack/registry/npm";
import { channel, packageObject, release } from "@destack/registry/object";
import { LATEST_CHANNEL } from "@destack/object";

/** The commit a test release records, the all-zero SHA-1. */
export const TEST_COMMIT = "0".repeat(40);

/** Record a build in an image alone as a package's published release in a space, tagged. */
export async function publishBuild(
    database: DatabaseConnection,
    scope: Identifier<"space">,
    account: ObjectReference,
    build: BuildReader,
    environment: Environment,
): Promise<void> {
    // store the package under its name, public to every reader, at the environment's time
    const now = environment.clock.now();
    const owner = BuildManifest.package(build.manifest);
    const manifest = await Digest.json(build.manifest, environment.crypto);
    const image = await BuildImage.digest(BuildImage.of(manifest), environment.crypto);
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(packageObject.table)
                .values({
                    id: owner.id,
                    scope,
                    accountScope: account.scope,
                    accountId: schema.identifier("account").parse(account.id),
                    name: owner.name.slice(owner.name.indexOf("/") + 1),
                    visibility: "public",
                    role: build.manifest.role,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoNothing(),
    );

    // store the release, its tarball's digest as a publish records it
    const released = Identifier.create("release", environment);
    const packed = await NpmTarball.of(build, {}, environment);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(release.table).values({
                id: released,
                scope,
                parentId: owner.id,
                version: owner.version,
                role: build.manifest.role,
                image,
                npm: packed.listed,
                tarball: await Digest.of(packed.bytes, environment.crypto),
                commit: TEST_COMMIT,
                createdAt: now,
                updatedAt: now,
            }),
    );

    // point the package's latest channel at it
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(channel.table)
                .values({
                    id: Identifier.create("channel", environment),
                    scope,
                    parentId: owner.id,
                    name: LATEST_CHANNEL,
                    releaseId: released,
                    createdAt: now,
                    updatedAt: now,
                })
                .onConflictDoUpdate({
                    target: [channel.table.parentId, channel.table.name],
                    set: { releaseId: released, updatedAt: now },
                }),
    );
}
