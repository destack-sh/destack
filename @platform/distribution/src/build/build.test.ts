import { LocalBuildStore } from "@destack/build";
import { BuildImage, BuildLayer, MemoryBuild } from "@destack/package/manifest";
import { Digest, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { PlatformBuild } from "./build.ts";

/** The package whose releases the layers ship. */
const ANSWER = {
    id: schema.identifier("package").parse("package-00000000-0000-7000-8000-00000000a001"),
    name: "@example/answer",
};

test("keep the last layer whole when writing the next one fails", async () => {
    // store two releases, each with a page the layer ships
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const release = async (version: string) => {
        const source = await MemoryBuild.write(
            new Map(),
            { role: "app", package: { ...ANSWER, version } },
            crypto,
        );
        const image = await store.putImage(BuildImage.of(await store.put(source)));
        const bytes = new TextEncoder().encode(version);
        await store.attachBytes(image, [{ path: "page.html", bytes, mediaType: "text/html" }]);
        const images = new Map([[ANSWER.name, image]]);
        const build = new PlatformBuild(
            new AsyncDisposableStack(),
            store,
            new Map(),
            images,
            version,
            "release",
            [],
        );

        return { build, page: await Digest.of(bytes, crypto) };
    };
    const first = await release("2026.1.0");
    const next = await release("2026.1.1");

    // write the first layer, then lose the next release's page from the store
    const directory = files.join(await files.makeTemporaryDirectory("test-assets-"), "assets");
    const written = await first.build.writeAssets(directory);
    const read = async () => {
        const layer = await BuildLayer.open(written, environment);

        return {
            digest: layer.digest,
            page: new TextDecoder().decode(await layer.read(first.page)),
            entries: await files.readDirectory(written, { recursive: true }),
        };
    };
    const before = await read();
    for (const { pack } of await store.blobs.placements([next.page])) {
        await store.blobs.storage.delete(pack);
    }

    // fail the next layer, and read the first one as before
    const failure = (await refusal(next.build.writeAssets(directory))).slice(0, 2);
    expect({ failure, page: before.page, after: await read() }).toEqual({
        failure: ["NOT_FOUND", "FILE_NOT_FOUND"],
        page: "2026.1.0",
        after: before,
    });
});
