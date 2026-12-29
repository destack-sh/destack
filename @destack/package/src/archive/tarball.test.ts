import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { join } from "node:path";
import { type Environment, Pipe } from "@destack/environment";
import { expect, test } from "@destack/test";
import { Tarball, TarballEntry } from "./tarball.ts";

/** The gzips of the same entries the determinism test runs at once. */
const GZIP_RUNS = 4;
/** The modules the determinism test archives. */
const GZIP_MODULES = 4;
/** The lines of each module, about 50 KiB each, so the archive spans three 64 KiB chunks. */
const GZIP_LINES = 2000;

/** Read a stream's bytes. */
async function read(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Give one entry of zeros, whose bytes are made as they are read. */
async function* zeros(size: number): AsyncGenerator<TarballEntry> {
    const chunk = new Uint8Array(65_536);
    const body = (async function* () {
        for (let left = size; left > 0; left -= chunk.byteLength) {
            yield chunk.subarray(0, Math.min(left, chunk.byteLength));
        }
    })();
    yield { path: "rows.jsonl", size, body };
}

/** Extract a tarball with the system tar into a directory. */
async function extract(
    archive: Uint8Array,
    directory: string,
    environment: Environment<"files" | "process">,
): Promise<void> {
    const { files } = environment;
    await files.writeFile(join(directory, "archive.tar"), archive);
    await files.mkdir(join(directory, "extracted"));
    const child = environment.process.spawn(["tar", "-xf", "archive.tar", "-C", "extracted"], {
        workingDirectory: directory,
        stderr: "pipe",
    });
    const [code, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (code !== 0) {
        throw new Error(`tar failed with ${code}: '${errors}'`);
    }
}

test("roundtrip paths through tar", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const directory = await environment.files.makeTemporaryDirectory("tarball-");

    // archive a short path, a path split into prefix and name, a path that fits only an extended header, and an empty file
    const files: Record<string, string> = {
        "manifest.json": "{}",
        [`${"nested/".repeat(20)}file.txt`]: "prefixed",
        [`long/${"x".repeat(200)}.txt`]: "extended",
        "empty.txt": "",
    };
    await extract(
        await read(
            Tarball.stream(
                (async function* () {
                    for (const [path, text] of Object.entries(files)) {
                        yield TarballEntry.of(path, new TextEncoder().encode(text));
                    }
                })(),
            ),
        ),
        directory,
        environment,
    );

    // extract every file with its exact contents
    const extracted = Object.fromEntries(
        await Promise.all(
            Object.keys(files).map(async (path): Promise<[string, string]> => [
                path,
                await environment.files.readTextFile(join(directory, "extracted", path)),
            ]),
        ),
    );
    expect(extracted).toEqual(files);
});

test("read every entry back", async () => {
    // archive a short path, a prefixed path, an extended path, an empty file and contents spanning blocks
    const files: { readonly path: string; readonly contents: Uint8Array<ArrayBuffer> }[] = [
        { path: "manifest.json", contents: new TextEncoder().encode("{}") },
        { path: `${"nested/".repeat(20)}file.txt`, contents: new TextEncoder().encode("prefixed") },
        { path: `long/${"x".repeat(200)}.txt`, contents: new TextEncoder().encode("extended") },
        { path: "empty.txt", contents: new Uint8Array(0) },
        { path: "blocks.bin", contents: new Uint8Array(1300).map((_, index) => index % 251) },
    ];
    const archived = await read(
        Tarball.stream(
            (async function* () {
                for (const file of files) {
                    yield TarballEntry.of(file.path, file.contents);
                }
            })(),
        ),
    );

    // read the written back whole and in 7-byte chunks, crossing every header and body
    const restored: { readonly path: string; readonly contents: Uint8Array<ArrayBuffer> }[] = [];
    for await (const entry of Tarball.read(new Blob([archived]).stream())) {
        restored.push({ path: entry.path, contents: await TarballEntry.bytes(entry) });
    }
    const chunked: { readonly path: string; readonly contents: Uint8Array<ArrayBuffer> }[] = [];
    for await (const entry of Tarball.read(sliced(archived, 7))) {
        chunked.push({ path: entry.path, contents: await TarballEntry.bytes(entry) });
    }

    // corrupt the first header's name and read again
    const corrupted = archived.slice();
    corrupted[0] = "M".charCodeAt(0) + 1;
    const refused = await Array.fromAsync(Tarball.read(new Blob([corrupted]).stream())).then(
        () => "read",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect([restored, chunked, refused]).toEqual([
        files,
        files,
        "tarball is invalid: a header checksum fails",
    ]);
});

test("write deterministic tarballs", async () => {
    // stream the same entries twice
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const first = await read(Tarball.stream(entries()));
    const second = await read(Tarball.stream(entries()));

    // compare the bytes, their size and first path, and the digest
    const digest = new Uint8Array(await crypto.digest("SHA-256", first)).toHex();
    expect([
        second,
        first.byteLength,
        new TextDecoder().decode(first.subarray(0, 20)),
        digest,
    ]).toEqual([
        first,
        512 * 6,
        "package/package.json",
        "3c4a84ed214243d8e535af2c5164b4f91302bbf5388e68ea147f71c97cd17d6e",
    ]);
});

test("gzip equal entries to equal bytes", async () => {
    // gzip the same entries of several chunks at once, on the host's gzip streams
    const { compression } = testHost();
    const [first, gzipped] = await Promise.all([
        read(Tarball.gzip(modules(), compression)),
        Promise.all(
            Array.from({ length: GZIP_RUNS }, () => read(Tarball.gzip(modules(), compression))),
        ),
    ]);

    // read the archive back out of the first
    const unzipped = Pipe.through(new Blob([first]).stream(), compression.decompress("gzip"));

    // give every run the first's bytes, which unzip to the archive
    expect([gzipped, await read(unzipped)]).toEqual([
        Array.from({ length: GZIP_RUNS }, () => first),
        await read(Tarball.stream(modules())),
    ]);
});

/** Stream a package manifest and an empty module. */
async function* entries(): AsyncGenerator<TarballEntry> {
    yield TarballEntry.of("package/package.json", new TextEncoder().encode('{"name":"a"}'));
    yield TarballEntry.of("package/build/index.js", new TextEncoder().encode("export {};\n"));
}

/** Stream modules of numbered lines, several archive chunks in all. */
async function* modules(): AsyncGenerator<TarballEntry> {
    for (let index = 0; index < GZIP_MODULES; index++) {
        const lines = Array.from(
            { length: GZIP_LINES },
            (_, line) => `export const v${line} = ${line * index};`,
        );
        yield TarballEntry.of(
            `package/module-${index}.js`,
            new TextEncoder().encode(lines.join("\n")),
        );
    }
}

/** Stream bytes in chunks of a size. */
function sliced(bytes: Uint8Array<ArrayBuffer>, size: number): ReadableStream<Uint8Array> {
    let offset = 0;

    return new ReadableStream({
        pull(controller) {
            // send the next chunk, then close at the end
            controller.enqueue(bytes.slice(offset, offset + size));
            offset += size;
            if (offset >= bytes.byteLength) {
                controller.close();
            }
        },
    });
}

test("read the size of an entry over 8 GiB", async () => {
    // archive files around the largest size of a ustar header, whose bytes are read on demand
    const sizes = [8 ** 11 - 1, 8 ** 11, 5 * 1024 ** 4];
    const found: number[] = [];
    for (const size of sizes) {
        const archive = Tarball.stream(zeros(size));

        // read the entry's header alone
        for await (const entry of Tarball.read(archive)) {
            found.push(entry.size);
            break;
        }
    }

    // expect each size as written
    expect(found).toEqual(sizes);
});

test("count an entry's blocks", () => {
    expect([0, 1, 511, 512, 513, 1024].map((size) => TarballEntry.length(size))).toEqual([
        512, 1024, 1024, 1024, 1536, 1536,
    ]);
});

test("read an archive to the end of its stream", async () => {
    // archive one file, then pad it with a zero record, as tar pads to its record size
    const archived = await read(
        Tarball.stream(
            (async function* () {
                yield TarballEntry.of("file.txt", new TextEncoder().encode("contents"));
            })(),
        ),
    );
    const padded = new Uint8Array([...archived, ...new Uint8Array(10_240)]);
    let isEnded = false;
    const source = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(padded);
        },
        pull(controller) {
            isEnded = true;
            controller.close();
        },
    });
    const paths = (await Array.fromAsync(Tarball.read(source))).map((entry) => entry.path);

    // refuse bytes after the end blocks
    const trailed = new Uint8Array([...archived, 1]);
    const refused = await Array.fromAsync(Tarball.read(new Blob([trailed]).stream())).then(
        () => "read",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect({ paths, isEnded, refused }).toEqual({
        paths: ["file.txt"],
        isEnded: true,
        refused: "tarball is invalid: has bytes after its end",
    });
});
