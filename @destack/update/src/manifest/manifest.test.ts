import { Digest, nth } from "@destack/schema";
import { type Clock, Pipe } from "@destack/environment";
import { dirname, join } from "node:path";
import { testSimulation } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Manifest, type ManifestFile } from "./manifest.ts";

/** A file entry of a manifest, at a path. */
function file(path: string): ManifestFile {
    return { path, digest: Digest.parse("a".repeat(64)), size: 1, mode: 0o644 };
}

test.each([
    {
        name: "parent path",
        files: [file("../outside")],
        links: [],
        message: "could not read unsafe manifest path '../outside'",
    },
    {
        name: "absolute path",
        files: [file("/outside")],
        links: [],
        message: "could not read unsafe manifest path '/outside'",
    },
    {
        name: "drive path",
        files: [file("C:/outside")],
        links: [],
        message: "could not read unsafe manifest path 'C:/outside'",
    },
    {
        name: "relative link",
        files: [],
        links: [{ path: "bin/escape", target: "../../outside" }],
        message: "could not read manifest link 'bin/escape': it escapes its directory",
    },
    {
        name: "absolute link",
        files: [],
        links: [{ path: "escape", target: "/outside" }],
        message: "could not read manifest link 'escape': it escapes its directory",
    },
])("refuse a manifest with a $name before writing any file", async ({ files, links, message }) => {
    // parse the signed encoding of an unsafe manifest
    const parsed = refusal(
        Promise.resolve().then(() => Manifest.parse(JSON.stringify({ files, links }))),
    );

    // refuse it as unsafe, naming the offending entry
    expect(await parsed).toEqual(["INTERNAL_SERVER_ERROR", "MANIFEST_BROKEN", message]);
});

test("read manifests with later fields", () => {
    // add a field to the manifest, its file and its link
    const link = { path: "bin/destack", target: "../Destack/destack" };
    const read = Manifest.parse(
        JSON.stringify({
            files: [{ ...file("a"), later: 1 }],
            links: [{ ...link, later: 1 }],
            later: 1,
        }),
    );

    expect(read).toEqual(new Manifest([file("a")], [link]));
});

test("copy a file that moved, without the feed", async () => {
    // lay out a release with a file named by its digest, which the next has in another directory
    const environment = testSimulation().environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("destack-manifest-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const digest = await Digest.of("module", crypto);
    await files.mkdir(join(directory, "before", "blobs"), { recursive: true });
    await files.writeTextFile(join(directory, "before", "blobs", digest), "module");
    const path = `packages/${digest}`;
    const after = new Manifest([{ path, digest, size: 6, mode: 0o644 }], []);

    // check the next out over it, at a feed that does not answer
    const blobs = new URL("http://127.0.0.1:1/");
    const sources = [join(directory, "before")];
    await after.checkout(join(directory, "after"), { blobs, sources }, environment);
    expect(await files.readTextFile(join(directory, "after", path))).toBe("module");
});

test("continue a checkout with the files that arrived", async () => {
    // serve three blobs, the last only once the feed is back
    const world = testSimulation();
    const environment = world.environment("device");
    const { compression, files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("destack-manifest-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const texts = ["one", "two", "three"];
    const digests = await Promise.all(texts.map((text) => Digest.of(text, crypto)));
    const fetched: string[] = [];
    let isBack = false;
    const server = world.environment("feed").server.http({
        hostname: "127.0.0.1",
        fetch: (request) => {
            const text = texts[digests.findIndex((digest) => request.url.endsWith(digest))] ?? "";
            fetched.push(text);

            return text === "three" && !isBack
                ? new Response(null, { status: 503 })
                : new Response(
                      Pipe.through(new Blob([text]).stream(), compression.compress("gzip")),
                  );
        },
    });
    onTestFinished(() => server.stop(true));
    const manifest = new Manifest(
        texts.map((text, index) => ({
            path: text,
            digest: nth(digests, index),
            size: text.length,
            mode: 0o644,
        })),
        [{ path: "link", target: "one" }],
    );

    // fail with two files written, one of them then cut short, and check out again
    const options = { blobs: new URL(server.url), sources: [] };
    const failed = await refusal(manifest.checkout(directory, options, environment));
    await files.writeTextFile(join(directory, "two"), "tw");
    fetched.length = 0;
    isBack = true;
    await manifest.checkout(directory, options, environment);

    // expect the missing and the broken file alone fetched again
    const read = await Manifest.read(directory, environment);
    expect({
        failed: failed[1],
        fetched: fetched.toSorted(),
        isWhole: read.hasSameFiles(manifest),
    }).toEqual({
        failed: "REPOSITORY_UNAVAILABLE",
        fetched: ["three", "two"],
        isWhole: true,
    });
});

/** The pieces a slow answer comes in. */
const PIECES = 20;

/** Send bytes a piece every 20 seconds, up to a count of pieces and then nothing. */
function slowly(bytes: Uint8Array<ArrayBuffer>, count: number, clock: Clock): ReadableStream {
    const size = Math.ceil(bytes.byteLength / PIECES);
    let sent = 0;

    return new ReadableStream<Uint8Array>(
        {
            pull: async (controller) => {
                // send a piece, or wait without an end
                if (sent === count && count < PIECES) {
                    await new Promise(() => {});
                }
                await clock.sleep(20_000);
                controller.enqueue(bytes.subarray(sent * size, (sent + 1) * size));
                sent += 1;
                if (sent === PIECES) {
                    controller.close();
                }
            },
        },
        { highWaterMark: 0 },
    );
}

test("unpack a manifest's files, refusing a broken pack", async () => {
    // lay out files of several sizes, two of them alike and one empty, and a link
    const world = testSimulation();
    const environment = world.environment("device");
    const { compression, files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("destack-pack-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const source = join(directory, "source");
    const large = "large ".repeat(40_000);
    const texts = {
        "a/large": large,
        "b/one": "one",
        "b/same": "one",
        empty: "",
        "z/last": "last",
    };
    for (const [path, text] of Object.entries(texts)) {
        await files.mkdir(dirname(join(source, path)), { recursive: true });
        await files.writeTextFile(join(source, path), text);
    }
    await files.symlink("b/one", join(source, "link"));
    const manifest = await Manifest.read(source, environment);

    // serve its pack whole, cut in the middle, and with one byte changed
    const pack = await new Response(
        Pipe.through(manifest.pack(source, files), new TransformStream()),
    ).bytes();
    const changed = pack.slice();
    changed[pack.byteLength - 1] = 0;
    const packs = [pack, pack.slice(0, pack.byteLength - 2), changed];
    const digest = await Digest.of(manifest.encode(), crypto);
    const server = world.environment("feed").server.http({
        hostname: "127.0.0.1",
        fetch: async (request) => {
            const { pathname } = new URL(request.url);
            const [, index, path] = /^\/(\d)\/(.*)$/u.exec(pathname) ?? [];
            const bytes = path === `targets/packs/${digest}` ? packs[Number(index)] : undefined;

            // send the pack in slow pieces, or its first piece alone
            if (index === "4" || index === "5") {
                const body = Pipe.through(new Blob([pack]).stream(), compression.compress("gzip"));
                const packed = await new Response(body).bytes();

                return new Response(slowly(packed, index === "4" ? 1 : PIECES, environment.clock));
            }

            return bytes === undefined
                ? new Response(null, { status: 404 })
                : new Response(
                      Pipe.through(new Blob([bytes]).stream(), compression.compress("gzip")),
                  );
        },
    });
    onTestFinished(() => server.stop(true));

    // unpack the whole one and a slow one, and refuse the others and one the feed lacks
    const unpack = (index: number) =>
        manifest.unpack(
            join(directory, String(index)),
            new URL(`${index}/`, server.url),
            environment,
        );
    await unpack(0);
    const started = world.clock.now();
    await world.wait(unpack(5));
    const minutes = Math.floor((world.clock.now() - started) / 60_000);
    const read = await Manifest.read(join(directory, "0"), environment);
    expect({
        isSame: read.encode() === manifest.encode(),
        minutes,
        cut: await refusal(unpack(1)),
        changed: await refusal(unpack(2)),
        absent: await refusal(unpack(3)),
        silent: await world.wait(refusal(unpack(4))),
    }).toEqual({
        isSame: true,
        minutes: 6,
        cut: [
            "INTERNAL_SERVER_ERROR",
            "VERIFICATION_BROKEN",
            "could not verify blob 'z/last': it is truncated",
        ],
        changed: [
            "INTERNAL_SERVER_ERROR",
            "VERIFICATION_BROKEN",
            "could not verify 'z/last' of a pack: its digest does not match",
        ],
        absent: [
            "NOT_FOUND",
            "REPOSITORY_NOT_FOUND",
            `could not download pack '${digest}': HTTP 404`,
        ],
        silent: [
            "BAD_GATEWAY",
            "REPOSITORY_UNREACHABLE",
            "could not download: the repository sent nothing for 30 seconds",
        ],
    });
});

test("encode manifests canonically", () => {
    // build one manifest from entries in two orders
    const links = [{ path: "bin/destack", target: "../Destack/destack" }];
    const forward = new Manifest([file("a"), file("b/c")], links);
    const backward = new Manifest([file("b/c"), file("a")], links);

    // encode both the same, sorted by path
    expect([forward.encode(), backward.encode()]).toEqual([
        JSON.stringify({ files: [file("a"), file("b/c")], links }),
        JSON.stringify({ files: [file("a"), file("b/c")], links }),
    ]);
});
