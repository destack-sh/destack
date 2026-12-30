import { expect, test, refusal } from "@destack/test";
import { TestForge, ACCOUNT_ID, TEST_COMMIT } from "../test/index.ts";
import { fixtureBuild } from "../../tests/fixture/build.ts";
import { describePackage } from "@destack/object/inspect";
import { auditedCalls, testIdentity } from "@destack/object/test";
import type { TestPerson } from "@destack/account/test";
import { blobTable, eq } from "@destack/db";
import { Digest, found, Identifier, present } from "@destack/schema";
import { PackageVersion, PackageId } from "@destack/package";
import { BuildImage, BuildManifest } from "@destack/package/manifest";
import { TestBuildStore } from "@destack/build/test";
import { MemoryBuild } from "@destack/package/manifest";
import { RemoteBuildStore } from "@destack/build/store";
import registryPackage from "@destack/registry/package";
import { packageObject, Release } from "@destack/registry/object";
import {
    LATEST_CHANNEL,
    Package,
    PACKAGE_EXPORT,
    PACKAGE_KIND,
    Published,
    ReleaseSource,
} from "@destack/object";
import { UNRELEASED_VERSION } from "../../tests/fixture/package.ts";
import { Claim } from "@destack/object";
import { Account, account } from "@destack/account/object";

test("read the next version", async () => {
    // publish a release of an earlier month
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader);
    const client = forge.client(forge.owner);
    const next = async () =>
        await Release.next(client, forge.space, published.packageId, forge.environment.clock.now());
    const month = new Date(forge.environment.clock.now()).toISOString().slice(0, 7);

    // start the clock's month at its first release
    const first = await next();

    // follow a release of the clock's month
    await forge.publish((await fixtureBuild("answer", first)).reader);
    expect([month, published.release.version, first, await next()]).toEqual([
        "2026-10",
        "2026.9.0",
        "2026.10.0",
        "2026.10.1",
    ]);
});

/** Read the code a refused call fails with, or accepted. */
async function code(attempt: PromiseLike<unknown>): Promise<string> {
    const refused = await refusal(attempt);

    return refused === "done" ? "accepted" : refused[0];
}

test("publish pushed images", async () => {
    // publish a package
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);

    // publish its next version
    const created = {
        parentId: answer.packageId,
        image: await forge.push((await fixtureBuild("answer", "2026.9.1")).reader),
        commit: TEST_COMMIT,
    };
    const next = await forge.release(created);

    // record each pushed image, answer the release again for a replayed or repeated request, and move latest to it
    expect([
        [answer.release.version, answer.release.commit, answer.release.image],
        [next.version, next.commit, next.image],
        (await forge.release(created)).id,
        (
            await forge.release({
                ...created,
            })
        ).id,
        (await Release.find(owner, forge.space, answer.packageId, ReleaseSource.of(LATEST_CHANNEL)))
            .version,
    ]).toEqual([
        ["2026.9.0", TEST_COMMIT, answer.image],
        ["2026.9.1", TEST_COMMIT, created.image],
        next.id,
        next.id,
        "2026.9.1",
    ]);

    // refuse a missing image and a stranger
    const missing = Digest.parse("f".repeat(64));
    const attempt = (input: typeof created, user = forge.owner) =>
        refusal(
            forge.release(
                {
                    ...input,
                },
                user,
            ),
        );
    const stranger = forge.stranger().subject;
    expect([
        await attempt({ ...created, image: missing }),
        await attempt(created, forge.stranger()),
    ]).toEqual([
        ["NOT_FOUND", "BUILD_NOT_FOUND", `image '${missing}' not found`],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'package.publish' is forbidden: user '${stranger.scope}/${stranger.id}' cannot publish packages in '${forge.space}'`,
        ],
    ]);
});

test("find a release", async () => {
    // publish a release, which latest points at, and read releases as its owner
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);

    // name the same image by version and as latest
    const { packageId } = answer;
    const spaceId = forge.space;
    const resolve = async (release: string) =>
        (await Release.find(owner, spaceId, packageId, ReleaseSource.of(release))).image;
    const { url, fetch } = forge.registry();
    const builds = `${url}${registryPackage.mounts.builds.path}`;
    const reader = await RemoteBuildStore.open(
        builds,
        fetch,
        await resolve(LATEST_CHANNEL),
        forge.environment.crypto,
    );
    expect([
        await resolve("2026.9.0"),
        await resolve(LATEST_CHANNEL),
        await reader.references(),
        await refusal(Release.find(owner, spaceId, packageId, ReleaseSource.of("next"))),
    ]).toEqual([
        answer.image,
        answer.image,
        await answer.reader.references(),
        ["NOT_FOUND", "RELEASE_NOT_FOUND", `release 'next' of '${packageId}' not found`],
    ]);

    // store the image of the build alone, and the build by its digest
    const store = await forge.store();
    const pushed = await store.contents(answer.manifest);
    expect([await store.image(answer.image), pushed.manifest, await pushed.references()]).toEqual([
        BuildImage.of(answer.manifest),
        answer.reader.manifest,
        await answer.reader.references(),
    ]);

    // find the package's account through the directory by the package id alone
    const claims = forge.claims;
    expect([
        await Claim.lookup(packageObject, claims, "id", [packageId]),
        await Claim.lookup(packageObject, claims, "id", [
            PackageId.parse(Identifier.create("package", forge.environment)),
        ]),
    ]).toEqual([{ scope: ACCOUNT_ID, id: packageId, state: "active" }, undefined]);

    // refuse the package's name under another identity
    const taken = await refusal(
        owner.package.create({
            spaceId,
            account: forge.publisher,
            id: Identifier.create("package", forge.environment),
            name: "answer",
            visibility: "public",
            role: "app",
        }),
    );
    expect(taken).toEqual([
        "CONFLICT",
        "OBJECT_EXISTS",
        "'package' with the same 'scope and name' already exists",
    ]);
});

test("publish packages of the space's account alone", async () => {
    // publish a public package to the universe
    const forge = await TestForge.open();
    const { accountId: other } = await forge.tenant();
    const { packageId } = await forge.publish((await fixtureBuild("answer")).reader);
    await forge.home.visibility(packageId, "public");
    await forge.home.settle();
    const { table } = packageObject;
    const listed = async () =>
        await forge.home.universe.storage.database
            .select({ id: table.id, account: table.accountId, name: table.name })
            .from(table);
    const published = await listed();

    // name another account at the package's home, and push it
    const { database } = forge.home;
    await database.transaction((transaction) =>
        transaction.log.asReplica(() =>
            transaction
                .update(table)
                .set({ accountId: other, name: "other" })
                .where(eq(table.id, packageId))
                .execute(),
        ),
    );
    const refused = await refusal(
        Published.push(await forge.home.store(), [packageObject], forge.space),
    );

    // expect the universe to refuse it and keep the package of the space's account
    const kept = [{ id: packageId, account: ACCOUNT_ID, name: "answer" }];
    expect({ published, refused, listed: await listed() }).toEqual({
        published: kept,
        refused: [
            "FORBIDDEN",
            "ROW_OUTSIDE_SCOPE_DENIED",
            `package '${packageId}' is forbidden: scope '${forge.space}' cannot write it for another owner`,
        ],
        listed: kept,
    });
});

test("publish the releases of public packages alone", async () => {
    // read the packages, channels, releases and files at the universe
    const forge = await TestForge.open();
    const { packageId, release: published } = await forge.publish(
        (await fixtureBuild("answer")).reader,
    );
    const { database } = forge.home.universe.storage;
    const { channel, release } = registryPackage.objects;
    const read = async () => {
        await forge.home.settle();
        const channels = await database.select().from(channel.table);

        return {
            packages: (await database.select().from(packageObject.table)).map((row) => row.id),
            channels: channels.map((row) => [row.name, row.releaseId]),
            releases: (await database.select().from(release.table)).map((row) => row.id),
            files: await database
                .select({ digest: blobTable.digest })
                .from(blobTable)
                .where(eq(blobTable.digest, published.image)),
        };
    };
    const states = {
        unlisted: await read(),
        public: await forge.home.visibility(packageId, "public").then(read),
        private: await forge.home.visibility(packageId, "private").then(read),
    };

    // expect the rows without the image while public, and none otherwise
    const none = { packages: [], channels: [], releases: [], files: [] };
    expect(states).toEqual({
        unlisted: none,
        public: {
            packages: [packageId],
            channels: [[LATEST_CHANNEL, published.id]],
            releases: [published.id],
            files: [],
        },
        private: none,
    });
});

test("release a version once", async () => {
    // store two builds of answer at one unreleased version with other files
    const forge = await TestForge.open();
    const owner = forge.client(forge.owner);
    const { crypto } = forge.environment;
    const { id, name } = BuildManifest.package((await fixtureBuild("answer")).reader.manifest);
    const version = PackageVersion.parse({ id, name, version: UNRELEASED_VERSION });
    await using store = await TestBuildStore.create(forge.environment);
    const pushImage = async (notes: string) => {
        const build = await MemoryBuild.of(version, [], crypto, {
            files: new Map([["notes.txt", new TextEncoder().encode(notes)]]),
        });

        return await store.putImage(BuildImage.of(await store.putIndexed(build)));
    };
    const released = await pushImage("released");
    const other = await pushImage("other");

    // release the image twice, and refuse the other image
    await forge.publishImages(store, [released], { commit: TEST_COMMIT });
    await forge.publishImages(store, [released], { commit: TEST_COMMIT });
    const refused = await refusal(forge.publishImages(store, [other], { commit: TEST_COMMIT }));
    const resolve = async (release: string) =>
        (await Release.find(owner, forge.space, id, ReleaseSource.of(release))).image;

    // keep one release of the released image, which is latest
    expect([
        refused,
        (await owner.release.findMany({ scope: forge.space })).map((entry) => [
            entry.parent.id,
            entry.version,
            entry.image,
        ]),
        (await Release.find(owner, forge.space, id, ReleaseSource.of(LATEST_CHANNEL))).version,
        await resolve(UNRELEASED_VERSION),
        await resolve(LATEST_CHANNEL),
    ]).toEqual([
        [
            "CONFLICT",
            "RELEASE_EXISTS",
            `release '${UNRELEASED_VERSION}' of '${id}' already exists: another image published it`,
        ],
        [[id, UNRELEASED_VERSION, released]],
        UNRELEASED_VERSION,
        released,
        released,
    ]);
});

test("refuse dev builds", async () => {
    // store a dev build of answer
    const forge = await TestForge.open();
    const { crypto } = forge.environment;
    const { id, name } = BuildManifest.package((await fixtureBuild("answer")).reader.manifest);
    const version = PackageVersion.parse({
        id,
        name,
        version: import.meta.destack.package.version,
    });
    await using store = await TestBuildStore.create(forge.environment);
    const image = await store.putImage(
        BuildImage.of(await store.putIndexed(await MemoryBuild.of(version, [], crypto))),
    );

    // refuse it, which no release of the version follows
    expect(await refusal(forge.publishImages(store, [image], { commit: TEST_COMMIT }))).toEqual([
        "BAD_REQUEST",
        "BUILD_INVALID",
        `image '${image}' is invalid: its root is a dev build, not a release`,
    ]);
});

test("retain a version's first release", async () => {
    // image one build of answer with two builds of a library it depends on
    const forge = await TestForge.open();
    const owner = forge.client(forge.owner);
    const { crypto } = forge.environment;
    const { id, name } = BuildManifest.package((await fixtureBuild("answer")).reader.manifest);
    const version = PackageVersion.parse({ id, name, version: UNRELEASED_VERSION });
    const library = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000f1",
        name: "@example/library",
        version: "2026.9.0",
    });
    await using store = await TestBuildStore.create(forge.environment);
    const root = await store.putIndexed(await MemoryBuild.of(version, [], crypto));
    const pushImage = async (notes: string) => {
        const files = new Map([["notes.txt", new TextEncoder().encode(notes)]]);
        const built = await store.putIndexed(await MemoryBuild.of(library, [], crypto, { files }));

        return await store.putImage(
            BuildImage.of(root, { [root]: { [library.name]: built }, [built]: {} }),
        );
    };
    const first = await pushImage("first");
    const second = await pushImage("second");

    // release both images at the version
    await forge.publishImages(store, [first], { commit: TEST_COMMIT });
    await forge.publishImages(store, [second], { commit: TEST_COMMIT });

    // keep the one release of the first image, beside the library it released
    expect([
        (await owner.release.findMany({ scope: forge.space, where: { parent: { id } } })).map(
            (entry) => [entry.parent.id, entry.version, entry.image],
        ),
        (await Release.find(owner, forge.space, id, ReleaseSource.of(UNRELEASED_VERSION))).image,
    ]).toEqual([[[id, UNRELEASED_VERSION, first]], first]);
});

test("publish an image with its requirement", async () => {
    // image greeting with the answer build it requires in one store, answer's package file asking public access
    const forge = await TestForge.open();
    const owner = forge.client(forge.owner);
    const answer = (await fixtureBuild("answer")).reader;
    const greeting = (await fixtureBuild("greeting")).reader;
    await using store = await TestBuildStore.create(forge.environment);
    const root = await store.putIndexed(greeting);
    const image = await store.putImage(
        await BuildImage.hoisted(
            root,
            { "@example/answer": await store.putIndexed(answer) },
            (digest) => store.get(digest),
        ),
    );

    // publish both twice, asking no visibility
    await forge.publishImages(store, [image], { commit: TEST_COMMIT });
    await forge.publishImages(store, [image], { commit: TEST_COMMIT });

    // read the releases, the packages and the latest of each
    const answerId = BuildManifest.package(answer.manifest).id;
    const releases = await owner.release.findMany({ scope: forge.space });
    const packages = await owner.package.findMany({ scope: forge.space, orderBy: { name: "asc" } });
    const latest = await Promise.all(
        [answer, greeting].map(async (reader) => {
            const { id } = BuildManifest.package(reader.manifest);
            const resolved = await Release.find(
                owner,
                forge.space,
                id,
                ReleaseSource.of(LATEST_CHANNEL),
            );

            return resolved.version;
        }),
    );

    expect({
        releases: releases.map((entry) => [
            entry.parent.id === answerId ? "answer" : "greeting",
            entry.version,
        ]),
        packages: packages.map((entry) => [entry.name, entry.visibility]),
        latest,
    }).toEqual({
        // record answer's release before greeting's, once each
        releases: [
            ["answer", "2026.9.0"],
            ["greeting", "2026.9.0"],
        ],
        // list answer as its package file asks, and greeting unlisted, the default
        packages: [
            ["answer", "public"],
            ["greeting", "unlisted"],
        ],
        latest: ["2026.9.0", "2026.9.0"],
    });
});

test("release requirements first", async () => {
    // host answer's package without releasing it
    const forge = await TestForge.open();
    const answer = (await fixtureBuild("answer")).reader;
    const greeting = (await fixtureBuild("greeting")).reader;
    const owner = forge.client(forge.owner);
    await owner.package.create({
        spaceId: forge.space,
        account: forge.publisher,
        id: BuildManifest.package(answer.manifest).id,
        name: "answer",
        role: answer.manifest.role,
    });

    // release answer first, then greeting requiring it
    await forge.publish(greeting, "private", [answer]);
    const listed = await owner.release.findMany({ scope: forge.space });
    expect(
        listed.map((entry) => [
            entry.parent.id === BuildManifest.package(answer.manifest).id ? "answer" : "greeting",
            entry.version,
        ]),
    ).toEqual([
        ["answer", "2026.9.0"],
        ["greeting", "2026.9.0"],
    ]);
});

test("publish several images in one call", async () => {
    // store greeting's image with answer, and answer's own image
    const forge = await TestForge.open();
    const owner = forge.client(forge.owner);
    const answer = (await fixtureBuild("answer")).reader;
    const greeting = (await fixtureBuild("greeting")).reader;
    await using store = await TestBuildStore.create(forge.environment);
    const answerRoot = await store.putIndexed(answer);
    const answerImage = await store.putImage(BuildImage.of(answerRoot));
    const greetingImage = await store.putImage(
        await BuildImage.hoisted(
            await store.putIndexed(greeting),
            { "@example/answer": answerRoot },
            (digest) => store.get(digest),
        ),
    );

    // publish both at once, the requiring image first
    const published = await forge.publishImages(store, [greetingImage, answerImage], {
        commit: TEST_COMMIT,
    });
    const releases = await owner.release.findMany({ scope: forge.space });

    // release answer before greeting, once each
    const answerId = BuildManifest.package(answer.manifest).id;
    const name = (parent: string) => (parent === answerId ? "answer" : "greeting");
    expect({
        published: published.map((entry) => [name(entry.package.id), entry.package.version]),
        releases: releases.map((entry) => [name(entry.parent.id), entry.version]),
    }).toEqual({
        published: [
            ["answer", "2026.9.0"],
            ["greeting", "2026.9.0"],
        ],
        releases: [
            ["answer", "2026.9.0"],
            ["greeting", "2026.9.0"],
        ],
    });
});

test("refuse yanked pins", async () => {
    // publish answer, then yank its release
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);
    await owner.release.yank({
        spaceId: forge.space,
        id: answer.release.id,
        isYanked: true,
    });

    // refuse greeting's release pinning the yanked version
    const greeting = (await fixtureBuild("greeting")).reader;
    expect(await refusal(forge.publish(greeting, "private", [answer.reader]))).toEqual([
        "PRECONDITION_FAILED",
        "DEPENDENCY_BLOCKED",
        "cannot release with dependency '@example/answer@2026.9.0': yanked",
    ]);
});

test("refuse older versions", async () => {
    // publish the later release, then the earlier one
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer", "2026.9.1")).reader);
    const earlier = await refusal(forge.publish((await fixtureBuild("answer")).reader));

    // refuse the earlier version
    expect(earlier).toEqual([
        "PRECONDITION_FAILED",
        "VERSION_BLOCKED",
        "cannot publish release '2026.9.0': precedes '2026.9.1', and releases publish in version order",
    ]);
});

test("publish without terms and types", async () => {
    // publish a release of a build that declares neither
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);

    // leave the terms and provided types of the package open
    const { vocabulary, provides } = await owner.package.get({
        scope: forge.space,
        id: published.packageId,
    });
    expect({ vocabulary, provides }).toEqual({ vocabulary: {}, provides: [] });
});

test("administer releases", async () => {
    // publish a package into the owner's account
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);
    const [published] = await owner.release.findMany({ scope: forge.space });
    if (published === undefined) {
        throw new TypeError("the owner lists no release");
    }

    // expect the release, and a stranger refused it
    expect([
        [published.version, published.commit, published.deprecation, published.yankedAt],
        (await owner.release.get({ scope: forge.space, id: published.id })).id,
        await code(
            forge.client(forge.stranger()).release.get({ scope: forge.space, id: published.id }),
        ),
    ]).toEqual([["2026.9.0", TEST_COMMIT, null, null], published.id, "NOT_FOUND"]);

    // audit each caller's change once, failures too, never a nested call or a read
    await forge.simulation.idle();
    const forgeTypes = ["package.", "release."];
    const audited = (await auditedCalls(forge.home.database))
        .filter((ended) => ended.execution.category === "activity")
        .filter((ended) => forgeTypes.some((prefix) => ended.method.startsWith(prefix)))
        .map((ended) => [ended.method, ended.execution.outcome.kind]);
    expect(audited).toEqual([["package.publish", "success"]]);
});

test("deprecate and yank releases", async () => {
    // publish two versions of a package, and a package depending on the first
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const next = await forge.publish((await fixtureBuild("answer", "2026.9.1")).reader);
    await forge.publish((await fixtureBuild("greeting")).reader, "private", [answer.reader]);
    const owner = forge.client(forge.owner);
    const named = (entry: { readonly parent: { readonly id: string } }) =>
        entry.parent.id === answer.packageId ? "answer" : "greeting";
    const releases = new Map(
        (await owner.release.findMany({ scope: forge.space })).map((entry) => [
            `${named(entry)}@${entry.version}`,
            entry.id,
        ]),
    );
    const latest = async () => {
        // read each package's latest channel's version, null for a package without one
        const scope = forge.space;
        const released = await owner.release.findMany({ scope });
        const versions = new Map(released.map((entry) => [entry.id, entry.version]));
        const channels = await owner.channel.findMany({ scope, where: { name: LATEST_CHANNEL } });

        return (await owner.package.findMany({ scope }))
            .map((entry) => {
                const followed = channels.find((each) => each.parent.id === entry.id);
                const version = followed === undefined ? null : versions.get(followed.release.id);

                return `${named({ parent: { id: entry.id } })} ${version ?? null}`;
            })
            .toSorted();
    };
    const deprecate = (key: string, message: string | null) =>
        owner.release.deprecate({
            spaceId: forge.space,
            id: found(releases, key),
            message,
        });
    const yank = async (key: string, isYanked: boolean) =>
        (
            await owner.release.yank({
                spaceId: forge.space,
                id: found(releases, key),
                isYanked,
            })
        ).yankedAt !== null;

    // deprecate the first version and withdraw the deprecation of the second
    const resolve = (selected: string) =>
        Release.find(owner, forge.space, answer.packageId, ReleaseSource.of(selected));
    const deprecated = await deprecate("answer@2026.9.0", "use 2026.9.1");
    await deprecate("answer@2026.9.1", "broken");
    await deprecate("answer@2026.9.1", null);
    expect([
        deprecated.deprecation,
        (await resolve("2026.9.0")).deprecation,
        (await resolve(LATEST_CHANNEL)).deprecation,
    ]).toEqual(["use 2026.9.1", "use 2026.9.1", null]);

    // yank the dependency and the newest version, which leaves the package no latest
    expect([
        await yank("answer@2026.9.0", true),
        await yank("answer@2026.9.1", true),
        await yank("answer@2026.9.1", true),
        await latest(),
        await refusal(resolve(LATEST_CHANNEL)),
    ]).toEqual([
        true,
        true,
        true,
        ["answer null", "greeting 2026.9.0"],
        ["NOT_FOUND", "RELEASE_NOT_FOUND", `release 'latest' of '${answer.packageId}' not found`],
    ]);

    // restore the first version, which becomes latest again
    expect([
        await yank("answer@2026.9.0", false),
        (await resolve(LATEST_CHANNEL)).version,
        await latest(),
        await refusal(
            forge.release({
                parentId: answer.packageId,
                image: next.image,
                commit: TEST_COMMIT,
            }),
        ),
    ]).toEqual([
        false,
        "2026.9.0",
        ["answer 2026.9.0", "greeting 2026.9.0"],
        [
            "CONFLICT",
            "RELEASE_EXISTS",
            `release '2026.9.1' of '${answer.packageId}' already exists: it is yanked`,
        ],
    ]);
});

test("show packages by visibility", async () => {
    // publish a public package and an unlisted one
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader, "public");
    const greeting = await forge.publish((await fixtureBuild("greeting")).reader, "unlisted");
    const owner = forge.client(forge.owner);
    const nameOf = (entry: { readonly parent: { readonly id: string } }) =>
        entry.parent.id === answer.packageId ? "answer" : "greeting";
    const reads = async (user?: TestPerson) => {
        const client = forge.client(user);

        return [
            (
                await client.package.findMany({
                    scope: forge.space,
                    where: { account: { id: ACCOUNT_ID } },
                })
            )
                .map((entry) => entry.name)
                .toSorted(),
            await refusal(client.package.get({ scope: forge.space, id: greeting.packageId })),
            (await client.release.findMany({ scope: forge.space }))
                .map((entry) => `${nameOf(entry)}@${entry.version}`)
                .toSorted(),
        ];
    };

    // let strangers and anonymous callers read both, listing only the public one
    const both = ["answer@2026.9.0", "greeting@2026.9.0"];
    expect([await reads(forge.owner), await reads(forge.stranger()), await reads()]).toEqual([
        [["answer", "greeting"], "done", both],
        [["answer"], "done", both],
        [["answer"], "done", both],
    ]);

    // forbid readers outside the account changing the package, and limit it to the account once private
    const current = (
        await owner.package.findMany({ scope: forge.space, where: { account: { id: ACCOUNT_ID } } })
    ).find((entry) => entry.id === greeting.packageId);
    if (current === undefined) {
        throw new TypeError("the owner lists no greeting package");
    }
    const change = {
        spaceId: forge.space,
        id: greeting.packageId,
        visibility: "private",
    } as const;
    expect([
        await refusal(
            forge.client(forge.stranger()).package.update({
                ...change,
            }),
        ),
        (
            await owner.package.update({
                ...change,
                revision: current.revision,
            })
        ).visibility,
        await reads(forge.owner),
        await reads(),
    ]).toEqual([
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'package.publish' is forbidden: user '${forge.stranger().subject.scope}/${forge.stranger().subject.id}' cannot publish package '${forge.space}/${greeting.packageId}'`,
        ],
        "private",
        [["answer", "greeting"], "done", both],
        [
            ["answer"],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `package '${greeting.packageId}' not found`],
            ["answer@2026.9.0"],
        ],
    ]);

    // read packages and releases as the stranger, hiding the private package
    const scope = forge.space;
    const read = (user: TestPerson, id: PackageId) => forge.client(user).package.get({ scope, id });
    const stranger = forge.stranger();
    const find = (named: string) =>
        Release.find(forge.client(stranger), scope, answer.packageId, ReleaseSource.of(named));

    // read the package, its release by tag and by version, and refuse missing releases and hidden packages
    const answered = await read(stranger, answer.packageId);
    expect([
        [answered.id, answered.name],
        (await find(LATEST_CHANNEL)).version,
        (await find("2026.9.0")).image,
        await refusal(find("next")),
        (await read(forge.owner, greeting.packageId)).name,
        await refusal(read(stranger, greeting.packageId)),
    ]).toEqual([
        [answer.packageId, "answer"],
        "2026.9.0",
        answer.image,
        ["NOT_FOUND", "RELEASE_NOT_FOUND", `release 'next' of '${answer.packageId}' not found`],
        "greeting",
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `package '${greeting.packageId}' not found`],
    ]);
});

test("show a package as its last release declares it", async () => {
    // build two versions of an app, the second in another color
    const forge = await TestForge.open();
    const build = async (version: string, color: "red" | "green") => {
        const owner = PackageVersion.parse({
            id: "package-01996ab0-0000-7000-8000-00000000c301",
            name: "@example/notes",
            version,
        });
        const handle = { ...Package.of(owner, { objects: [] }), ...testIdentity, color };

        return await MemoryBuild.of(
            owner,
            [
                {
                    ...PACKAGE_KIND.identity,
                    name: PACKAGE_EXPORT,
                    description: describePackage(handle),
                },
            ],
            forge.environment.crypto,
        );
    };

    // read the package after each release
    const look = async (version: string, color: "red" | "green") => {
        const { packageId } = await forge.publish(await build(version, color));
        const shown = await forge
            .client(forge.owner)
            .package.get({ scope: forge.space, id: packageId });

        return { icon: shown?.icon, color: shown?.color };
    };
    const icon = { icon: testIdentity.icon };
    expect([await look("2026.9.0", "red"), await look("2026.9.1", "green")]).toEqual([
        { icon, color: "red" },
        { icon, color: "green" },
    ]);
});

test("find packages by a word of their name", async () => {
    // publish two public packages
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader, "public");
    await forge.publish((await fixtureBuild("greeting")).reader, "public");
    const names = async (search: string) =>
        (await forge.client().package.findMany({ scope: forge.space, where: { SEARCH: search } }))
            .map((entry) => entry.name)
            .toSorted();

    // find each by a word of its name, and neither by another word
    expect({
        answer: await names("answer"),
        greeting: await names("GREET"),
        none: await names("notes"),
    }).toEqual({ answer: ["answer"], greeting: ["greeting"], none: [] });
});

test("publish builtins as the platform", async () => {
    // open the platform account's forge as its operator, and a tenant's
    const forge = await TestForge.open();
    const { crypto } = forge.environment;
    const operator = await forge.home.universe.operator();
    const platformId = Account.ofHome(await forge.home.universe.platformHome());
    const platform = await forge.account(platformId, operator);
    const platformAccount = await platform.home.database
        .snapshot()
        .read(account.table)
        .findFirst({ where: { id: platformId } });
    const platformHandle = present(platformAccount, "the platform account").handle;
    const tenant = await forge.tenant();

    // publish a builtin's package under each account and push its build as the account's manager
    const builtin = async (
        id: string,
        accountId: Identifier<"account">,
        handle: string,
        person: TestPerson,
        at: TestForge,
    ) => {
        const build = await MemoryBuild.of(
            PackageVersion.parse({ id, name: `@${handle}/kernel`, version: "2026.9.0" }),
            [],
            crypto,
            { role: "builtin" },
        );
        const packageId = BuildManifest.package(build.manifest).id;
        const image = await at.push(build, person);

        // release it as the manager in its account's forge
        return refusal(
            at.release(
                {
                    parentId: packageId,
                    accountId,
                    image,
                    commit: TEST_COMMIT,
                },
                person,
            ),
        );
    };

    // release the platform's builtin, and refuse the tenant's
    expect({
        platform: await builtin(
            "package-01996ab0-0000-7000-8000-00000000c201",
            platformId,
            platformHandle,
            operator,
            platform,
        ),
        tenant: await builtin(
            "package-01996ab0-0000-7000-8000-00000000c202",
            tenant.accountId,
            "tenant-1",
            tenant.owner,
            tenant.forge,
        ),
    }).toEqual({
        platform: "done",
        tenant: [
            "FORBIDDEN",
            "BUILTIN_DENIED",
            "builtin '@tenant-1/kernel' is forbidden: only the handle of the host's builtins publishes builtins",
        ],
    });
});
