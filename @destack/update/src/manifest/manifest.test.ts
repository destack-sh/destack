import { Digest } from "@destack/schema";
import { join } from "node:path";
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
