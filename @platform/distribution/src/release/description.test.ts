import { LocalBuildStore } from "@destack/build";
import type { Environment } from "@destack/environment";
import { describeObjectConnection } from "@destack/object/inspect";
import { graph, PackageId, PackageVersion } from "@destack/package";
import { BuildImage, BuildListCache, BuildReader, BuildWriter } from "@destack/package/manifest";
import { Digest, found } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { describeSession } from "@destack/tunnel/inspect";
import { TargetFile } from "@tufjs/models";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { RepositoryConfiguration } from "../repository/configuration.ts";
import { DESCRIPTION_PATH } from "../repository/layout.ts";
import { ReleaseDescription } from "./description.ts";

/** The version of the published release. */
const VERSION = "2026.9.1";

/** A package with one declaration. */
const NOTE = PackageVersion.parse({
    id: "package-00000000-0000-7000-8000-00000000a001",
    name: "@example/note",
    version: VERSION,
});

/** A package without declarations. */
const LIBRARY = PackageVersion.parse({
    id: "package-00000000-0000-7000-8000-00000000a002",
    name: "@example/library",
    version: VERSION,
});

/** The declaration of the package. */
const DECLARATION: graph.Declaration = {
    moniker: graph.Moniker.parse(`${NOTE.id}/src/note.ts#note:object:note`),
    symbol: graph.Moniker.parse(`${NOTE.id}/src/note.ts#note`),
    kind: "object",
    kindPackageId: PackageId.parse("package-00000000-0000-7000-8000-00000000a003"),
    name: "note",
    description: { name: "note" },
};

test("publish and pull the descriptions of a release", async () => {
    // write the first-party releases of a distribution
    const host = testHost();
    const { files } = host;
    const directory = await files.makeTemporaryDirectory("destack-description-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const releases = join(directory, "releases");
    {
        await using store = await LocalBuildStore.temporary(host);
        const images = [
            await store.putImage(BuildImage.of(await putBuild(store, NOTE, [DECLARATION], host))),
            await store.putImage(BuildImage.of(await putBuild(store, LIBRARY, [], host))),
        ];
        await store.writeLayer(images, [], releases, "computer");
    }

    // publish their descriptions
    const description = new ReleaseDescription(VERSION);
    const archive = await description.archive(releases, host);
    const sha256 = await Digest.of(archive, host.crypto);
    const server = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
            new URL(request.url).pathname === `/targets/${sha256}.${DESCRIPTION_PATH}`
                ? new Response(archive)
                : new Response(null, { status: 404 }),
    });
    onTestFinished(() => server.stop());
    const target = new TargetFile({
        path: DESCRIPTION_PATH,
        length: archive.byteLength,
        hashes: { sha256 },
    });

    // pull them into a checkout
    const checkout = join(directory, "checkout");
    for (const path of Object.values(description.paths)) {
        await files.mkdir(dirname(join(checkout, path)), { recursive: true });
    }
    const variables = { DESTACK_RELEASE_ORIGIN: server.url.href };
    const configuration = new RepositoryConfiguration({
        ...host,
        process: { ...host.process, variables },
    });
    await description.pull(target, configuration, checkout, host);

    // read what each package compares
    const { declarations, connection, session } = description.paths;
    const read = async (path: string) =>
        new TextDecoder().decode(gunzipSync(await files.readFile(join(checkout, path))));
    expect(JSON.parse(await read(declarations))).toEqual({
        package: NOTE,
        declarations: [DECLARATION],
    });
    expect({
        connection: await read(connection),
        session: await read(session),
    }).toEqual({
        connection: JSON.stringify(describeObjectConnection()),
        session: JSON.stringify(describeSession()),
    });

    // take the files in the checkout for a release without the target
    await description.pull(undefined, configuration, checkout, host);

    // refuse the descriptions of another release, and a release without any
    const next = new ReleaseDescription("2026.9.2");
    await expect(next.pull(target, configuration, checkout, host)).rejects.toThrow(
        new Error(`file '${declarations}' does not describe release '2026.9.2'`),
    );
    await expect(next.pull(undefined, configuration, checkout, host)).rejects.toThrow(
        new Error(`release '2026.9.2' has no description '${next.paths.declarations}'`),
    );
});

/** Put a build of a package with its declarations into a store. */
async function putBuild(
    store: LocalBuildStore,
    release: PackageVersion,
    declarations: readonly graph.Declaration[],
    { crypto }: Pick<Environment, "crypto">,
): Promise<Digest> {
    // write the build in memory
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
    const write = async (path: string, contents: Uint8Array<ArrayBuffer>) => {
        await Promise.resolve(bytes.set(path, contents));
    };
    const writer = new BuildWriter({ write }, crypto);
    const manifest = await writer.finish({
        destack: VERSION,
        singletons: [],
        role: "builtin",
        sideEffects: false,
        package: release,
        declarations,
    });

    // read it as the store does
    const reader = new BuildReader(
        manifest,
        async (path) => await Promise.resolve(new Blob([found(bytes, path)]).stream()),
        crypto,
        new BuildListCache(),
    );

    return await store.put(reader);
}
