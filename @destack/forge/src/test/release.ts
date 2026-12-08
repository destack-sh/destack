import { BuildImage, type BuildReader } from "@destack/package/manifest";
import { PackageName } from "@destack/package";
import type { AccountReference } from "@destack/account/object";
import { RemoteBuildStore } from "@destack/build/store";
import { TestBuildStore } from "@destack/build/test";
import { ObjectCollection } from "@destack/object/client";
import { TEST_ORIGIN } from "@destack/object/test";
import type { TestPerson } from "@destack/account/test";
import type { TestSpace } from "@destack/machine/test";
import registryPackage from "@destack/registry/package";
import forgePackage from "../package.ts";

/** The commit a test release records, the all-zero SHA-1. */
export const TEST_COMMIT = "0".repeat(40);

/** Publish a build in an image alone as a person under an account, at the forge of a home. */
export async function publishBuild(
    home: TestSpace,
    person: TestPerson,
    publisher: AccountReference,
    build: BuildReader,
): Promise<void> {
    // store the build in an image alone
    await using store = await TestBuildStore.create(home.environment);
    const root = await store.putIndexed(build);
    const image = await store.putImage(
        await BuildImage.hoisted(root, {}, (digest) => store.get(digest)),
    );

    // push the image's objects below the package's handle as the person
    const endpoint = home.person(person).endpoint(forgePackage);
    const { handle } = PackageName.split(build.manifest.package.name);
    const builds = `${TEST_ORIGIN}${forgePackage.mounts.builds.path}/${handle}/`;
    await new RemoteBuildStore(builds, endpoint.fetch).push(store, [image]);

    // publish it, which points the package's latest channel at the release
    const client = ObjectCollection.http(registryPackage, endpoint, home.environment);
    await client.package.publish({
        spaceId: home.id,
        account: publisher,
        visibility: "public",
        images: [image],
        commit: TEST_COMMIT,
    });
    await home.settle();
}
