import type { TestPerson } from "@destack/account/test";
import { UniverseOrigin } from "@destack/account/address";
import { Pipe } from "@destack/environment";
import { NPM_PREFIX_HEADER } from "@destack/registry/npm";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { expect, refusal, test } from "@destack/test";
import { present, schema } from "@destack/schema";
import forgePackage from "../package.ts";
import { TestForge, TEST_COMMIT } from "../test/index.ts";
import { fixtureBuild } from "../../tests/fixture/build.ts";

/** Fetch npm from a forge through the universe, as a person or anonymously. */
function as(forge: TestForge, person?: TestPerson) {
    return async (input: URL) => {
        // forward as the universe does
        const { machine } = forge.home;
        const npm = UniverseOrigin.npm(
            (await machine.universe()).origin,
            await machine.universeId(),
        );
        const headers = { [NPM_PREFIX_HEADER]: new URL(npm).pathname };

        return await forge.endpoint(person).fetch(new Request(input, { headers }));
    };
}

test("serve packages to npm", async () => {
    // publish a private package
    const forge = await TestForge.open();
    await forge.publish((await fixtureBuild("answer")).reader);
    const npm = `${forge.origin}${forgePackage.mounts.npm.path}`;
    const listing = new URL(`${npm}/@example%2fanswer`);

    // list it to its owner, as Bun asks for a scoped package
    const listed = await as(forge, forge.owner)(listing);

    // refuse a request the universe did not forward
    const unforwarded = await forge.endpoint(forge.owner).fetch(new Request(listing));
    const packument: unknown = await listed.json();
    const file = "/@example/answer/-/answer-2026.9.0.tgz";
    const served = await as(forge, forge.owner)(new URL(`${npm}${file}`));
    const archive = new Uint8Array(await served.arrayBuffer());
    const { crypto, compression } = forge.environment;
    const integrity = `sha512-${new Uint8Array(await crypto.digest("SHA-512", archive)).toBase64()}`;

    // address the tarball at the universe's npm address, which forwards the caller's token on its origin
    const { machine } = forge.home;
    const universe = UniverseOrigin.npm(
        (await machine.universe()).origin,
        await machine.universeId(),
    );
    const tarball = `${universe}${file}`;
    expect([unforwarded.status, listed.status, packument]).toEqual([
        400,
        200,
        {
            name: "@example/answer",
            "dist-tags": { latest: "2026.9.0" },
            versions: {
                "2026.9.0": {
                    name: "@example/answer",
                    version: "2026.9.0",
                    dist: { tarball, integrity },
                },
            },
        },
    ]);

    // serve the release's sources below package/ in path order, without what its runtimes run
    const paths: string[] = [];
    const unzipped = Pipe.through(new Blob([archive]).stream(), compression.decompress("gzip"));
    for await (const entry of Tarball.read(unzipped)) {
        paths.push(entry.path);
        await TarballEntry.bytes(entry);
    }
    expect([served.status, paths]).toEqual([
        200,
        [
            "package/destack.json",
            "package/destack.package.js",
            "package/package.json",
            "package/src/answer.ts",
            "package/src/index.ts",
        ],
    ]);

    // refuse anonymous callers and strangers, concealing the package
    const refused = await Promise.all(
        [undefined, forge.stranger()].map(async (person) => {
            const response = await as(forge, person)(listing);
            const body: unknown = await response.json();

            return [response.status, body];
        }),
    );
    const missing = {
        defined: true,
        code: "NOT_FOUND",
        status: 404,
        message: "package '@example/answer' not found",
        domain: "@destack/forge",
        reason: "PACKAGE_NOT_FOUND",
    };
    expect(refused).toEqual([
        [404, missing],
        [404, missing],
    ]);
});

test("refuse npm clients a package the engine ships", async () => {
    // ask for a package before its publish, and publish it, from a machine shipping it
    const forge = await TestForge.open();
    const { reader } = await fixtureBuild("answer");
    await forge.home.restart({ builtins: [reader] });
    const npm = `${forge.origin}${forgePackage.mounts.npm.path}`;
    const ask = async (path: string) => {
        const response = await as(forge, forge.owner)(new URL(`${npm}${path}`));
        const body: unknown = await response.json();

        return [response.status, body];
    };
    const before = await ask("/@example%2fanswer");
    const { release } = await forge.publish(reader);

    // release it without an archive, for the engines it runs on
    expect([release.version, release.engine, release.npm, release.tarball]).toEqual([
        "2026.9.0",
        "*",
        null,
        null,
    ]);

    // answer its listing and its tarball alike, published or not, and never as not found
    const blocked = {
        defined: true,
        code: "PRECONDITION_FAILED",
        status: 412,
        message: "cannot install package '@example/answer' from npm: comes with the engine",
        domain: "@destack/forge",
        reason: "PACKAGE_BLOCKED",
    };
    const after = await Promise.all(
        ["/@example%2fanswer", "/@example/answer/-/answer-2026.9.0.tgz"].map(ask),
    );
    expect([before, ...after]).toEqual([
        [412, blocked],
        [412, blocked],
        [412, blocked],
    ]);
});

test("tag releases by channel", async () => {
    // publish a release on latest, then a newer one on next
    const forge = await TestForge.open();
    const answer = await forge.publish((await fixtureBuild("answer")).reader);
    const image = await forge.push(
        (await fixtureBuild("answer", "2026.9.1")).reader,
        forge.owner,
        [],
    );
    const next = await forge.release({
        parentId: answer.packageId,
        image,
        commit: TEST_COMMIT,
        channel: "next",
    });

    // list both channels as dist-tags
    const npm = `${forge.origin}${forgePackage.mounts.npm.path}`;
    const listed = await as(forge, forge.owner)(new URL(`${npm}/@example%2fanswer`));
    const tags = schema
        .looseObject({ "dist-tags": schema.record(schema.string(), schema.string()) })
        .parse(await listed.json())["dist-tags"];

    // yank the first release, then refuse pointing next back at it
    const owner = forge.client(forge.owner);
    await owner.release.yank({ spaceId: forge.space, id: answer.release.id, isYanked: true });
    const [channel] = await owner.channel.findMany({
        scope: forge.space,
        where: { name: "next" },
    });
    const refused = await refusal(
        owner.channel.update({
            spaceId: forge.space,
            id: present(channel, "the next channel").id,
            release: { id: answer.release.id },
        }),
    );

    // move only next on the newer publish, and keep channels off yanked releases
    expect([next.version, tags, refused]).toEqual([
        "2026.9.1",
        { latest: "2026.9.0", next: "2026.9.1" },
        [
            "PRECONDITION_FAILED",
            "CHANNEL_BLOCKED",
            "cannot point a channel at release '2026.9.0': it is yanked",
        ],
    ]);
});
