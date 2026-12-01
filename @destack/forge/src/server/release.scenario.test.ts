import { expect, test, refusal } from "@destack/test";
import { TestForge, ACCOUNT_ID, TEST_COMMIT } from "../test/index.ts";
import { fixtureBuild } from "../../tests/fixture/build.ts";
import { auditedCalls } from "@destack/object/test";
import type { TestPerson } from "@destack/account/test";
import { Digest, found, Identifier, present } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { PackageVersion, PackageId } from "@destack/package";
import { BuildImage, BuildManifest } from "@destack/package/manifest";
import { TestBuildStore } from "@destack/build/test";
import { MemoryBuild } from "@destack/package/test";
import { RemoteBuildStore } from "@destack/build/store";
import registryPackage from "@destack/registry/package";
import { LATEST_TAG, packageObject } from "@destack/registry/object";
import { UNRELEASED_VERSION } from "../../tests/fixture/package.ts";
import { Claim } from "@destack/object";
import { Account, account } from "@destack/account/object";

test("read the next version", async () => {
    // publish a release of an earlier month
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader);
    const client = forge.client(forge.owner);
    const next = async (name = "@example/answer") =>
        (await client.package.next({ spaceId: forge.space, name })).version;
    const month = new Date(forge.environment.clock.now()).toISOString().slice(0, 7);

    // start the clock's month at its first release
    const first = await next();

    // follow a release of the clock's month
    await forge.publish((await fixtureBuild("answer", first)).reader);
    expect([
        month,
        published.release.version,
        first,
        await next(),
        await next("@example/unpublished"),
    ]).toEqual(["2026-10", "2026.9.0", "2026.10.0", "2026.10.1", "2026.10.0"]);
});

/** Read the code a refused call fails with, or accepted. */
async function code(attempt: Promise<unknown>): Promise<string> {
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
        requestId: RequestId.create(forge.environment),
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
                requestId: RequestId.create(forge.environment),
            })
        ).id,
        (await owner.package.get({ spaceId: forge.space, id: answer.packageId })).latest,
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
                    requestId: RequestId.create(forge.environment),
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
        (await owner.release.resolve({ spaceId, parentId: packageId, release })).image;
    const { url, fetch } = forge.registry();
    const builds = `${url}${registryPackage.mounts.builds.path}`;
    const reader = await RemoteBuildStore.open(
        builds,
        fetch,
        await resolve(LATEST_TAG),
        forge.environment.crypto,
    );
    expect([
        await resolve("2026.9.0"),
        await resolve(LATEST_TAG),
        await reader.references(),
        await refusal(owner.release.resolve({ spaceId, parentId: packageId, release: "next" })),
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
            requestId: RequestId.create(forge.environment),
            name: "answer",
            visibility: "public",
            role: "app",
        }),
    );
    expect(taken).toEqual(["CONFLICT", "NAME_EXISTS", "'name' already exists"]);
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
    await forge.publishImage(store, released, { commit: TEST_COMMIT });
    await forge.publishImage(store, released, { commit: TEST_COMMIT });
    const refused = await refusal(forge.publishImage(store, other, { commit: TEST_COMMIT }));
    const resolve = async (release: string) =>
        (await owner.release.resolve({ spaceId: forge.space, parentId: id, release })).image;

    // keep one release of the released image, which is latest
    expect([
        refused,
        (await owner.release.list({ spaceId: forge.space })).items.map((entry) => [
            entry.parent.id,
            entry.version,
            entry.image,
        ]),
        (await owner.package.get({ spaceId: forge.space, id })).latest,
        await resolve(UNRELEASED_VERSION),
        await resolve(LATEST_TAG),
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
    expect(await refusal(forge.publishImage(store, image, { commit: TEST_COMMIT }))).toEqual([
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
    await forge.publishImage(store, first, { commit: TEST_COMMIT });
    await forge.publishImage(store, second, { commit: TEST_COMMIT });

    // keep the one release of the first image, beside the library it released
    expect([
        (await owner.release.list({ spaceId: forge.space, where: { parent: { id } } })).items.map(
            (entry) => [entry.parent.id, entry.version, entry.image],
        ),
        (
            await owner.release.resolve({
                spaceId: forge.space,
                parentId: id,
                release: UNRELEASED_VERSION,
            })
        ).image,
    ]).toEqual([[[id, UNRELEASED_VERSION, first]], first]);
});

test("publish in dependency order", async () => {
    // image greeting with the answer build it requires in one store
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

    // publish greeting twice, with answer
    await forge.publishImage(store, image, { commit: TEST_COMMIT });
    await forge.publishImage(store, image, { commit: TEST_COMMIT });

    // record answer's release before greeting's, once each
    const answerId = BuildManifest.package(answer.manifest).id;
    const listed = await owner.release.list({ spaceId: forge.space });
    expect(
        listed.items.map((entry) => [
            entry.parent.id === answerId ? "answer" : "greeting",
            entry.version,
        ]),
    ).toEqual([
        ["answer", "2026.9.0"],
        ["greeting", "2026.9.0"],
    ]);
});

test("publish at its access", async () => {
    // image greeting, without an access, with answer, whose package file asks public access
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

    // publish both, asking no visibility
    await forge.publishImage(store, image, { commit: TEST_COMMIT });

    // list answer as its package file asks, and greeting unlisted, the default
    const listed = await owner.package.list({ spaceId: forge.space, orderBy: { name: "asc" } });
    expect(listed.items.map((entry) => [entry.name, entry.visibility])).toEqual([
        ["answer", "public"],
        ["greeting", "unlisted"],
    ]);
});

test("advance latest", async () => {
    // image greeting with answer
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

    // publish both twice
    await forge.publishImage(store, image, { commit: TEST_COMMIT });
    await forge.publishImage(store, image, { commit: TEST_COMMIT });

    // resolve the latest of each to its released version
    const latest = await Promise.all(
        [answer, greeting].map(async (reader) => {
            const { id, version } = BuildManifest.package(reader.manifest);
            const resolved = await owner.release.resolve({
                spaceId: forge.space,
                parentId: id,
                release: LATEST_TAG,
            });

            return { version, latest: resolved.version };
        }),
    );
    expect(latest).toEqual(latest.map(({ version }) => ({ version, latest: version })));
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
        requestId: RequestId.create(forge.environment),
        name: "answer",
        role: answer.manifest.role,
    });

    // release answer first, then greeting requiring it
    await forge.publish(greeting, "private", [answer]);
    const listed = await owner.release.list({ spaceId: forge.space });
    expect(
        listed.items.map((entry) => [
            entry.parent.id === BuildManifest.package(answer.manifest).id ? "answer" : "greeting",
            entry.version,
        ]),
    ).toEqual([
        ["answer", "2026.9.0"],
        ["greeting", "2026.9.0"],
    ]);
});

test("refuse yanked pins", async () => {
    // publish answer, then yank its release
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);
    await owner.release.yank({
        spaceId: forge.space,
        id: answer.release.id,
        requestId: RequestId.create(forge.environment),
        isYanked: true,
    });

    // refuse greeting's release pinning the yanked version
    const greeting = (await fixtureBuild("greeting")).reader;
    expect(await refusal(forge.publish(greeting, "private", [answer.reader]))).toEqual([
        "PRECONDITION_FAILED",
        "DEPENDENCY_BLOCKED",
        "cannot release with dependency '@example/answer@2026.9.0': it is yanked",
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
        "cannot publish release '2026.9.0': it precedes '2026.9.1', and releases publish in version order",
    ]);
});

test("publish without terms", async () => {
    // publish a release of a build declaring no terms
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);

    // fix no terms in the package's vocabulary
    const read = await owner.package.get({ spaceId: forge.space, id: published.packageId });
    expect(read.vocabulary).toEqual({});
});

test("administer releases", async () => {
    // publish a package into the owner's account
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const owner = forge.client(forge.owner);
    const [published] = (await owner.release.list({ spaceId: forge.space })).items;
    if (published === undefined) {
        throw new TypeError("the owner lists no release");
    }

    // expect the release, and a stranger refused it
    expect([
        [published.version, published.commit, published.deprecation, published.yankedAt],
        (await owner.release.get({ spaceId: forge.space, id: published.id })).id,
        await code(
            forge.client(forge.stranger()).release.get({ spaceId: forge.space, id: published.id }),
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
        (await owner.release.list({ spaceId: forge.space })).items.map((entry) => [
            `${named(entry)}@${entry.version}`,
            entry.id,
        ]),
    );
    const latest = async () =>
        (await owner.package.list({ spaceId: forge.space })).items
            .map((entry) => `${named({ parent: { id: entry.id } })} ${entry.latest}`)
            .toSorted();
    const deprecate = (key: string, message: string | null) =>
        owner.release.deprecate({
            spaceId: forge.space,
            id: found(releases, key),
            requestId: RequestId.create(forge.environment),
            message,
        });
    const yank = async (key: string, isYanked: boolean) =>
        (
            await owner.release.yank({
                spaceId: forge.space,
                id: found(releases, key),
                requestId: RequestId.create(forge.environment),
                isYanked,
            })
        ).yankedAt !== null;

    // deprecate the first version and withdraw the deprecation of the second
    const resolve = (selected: string) =>
        owner.release.resolve({
            spaceId: forge.space,
            parentId: answer.packageId,
            release: selected,
        });
    const deprecated = await deprecate("answer@2026.9.0", "use 2026.9.1");
    await deprecate("answer@2026.9.1", "broken");
    await deprecate("answer@2026.9.1", null);
    expect([
        deprecated.deprecation,
        (await resolve("2026.9.0")).deprecation,
        (await resolve(LATEST_TAG)).deprecation,
    ]).toEqual(["use 2026.9.1", "use 2026.9.1", null]);

    // yank the dependency and the newest version, which leaves the package no latest
    expect([
        await yank("answer@2026.9.0", true),
        await yank("answer@2026.9.1", true),
        await yank("answer@2026.9.1", true),
        await latest(),
        await refusal(resolve(LATEST_TAG)),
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
        (await resolve(LATEST_TAG)).version,
        await latest(),
        await refusal(
            forge.release({
                requestId: RequestId.create(forge.environment),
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
                await client.package.list({
                    spaceId: forge.space,
                    where: { account: { id: ACCOUNT_ID } },
                })
            ).items
                .map((entry) => entry.name)
                .toSorted(),
            await refusal(client.package.get({ spaceId: forge.space, id: greeting.packageId })),
            (await client.release.list({ spaceId: forge.space })).items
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
        await owner.package.list({ spaceId: forge.space, where: { account: { id: ACCOUNT_ID } } })
    ).items.find((entry) => entry.id === greeting.packageId);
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
                requestId: RequestId.create(forge.environment),
            }),
        ),
        (
            await owner.package.update({
                ...change,
                requestId: RequestId.create(forge.environment),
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
            ["NOT_FOUND", "NOT_FOUND", `package '${greeting.packageId}' not found`],
            ["answer@2026.9.0"],
        ],
    ]);

    // resolve names and releases as the stranger, hiding the private package
    const spaceId = forge.space;
    const resolve = (user: TestPerson, name: string) =>
        forge.client(user).package.resolve({ spaceId, name });
    const stranger = forge.stranger();
    const resolveRelease = (named: string) =>
        forge.client(stranger).release.resolve({
            spaceId,
            parentId: answer.packageId,
            release: named,
        });

    // resolve the name, the release by tag and by version, and refuse missing names and releases
    const resolved = await resolve(stranger, "@example/answer");
    expect([
        [resolved.id, resolved.name],
        (await resolveRelease(LATEST_TAG)).version,
        (await resolveRelease("2026.9.0")).image,
        await refusal(resolveRelease("next")),
        await refusal(resolve(stranger, "@other/answer")),
        (await resolve(forge.owner, "@example/greeting")).name,
        await refusal(resolve(stranger, "@example/greeting")),
    ]).toEqual([
        [answer.packageId, "answer"],
        "2026.9.0",
        answer.image,
        ["NOT_FOUND", "RELEASE_NOT_FOUND", `release 'next' of '${answer.packageId}' not found`],
        ["NOT_FOUND", "PACKAGE_NOT_FOUND", "package '@other/answer' not found"],
        "greeting",
        ["NOT_FOUND", "PACKAGE_NOT_FOUND", "package '@example/greeting' not found"],
    ]);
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
                    requestId: RequestId.create(forge.environment),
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
