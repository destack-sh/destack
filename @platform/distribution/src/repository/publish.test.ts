import { CatalogueBucket } from "@destack/bucket/catalogue";
import { S3Server } from "@destack/bucket/s3";
import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { Manifest } from "@destack/update";
import {
    BLOBS,
    type Distribution,
    ReleaseRepository,
    SigningKey,
    TrustedRoot,
} from "@destack/update/publish";
import { COMMIT } from "@destack/update/test";
import { dirname, join } from "node:path";
import { RepositoryConfiguration } from "./configuration.ts";
import { publish } from "./publish.ts";

/** The credentials of the release storage. */
const CREDENTIALS = { accessKeyId: "rehearsal", secretAccessKey: "disposable-rehearsal-secret" };

/** The origin of the release storage and of the feed. */
const ORIGIN = "http://127.0.0.1:9000/";

/** The target of the release. */
const TARGET = "aarch64-apple-darwin";

/** The directory of the release's resources. */
const RESOURCES = "Destack.app/Contents/Resources";

/** The files of the release, besides the toolchain's manifest. */
const RELEASE = {
    "Destack.app/Contents/Helpers/destack": "run",
    [`${RESOURCES}/shared.js`]: "shared",
};

/** The files of the toolchain, one of them in the release too. */
const TOOLCHAIN = { "bin/tsc": "compile", "lint.js": "lint", "shared.js": "shared" };

/** Sign a release with its toolchain, before a feed that stores nothing yet. */
async function open() {
    // run at the host's time, which TUF checks expiry on, with files in a directory of the test's own
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("destack-feed-");
    onTestFinished(() => host.files.remove(directory, { recursive: true, force: true }));
    const { userId, executable, script, runtime } = host.process;
    const simulation = testSimulation({
        start: host.clock.now(),
        process: {
            arguments: [],
            variables: {
                DESTACK_PROFILE: "release",
                DESTACK_RELEASE_BUCKET: "releases",
                DESTACK_RELEASE_S3_URL: ORIGIN,
                DESTACK_RELEASE_ORIGIN: ORIGIN,
                CLOUDFLARE_RELEASE_ACCESS_KEY_ID: CREDENTIALS.accessKeyId,
                CLOUDFLARE_RELEASE_SECRET_ACCESS_KEY: CREDENTIALS.secretAccessKey,
            },
            workingDirectory: directory,
            id: 1,
            userId,
            executable,
            script,
            runtime,
        },
    });

    // serve the bucket over S3, and its files at the feed's origin
    const storage = simulation.environment("storage");
    const bucket = await CatalogueBucket.open(join(directory, "bucket"), "releases", storage);
    onTestFinished(() => bucket[Symbol.asyncDispose]());
    const lost = new Set<string>();
    const requests: string[] = [];
    const s3 = new S3Server({
        region: "auto",
        environment: storage,
        credentials: async () => CREDENTIALS,
        open: async () => bucket,
    });
    const server = storage.server.http({
        hostname: "127.0.0.1",
        port: 9000,
        fetch: async (request) => {
            const path = new URL(request.url).pathname.slice(1);
            if (path.startsWith("releases")) {
                requests.push(`${request.method} ${path.replace("releases/", "")}`);

                // confirm the upload of a lost file without storing it
                const isLost = request.method === "PUT" && lost.has(path.slice("releases/".length));

                return isLost ? new Response(null) : await s3.fetch(request);
            }
            const file = await bucket.get(path);

            return new Response(file === null ? null : file.body, {
                status: file === null ? 404 : 200,
            });
        },
    });
    onTestFinished(() => server.stop(true));

    // sign the feed's root with disposable keys
    const environment = simulation.environment("release");
    const { crypto, files } = environment;
    const generate = () => SigningKey.generate("ed25519", crypto);
    const roots = [await generate(), await generate(), await generate()];
    const keys = {
        targets: await generate(),
        snapshot: await generate(),
        timestamp: await generate(),
    };
    const root = TrustedRoot.create(
        1,
        roots.map((key) => key.public),
        {
            targets: keys.targets.public,
            snapshot: keys.snapshot.public,
            timestamp: keys.timestamp.public,
        },
        new Date(environment.clock.now() + 365 * 86_400_000).toISOString(),
        environment,
    );
    for (const key of roots.slice(0, 2)) {
        await key.sign(root);
    }

    // write the toolchain, then the release with the toolchain's manifest
    const write = async (name: string, contents: Readonly<Record<string, string>>) => {
        for (const [path, text] of Object.entries(contents)) {
            await files.mkdir(dirname(join(directory, name, path)), { recursive: true });
            await files.writeTextFile(join(directory, name, path), text);
        }

        return join(directory, name);
    };
    const toolchain = await write("toolchain", TOOLCHAIN);
    const manifest = await Manifest.read(toolchain, environment);
    const release = await write("release", {
        ...RELEASE,
        [`${RESOURCES}/toolchain.json`]: manifest.encode(),
    });

    // sign both
    const signed = join(directory, "signed");
    const common = { target: TARGET, version: "2026.9.1", commit: COMMIT };
    const distributions: Distribution[] = [
        { ...common, kind: "release", directory: release, formats: {} },
        { ...common, kind: "toolchain", directory: toolchain, manifest },
    ];
    await ReleaseRepository.create(signed, 2, root, keys, distributions, environment);
    const configuration = new RepositoryConfiguration(environment, { root });
    const stored = async () => (await bucket.list()).files.map(({ key }) => key);

    return { directory, environment, configuration, signed, manifest, lost, requests, stored };
}

test("publish a toolchain that a person can check out", async () => {
    // publish the release, then check its toolchain out from the feed
    const { directory, environment, configuration, signed, manifest } = await open();
    await publish(signed, configuration, environment);
    const checkout = join(directory, "checkout");
    await environment.files.mkdir(checkout);
    const blobs = new URL(BLOBS, ORIGIN);
    await manifest.checkout(checkout, { blobs, sources: [] }, environment);
    const unpacked = join(directory, "unpacked");
    await environment.files.mkdir(unpacked);
    await manifest.unpack(unpacked, new URL(ORIGIN), environment);

    // read both, the one from the blobs and the one from the pack
    const read = async (from: string) => (await Manifest.read(from, environment)).encode();
    expect([await read(checkout), await read(unpacked)]).toEqual([
        manifest.encode(),
        manifest.encode(),
    ]);
});

test("continue an interrupted upload with the missing blobs alone", async () => {
    // interrupt a publication by losing one blob
    const { environment, configuration, signed, manifest, lost, requests } = await open();
    const { digest } = present(
        manifest.files.find(({ path }) => path === "lint.js"),
        "the file",
    );
    lost.add(`${BLOBS}${digest}`);
    await publish(signed, configuration, environment).catch(() => undefined);
    lost.clear();

    // publish again, asking for no blob one by one
    requests.length = 0;
    await publish(signed, configuration, environment);
    expect(requests.filter((request) => request.includes(BLOBS))).toEqual([
        `PUT ${BLOBS}${digest}`,
    ]);
});

test("refuse a file that nothing references", async () => {
    // add a blob that no manifest lists
    const { environment, configuration, signed, stored } = await open();
    const stray = `${BLOBS}${"0".repeat(64)}`;
    await environment.files.writeTextFile(join(signed, stray), "stray");

    // refuse it before any upload
    await expect(publish(signed, configuration, environment)).rejects.toThrow(
        `release directory is invalid: nothing references 1 files, such as '${stray}'`,
    );
    expect(await stored()).toEqual([]);
});

test("keep a release without a blob from becoming current", async () => {
    // lose a blob of the toolchain on its way to the storage
    const { environment, configuration, signed, manifest, lost, stored } = await open();
    const { digest } = present(
        manifest.files.find(({ path }) => path === "lint.js"),
        "the file",
    );
    lost.add(`${BLOBS}${digest}`);

    // refuse the release, then publish it once the blob arrives
    const refused = publish(signed, configuration, environment);
    await expect(refused).rejects.toThrow(
        `release storage lacks 1 of 6 blobs, such as '${BLOBS}${digest}'`,
    );
    const before = (await stored()).includes("metadata/timestamp.json");
    lost.clear();
    await publish(signed, configuration, environment);
    const after = (await stored()).includes("metadata/timestamp.json");
    expect({ before, after }).toEqual({ before: false, after: true });
});
