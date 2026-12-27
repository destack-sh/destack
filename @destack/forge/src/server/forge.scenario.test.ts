import objectPackage from "@destack/object/package";
import type { TestPerson } from "@destack/account/test";
import { TestSpace } from "@destack/machine/test";
import registryPackage from "@destack/registry/package";
import { expect, refusal, test } from "@destack/test";
import { BuildObject, BuildOrigin, RemoteBuildStore } from "@destack/build/store";
import { TestBuildStore } from "@destack/build/test";
import { BuildImage, BuildManifest } from "@destack/package/manifest";
import { Digest } from "@destack/schema";
import { UNRELEASED_MILLISECONDS } from "./index.ts";
import { account } from "@destack/account/object";
import { TEST_COMMIT } from "../test/release.ts";
import forgePackage from "../package.ts";
import { ACCOUNT_ID, TestForge } from "../test/index.ts";
import { fixtureBuild } from "../../tests/fixture/build.ts";
import { MemoryBuild } from "@destack/package/manifest";
import { PackageName, PackageVersion } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";

/** Write the forge's body for a build a caller cannot read or that does not exist. */
function notFound(digest: Digest) {
    return {
        code: "NOT_FOUND",
        defined: true,
        domain: "@destack/forge",
        message: `build '${digest}' not found`,
        reason: "BUILD_NOT_FOUND",
        status: 404,
    };
}

/** How long an unreferenced blob stays before deletion: a blob store's hour of grace. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** The npm release whose unit the closure package depends on. */
const TINY = { name: "tiny", version: "1.0.0", integrity: "sha512-dGlueQ==" };

/** The package whose build depends on the tiny npm unit. */
const CLOSURE = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000c105",
    name: "@example/closure",
    version: "2026.9.0",
});

test("serve release builds", async () => {
    // publish a private package, and copy its build by digest into another store as the owner
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader);
    const { environment } = forge.home;
    await using copied = await TestBuildStore.create(environment);
    const root = { kind: "manifest", digest: published.manifest } as const;
    const source = new RemoteBuildStore(
        `${forge.origin}${forgePackage.mounts.builds.path}/${BuildObject.path(root)}/`,
        forge.endpoint(forge.owner).fetch,
    );
    await copied.pull(source, root, "all", BuildOrigin.machine);

    // refuse anonymous and other callers and an unknown build, and serve the build once yanked
    const stranger = forge.stranger();
    const read = (digest: Digest, person?: TestPerson) =>
        as(forge, person)(
            new URL(`${forge.origin}${forgePackage.mounts.builds.path}/${digest}/manifest.json`),
            {},
        );
    const unknown = Digest.parse("0".repeat(64));
    const refused = [
        await answered(await read(published.manifest)),
        await answered(await read(published.manifest, stranger)),
        await answered(await read(unknown, forge.owner)),
    ];
    await forge.client(forge.owner).release.yank({
        spaceId: forge.space,
        id: published.release.id,
        isYanked: true,
    });
    const yanked = await read(published.manifest, forge.owner);
    await yanked.body?.cancel();
    expect({
        copied: (await copied.contents(published.manifest)).manifest,
        refused,
        yanked: yanked.status,
    }).toEqual({
        copied: published.reader.manifest,
        refused: [
            [404, notFound(published.manifest)],
            [404, notFound(published.manifest)],
            [404, notFound(unknown)],
        ],
        yanked: 200,
    });
});

test("store a publisher's push before its release", async () => {
    // publish the package, and push its next version
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const build = await fixtureBuild("answer", "2026.9.1");
    const image = await forge.push(build.reader, forge.owner);
    const versions = async () =>
        (await forge.client(forge.owner).release.findMany({ scope: forge.space }))
            .map((release) => release.version)
            .toSorted();
    const isStored = await (await forge.store()).contains(image);
    const staged = await versions();

    // release it later from what is stored
    await forge.release({
        parentId: BuildManifest.package(build.reader.manifest).id,
        image,
        commit: TEST_COMMIT,
    });
    expect({ isStored, staged, released: await versions() }).toEqual({
        isStored: true,
        staged: ["2026.9.0"],
        released: ["2026.9.0", "2026.9.1"],
    });
});

test("accept uploads from the publishers of an account", async () => {
    // publish a package, and copy its image to the computer of another person
    const forge = await TestForge.open();
    const { image } = await forge.publish((await fixtureBuild("answer")).reader, "public");
    const store = await forge.store();
    const { home } = forge;
    const stranger = forge.stranger();
    const enrolled = await home.universe.enroll(
        stranger,
        stranger.account,
        "http://stranger.test/",
    );
    const computer = await TestSpace.empty({ world: home, owner: stranger, machine: enrolled });
    await using copied = await TestBuildStore.create(forge.environment);
    await copied.pull(store, { kind: "image", digest: image }, "all", BuildOrigin.machine);

    // attach a file there, and push it as the computer, its person and the publisher
    const bytes = new TextEncoder().encode("a note");
    await copied.attachBytes(image, [{ path: "note.txt", bytes, mediaType: "text/plain" }]);
    const registry = computer.machine.fetch(registryPackage.id, { partition: forge.space });
    const pushes = {
        computer: () => computer.machine.cache.push(copied, image, ACCOUNT_ID, registry),
        person: () => forge.builds("example", stranger).push(copied, [image]),
        handle: () => forge.builds(stranger.handle, stranger).push(copied, [image]),
        publisher: () => forge.builds("example", forge.owner).push(copied, [image]),
    };
    const outcomes: Record<string, unknown> = {};
    for (const [name, push] of Object.entries(pushes)) {
        const pushed = await refusal(push());
        const paths = (await store.attachments(image)).map((file) => file.path);
        outcomes[name] = [Array.isArray(pushed) ? pushed[1] : pushed, paths];
    }
    expect(outcomes).toEqual({
        computer: ["UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND", []],
        person: ["UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND", []],
        handle: ["UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND", []],
        publisher: ["done", ["note.txt"]],
    });
});

test("authorize manifest pushes", async () => {
    // publish the package as its owner, and store its next build to push as a stranger
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const build = await fixtureBuild("answer", "2026.9.1");
    const manifest = build.reader.bytes;
    const digest = await build.reader.digest();
    const stranger = forge.stranger();
    const handle = PackageName.split(build.reader.manifest.package.name).handle;
    await using pushed = await TestBuildStore.create(forge.environment);
    const image = await pushed.putImage(BuildImage.of(await pushed.putIndexed(build.reader)));
    const push = async () => refusal(forge.builds(handle, stranger).push(pushed, [image]));

    // post the manifest as the owner outside an account and as the stranger below its handle
    const builds = `${forge.origin}${forgePackage.mounts.builds.path}`;
    const post = (person: TestPerson, path: string) =>
        as(forge, person)(new URL(`${builds}/${path}manifests`), {
            method: "POST",
            body: Tarball.stream(
                (async function* () {
                    yield TarballEntry.of(digest, manifest);
                })(),
            ),
            headers: { "content-type": "application/x-tar" },
        });
    const outside = await post(forge.owner, "");
    const posted = await post(stranger, `${handle}/`);
    const isStored = await (await forge.store()).contains(digest);

    // refuse the stranger, make them a publisher at the account service and push once the replica follows
    const refused = await push();
    await forge.owner.client(objectPackage).relationship.create({
        object: account.reference(forge.owner.subject.id, ACCOUNT_ID),
        relation: "publisher",
        subject: stranger.subject,
    });
    await forge.simulation.idle();

    // refuse both posts with the forge's own error, storing nothing
    const outsideAccount = {
        defined: true,
        code: "NOT_FOUND",
        status: 404,
        message: "upload target account not found",
        reason: "UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND",
        domain: "@destack/forge",
    };
    expect({
        outside: [outside.status, await outside.json()],
        posted: [posted.status, await posted.json()],
        isStored,
    }).toEqual({
        outside: [404, outsideAccount],
        posted: [404, outsideAccount],
        isStored: false,
    });

    // refuse the stranger's push at its first request, and accept it once they publish
    expect(refused).toEqual([
        "NOT_FOUND",
        "UPLOAD_OUTSIDE_ACCOUNT_NOT_FOUND",
        "upload target account not found",
    ]);
    expect({
        accepted: await push(),
        isStored: await (await forge.store()).contains(digest),
    }).toEqual({
        accepted: "done",
        isStored: true,
    });
});

test("collect unreleased builds", async () => {
    // publish one build and push the next without releasing it
    const forge = await TestForge.open();
    const published = await forge.publish((await fixtureBuild("answer")).reader, "public");
    const next = (await fixtureBuild("answer", "2026.9.1")).reader;
    await forge.push(next);
    const unreleased = await next.digest();
    const store = await forge.store();
    const stored = async () => ({
        released: await store.contains(published.manifest),
        unreleased: await store.contains(unreleased),
    });

    // retain the unreleased build within its lease, and free it once the lease ends
    const { clock } = forge.environment;
    await forge.simulation.jump(clock.now());
    const within = await stored();
    await forge.simulation.jump(clock.now() + UNRELEASED_MILLISECONDS + 1000);

    // delete the manifest a grace after the collection found it free, then its files a grace later
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);
    expect({ within, after: await stored() }).toEqual({
        within: {
            released: true,
            unreleased: true,
        },
        after: {
            released: true,
            unreleased: false,
        },
    });

    // read and verify every file of the released build after the collection
    const files = await (await store.contents(published.manifest)).references();
    const sizes = await Promise.all(files.map(async (file) => (await store.file(file)).length));
    expect(sizes).toEqual(files.map((file) => file.size));
});

test("retain released builds", async () => {
    // push a build, then release it as the owner signed in again
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const build = await fixtureBuild("answer", "2026.9.1");
    await forge.push(build.reader);
    const manifest = await build.reader.digest();
    await forge.signOwnerIn();
    const released = await forge.publish(build.reader);

    // wake past its lease, and past the two graces that delete an unreleased build
    const { clock } = forge.environment;
    await forge.simulation.jump(clock.now() + UNRELEASED_MILLISECONDS + 1000);
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);

    // keep the build the release images, and every file of it
    const store = await forge.store();
    const files = await (await store.contents(manifest)).references();
    const sizes = await Promise.all(files.map(async (file) => (await store.file(file)).length));
    expect({
        root: (await store.image(released.release.image)).root,
        isStored: await store.contains(manifest),
        sizes,
    }).toEqual({
        root: manifest,
        isStored: true,
        sizes: files.map((file) => file.size),
    });
});

test("serve npm units", async () => {
    // keep a build
    const forge = await TestForge.open();
    const { environment } = forge.home;
    const { crypto } = environment;
    const encoder = new TextEncoder();
    const output = {
        runtime: "bun" as const,
        emit: true,
        workloads: {},
        views: {},
        directory: "bun",
    };
    const unit = await MemoryBuild.write(
        new Map([
            ["package.json", encoder.encode(JSON.stringify(TINY))],
            ["bun/index.js", encoder.encode("export const tiny = 1;\n")],
            ["bun/index.d.ts", encoder.encode("export declare const tiny: number;\n")],
        ]),
        {
            role: "app",
            package: TINY,
            outputs: { bun: { ...output, exports: {}, peers: {} } },
        },
        crypto,
    );
    const unitManifest = await unit.digest();
    const build = await MemoryBuild.of(CLOSURE, [], crypto, {
        files: new Map([["bun/index.js", encoder.encode('export { tiny } from "tiny";\n')]]),
        outputs: {
            bun: {
                ...output,
                exports: {
                    ".": { path: "bun/index.js", imports: ["tiny"], stylesheets: [], assets: [] },
                },
                peers: {},
            },
        },
        requires: { tiny: TINY.version },
    });
    const buildManifest = await build.digest();

    // publish the build in an image with its unit
    const published = await forge.publish(build, "private", [unit]);
    await using copied = await TestBuildStore.create(environment);
    const builds = `${forge.origin}${forgePackage.mounts.builds.path}`;
    const root = { kind: "image", digest: published.image } as const;
    const source = new RemoteBuildStore(
        `${builds}/${BuildObject.path(root)}/`,
        forge.endpoint(forge.owner).fetch,
    );
    await copied.pull(source, root, ["bun"], BuildOrigin.machine);

    // refuse the build to a stranger
    const refused = await answered(
        await as(forge, forge.stranger())(new URL(`${builds}/${buildManifest}/manifest.json`), {}),
    );

    // retain both past their leases and the two graces that delete an unreleased build
    const store = await forge.store();
    const { clock } = forge.environment;
    await forge.simulation.jump(clock.now() + UNRELEASED_MILLISECONDS + 1000);
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);
    await forge.simulation.jump(clock.now() + GRACE_MILLISECONDS);
    expect({
        copied: [
            await copied.containsOutput(unitManifest, "bun"),
            await copied.containsOutput(buildManifest, "bun"),
        ],
        refused,
        kept: [await store.contains(unitManifest), await store.contains(buildManifest)],
    }).toEqual({
        copied: [true, true],
        refused: [404, notFound(buildManifest)],
        kept: [true, true],
    });
});

/** Read a response as its status and its JSON body. */
async function answered(response: Response): Promise<[number, unknown]> {
    return [response.status, await response.json()];
}

/** Fetch from a forge as a person with their token, or anonymously. */
function as(forge: TestForge, person?: TestPerson) {
    return (input: URL, options: RequestInit) =>
        forge.endpoint(person).fetch(new Request(input, options));
}
