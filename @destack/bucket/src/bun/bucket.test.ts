import { blobTable, sql } from "@destack/db";
import { testSimulation, testWorldOptions } from "@destack/test/world";
import { present, Uuid, nth } from "@destack/schema";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { join } from "node:path";
import { type UploadedPart, StorageClass } from "../bucket/index.ts";
import { collectLater } from "./test/collect.ts";
import { LocalBucket } from "./index.ts";
import {
    exerciseContents,
    exerciseConditions,
    exerciseListing,
    exerciseGroups,
    exerciseMarkers,
} from "../../tests/scenario/bucket.ts";
import { runR2 } from "../../tests/cloudflare/local.ts";
import { connectBunSqlite } from "@destack/db/bun";
import { part, upload } from "../catalogue/stack/db.ts";
import { CatalogueStorage } from "../catalogue/storage.ts";
import { Simulation } from "@destack/environment/simulation";
import { UPLOAD_RETENTION } from "../catalogue/multipart.ts";
import { exerciseMultipart } from "../../tests/scenario/multipart.ts";

/** The files the stress test puts, 1.6 ms each on macOS for the fsync of blob and directory. */
const STRESS_FILES = 25;

test("put read and delete files", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-stress-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);

    // put the files one at a time, read each back, then delete every other one
    const keys = Array.from(
        { length: STRESS_FILES },
        (_, index) => `file-${String(index).padStart(4, "0")}`,
    );
    for (const key of keys) {
        await bucket.put(key, `contents of ${key}`);
    }
    const read = await Promise.all(
        keys.map(async (key) => present(await bucket.get(key), key).text()),
    );
    const kept = keys.filter((_, index) => index % 2 === 0);
    await bucket.delete(keys.filter((_, index) => index % 2 === 1));
    await collectLater(simulation, bucket);

    // read every file as written, and leave the kept files' blobs
    expect({
        read,
        blobs: (await world.files.readDirectory(join(directory, "files")))
            .map((entry) => entry.name)
            .toSorted(),
    }).toEqual({
        read: keys.map((key) => `contents of ${key}`),
        blobs: kept.map((key) => digestOf(`contents of ${key}`)).toSorted(),
    });
});

test("retain across reopen", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-reopen-");
    // refuse creating a bucket without the scope it belongs to
    expect(await refusal(LocalBucket.open(directory, undefined, world))).toEqual([
        "NOT_FOUND",
        "BUCKET_NOT_FOUND",
        `bucket at '${directory}' not found`,
    ]);

    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        await bucket.put("document", "original", {
            httpMetadata: { contentType: "text/plain" },
        });
        const failure = new Error("upload interrupted");
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode("partial"));
                controller.error(failure);
            },
        });
        await expect(bucket.put("document", body)).rejects.toThrow(failure);
        expect(
            await refusal(bucket.put("document", "changed", { sha256: "0".repeat(64) })),
        ).toEqual([
            "BAD_REQUEST",
            "CONTENT_INVALID",
            "object checksum is invalid: it does not match its contents",
        ]);
    }
    await using restored = await LocalBucket.open(directory, "space-test", world);
    const document = present(await restored.get("document"), "document");
    expect(await new Response(document.body).text()).toBe("original");
    expect(document.httpMetadata.contentType).toBe("text/plain");
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("original")]);
});

test("recover after termination", async () => {
    // start a child that commits a file, then stalls inside a second upload
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-crash-");
    const module = new URL("./index.ts", import.meta.url).href;
    const bun = import.meta.resolve("@destack/environment/bun");
    const script = `
        import { LocalBucket } from ${JSON.stringify(module)};
        import { BunEnvironment } from ${JSON.stringify(bun)};
        setInterval(() => {}, 1000);
        const bucket = await LocalBucket.open(${JSON.stringify(directory)}, "space-test", BunEnvironment.system);
        await bucket.put("document", "committed");
        let sent = false;
        await bucket.put("document", new ReadableStream({
            pull(controller) {
                if (!sent) {
                    sent = true;
                    controller.enqueue(new TextEncoder().encode("partial"));
                } else {
                    console.log("ready");
                    return new Promise(() => {});
                }
            }
        }));
    `;
    const preload = fileURLToPath(import.meta.resolve("@destack/package/bun/preload"));
    const { executable } = world.process;
    const child = world.process.spawn(
        [executable, "--no-env-file", "--preload", preload, "--eval", script],
        { stdout: "pipe", stderr: "inherit" },
    );

    // kill the child once it stalls, reading its exit signal
    const reader = child.stdout.getReader();
    const ready = await reader.read();
    reader.releaseLock();
    child.kill("SIGKILL");
    await child.exited;
    await child.stdout.cancel();

    // reopen the bucket once the operating system releases the lock, keeping the interrupted write until a sweep
    await using restored = await LocalBucket.open(directory, "space-test", world);
    const document = present(await restored.get("document"), "document");
    const listed = async () =>
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name);
    const reopened = (await listed()).length;
    expect([
        new TextDecoder().decode(ready.value),
        child.signal,
        await new Response(document.body).text(),
        reopened,
        await restored.sweep(),
        await listed(),
    ]).toEqual(["ready\n", "SIGKILL", "committed", 2, true, [digestOf("committed")]]);
});

test("close after consuming", async () => {
    // write a two-chunk file, and read it whole in one open and cancel its body in the next
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-close-");
    const written = new Uint8Array(128 * 1024).map((_, index) => index % 251);
    const read: boolean[] = [];
    for (const operation of ["consume", "cancel"] as const) {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        await bucket.put("document", written);
        const file = present(await bucket.get("document"), "file");
        if (operation === "consume") {
            const bytes = await file.bytes();
            read.push(bytes.every((byte, index) => byte === written[index]));
        } else {
            await file.body.cancel();
        }
    }

    // read the whole file once, and close both opens without waiting on the bodies
    expect(read).toEqual([true]);
});

test("sweep abandoned files", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-recovery-");
    let uploadId: string;
    let selected: UploadedPart;
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        await bucket.put("document", "retained");
        const multipart = await bucket.createMultipartUpload("multipart");
        uploadId = multipart.uploadId;
        selected = await multipart.uploadPart(1, "retained part");
    }

    // leave more unreferenced blobs than one sweep query can take, and an interrupted write
    for (let index = 0; index < 501; index++) {
        await world.files.writeTextFile(
            join(directory, "files", digestOf(`abandoned ${index}`)),
            "abandoned",
        );
    }
    await world.files.writeTextFile(
        join(directory, "files", `.${Uuid.v4(world.random)}`),
        "interrupted",
    );
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const reopened = (await world.files.readDirectory(join(directory, "files"))).map(
        (entry) => entry.name,
    ).length;
    expect([
        await present(await bucket.get("document"), "document").text(),
        reopened,
        await bucket.sweep(),
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name)
            .length,
    ]).toEqual(["retained", 504, true, 2]);
    await bucket.resumeMultipartUpload("multipart", uploadId).complete([selected]);
    expect(await present(await bucket.get("multipart"), "multipart").text()).toBe("retained part");
});

test("report reclamation failures", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-collect-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    await bucket.put("document", "original");
    const path = join(directory, "files", digestOf("original"));
    const retained = `${path}.retained`;

    // prevent unlinking the old version without changing the published replacement
    await world.files.rename(path, retained);
    await world.files.mkdir(path);
    await world.files.writeTextFile(join(path, "blocked"), "prevent removal");
    try {
        const replacement = await bucket.put("document", "replacement");
        expect(await bucket.head("document")).toEqual(replacement);
        expect(await refusal(collectLater(simulation, bucket))).toEqual([
            "CONFLICT",
            "FILE_EXISTS",
            `cannot remove ${path}: ENOTEMPTY`,
        ]);
        expect(await present(await bucket.get("document"), "document").text()).toBe("replacement");
    } finally {
        await world.files.remove(path, { recursive: true });
        await world.files.rename(retained, path);
    }

    await bucket.collect();
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("replacement")]);
    await Promise.all([bucket[Symbol.asyncDispose](), bucket[Symbol.asyncDispose]()]);
});

test("share copied contents", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-copy-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const source = await bucket.put("source", "shared", {
        httpMetadata: { contentType: "text/plain" },
        customMetadata: { author: "alice" },
    });

    // copy with the source's metadata, or with replaced metadata and storage class
    const copy = await bucket.copy("source", "copy");
    const replaced = await bucket.copy("source", "replaced", {
        httpMetadata: { contentType: "text/markdown" },
        customMetadata: {},
        storageClass: "InfrequentAccess",
    });
    expect([copy, replaced]).toEqual([await bucket.head("copy"), await bucket.head("replaced")]);
    expect({
        etags: [copy.etag, replaced.etag],
        isVersionNew: copy.version !== source.version,
        httpMetadata: [copy.httpMetadata, replaced.httpMetadata],
        customMetadata: [copy.customMetadata, replaced.customMetadata],
        storageClass: [copy.storageClass, replaced.storageClass],
    }).toEqual({
        etags: [source.etag, source.etag],
        isVersionNew: true,
        httpMetadata: [{ contentType: "text/plain" }, { contentType: "text/markdown" }],
        customMetadata: [{ author: "alice" }, {}],
        storageClass: ["Standard", "InfrequentAccess"],
    });

    // refuse a missing source, and return null when a source precondition fails
    expect(await refusal(bucket.copy("missing", "copy"))).toEqual([
        "NOT_FOUND",
        "KEY_NOT_FOUND",
        "source file 'missing' not found",
    ]);
    expect(
        await refusal(bucket.copy("source", "copy", { onlyIf: { etagMatches: "other" } })),
    ).toEqual([
        "PRECONDITION_FAILED",
        "PRECONDITION_BLOCKED",
        "cannot write the file: at least one of the preconditions did not hold",
    ]);

    // keep the one blob, named by its digest, while any copy references it
    await bucket.delete(["source", "copy"]);
    await collectLater(simulation, bucket);
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("shared")]);
    expect(await present(await bucket.get("replaced"), "replaced").text()).toBe("shared");
    await bucket.delete("replaced");
    await collectLater(simulation, bucket);
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([]);
});

test("record storage classes", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-class-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const cold = await bucket.put("cold", "rarely read", { storageClass: "InfrequentAccess" });
    expect({
        put: cold.storageClass,
        head: present(await bucket.head("cold"), "cold").storageClass,
    }).toEqual({
        put: "InfrequentAccess",
        head: "InfrequentAccess",
    });
    const listed = await bucket.list();
    expect(listed.files.map((file) => file.storageClass)).toEqual(["InfrequentAccess"]);

    // refuse storage classes R2 does not offer when reading them from a caller
    expect(await refusal(Promise.try(() => StorageClass.read("Glacier")))).toEqual([
        "BAD_REQUEST",
        "STORAGE_CLASS_INVALID",
        "storage class 'Glacier' is invalid: it is unknown",
    ]);
});

test("encrypt under customer keys", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-customer-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const ssecKey = "a1".repeat(32);
    const md5 = createHash("md5").update(Uint8Array.fromHex(ssecKey)).digest("base64");
    const text = "customer encrypted contents, longer than one AES block";

    // store the file encrypted, and keep no plaintext on disk
    const stored = await bucket.put("sealed", text, { ssecKey });
    const onDisk = await Promise.all(
        (await world.files.readDirectory(join(directory, "files")))
            .map((entry) => entry.name)
            .map((name) => world.files.readTextFile(join(directory, "files", name))),
    );
    expect([
        stored.ssecKeyMd5,
        present(await bucket.head("sealed"), "sealed").ssecKeyMd5,
        onDisk.includes(text),
    ]).toEqual([md5, md5, false]);

    // read the whole file and an unaligned range with the key
    const whole = present(await bucket.get("sealed", { ssecKey }), "whole");
    const range = present(
        await bucket.get("sealed", { ssecKey, range: { offset: 21, length: 13 } }),
        "range",
    );
    expect([await whole.text(), await range.text()]).toEqual([text, text.slice(21, 34)]);

    // refuse reading without the key, with another key, and a plain file with a key
    await bucket.put("plain", "open");
    const refusals = await Promise.all(
        [
            bucket.get("sealed"),
            bucket.get("sealed", { ssecKey: "b2".repeat(32) }),
            bucket.get("plain", { ssecKey }),
            bucket.put("short", "x", { ssecKey: "00" }),
        ].map((pending) => refusal(pending)),
    );
    expect(refusals).toEqual([
        [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "customer key is invalid: the file is encrypted with another customer key",
        ],
        [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "customer key is invalid: the file is encrypted with another customer key",
        ],
        [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "customer key is invalid: the file is not encrypted with a customer key",
        ],
        [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "customer key is invalid: it must be 32 bytes or 64 hexadecimal digits",
        ],
    ]);

    // upload parts under the upload's key, refusing a part without it
    const multipart = await bucket.createMultipartUpload("parts", { ssecKey });
    expect(await refusal(multipart.uploadPart(1, "first"))).toEqual([
        "BAD_REQUEST",
        "REQUEST_INVALID",
        "customer key is invalid: the file is encrypted with another customer key",
    ]);
    const firstPart = await multipart.uploadPart(1, "parted contents", { ssecKey });
    const completed = await multipart.complete([firstPart]);
    expect([
        completed.ssecKeyMd5,
        await present(await bucket.get("parts", { ssecKey }), "parts").text(),
    ]).toEqual([md5, "parted contents"]);
});

/** Name a blob by the SHA-256 digest of its text. */
function digestOf(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

test("count published bytes", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-bytes-");
    // publish two files, replace one and delete the other
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const empty = await bucket.bytes();
    await bucket.put("plans", "twelve bytes");
    await bucket.put("notes", "five!");
    const both = await bucket.bytes();
    await bucket.put("plans", "four");
    await bucket.delete("notes");

    // count each published file's current size
    expect({ empty, both, left: await bucket.bytes() }).toEqual({
        empty: 0,
        both: 17,
        left: 4,
    });
});

test("enforce object locks", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-lock-");
    // lock a file for a moment beside an unlocked one
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const retainUntil = new Date(world.clock.now() + 200);
    await bucket.put("audit/segment", "sealed", { retainUntil });
    await bucket.put("notes", "free");

    // refuse replacing it, refuse a batch deleting it, keeping the batch's other file, and refuse a lock lapsing now
    const replaced = await refusal(bucket.put("audit/segment", "changed"));
    const lapsing = new Date(world.clock.now());
    const lapsed = await refusal(bucket.put("audit/late", "sealed", { retainUntil: lapsing }));
    const deleted = await refusal(bucket.delete(["notes", "audit/segment"]));
    const held = [
        (await bucket.head("audit/segment"))?.retainUntil?.getTime(),
        (await bucket.head("notes")) === null,
    ];

    // once the date passes, delete it
    await simulation.jump(simulation.clock.now() + 250);
    await bucket.delete("audit/segment");
    expect([replaced, deleted, held, await bucket.head("audit/segment"), lapsed]).toEqual([
        [
            "FORBIDDEN",
            "ACCESS_DENIED",
            "file 'audit/segment' is forbidden: it is retained until its lock expires",
        ],
        [
            "FORBIDDEN",
            "ACCESS_DENIED",
            "file 'audit/segment' is forbidden: it is retained until its lock expires",
        ],
        [retainUntil.getTime(), false],
        null,
        [
            "BAD_REQUEST",
            "ARGUMENT_INVALID",
            `retain-until date '${lapsing.toISOString()}' is invalid: it is not in the future`,
        ],
    ]);
});

test("share between processes", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-shared-");
    // write a file, then open the bucket in a second process writing its own and reading this one
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    await bucket.put("parent", "from parent");
    const opener = fileURLToPath(new URL("./test/open.ts", import.meta.url));
    const child = world.process.spawn([world.process.executable, "run", opener, directory], {
        workingDirectory: fileURLToPath(new URL("../..", import.meta.url)),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
    });
    onTestFinished(async () => {
        child.kill("SIGKILL");
        await child.exited;
    });
    const reader = child.stdout.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    const reported = new TextDecoder().decode(value);

    // read the child's file, and keep its deleted blob while the child has the bucket open
    const read = await present(await bucket.get("child"), "the child's file").text();
    await bucket.delete(["child"]);
    const whileShared = {
        isSwept: await bucket.sweep(),
        blobs: (await world.files.readDirectory(join(directory, "files")))
            .map((entry) => entry.name)
            .toSorted(),
    };

    // sweep once the child closes the bucket, and collect the deleted blob once the latest lease ends, the child's on its own clock
    await child.stdin.close();
    const code = await child.exited;
    const isSwept = await bucket.sweep();
    const leases = await bucket
        .database()
        .database.select({ until: blobTable.leasedUntil })
        .from(blobTable);
    await collectLater(simulation, bucket, Math.max(...leases.map(({ until }) => until)));
    const blobs = (await world.files.readDirectory(join(directory, "files")))
        .map((entry) => entry.name)
        .toSorted();
    expect({ reported, read, whileShared, code, isSwept, blobs }).toEqual({
        reported: `${JSON.stringify({ parent: "from parent" })}\n`,
        read: "from child",
        whileShared: {
            isSwept: false,
            blobs: [digestOf("from child"), digestOf("from parent")].toSorted(),
        },
        code: 0,
        isSwept: true,
        blobs: [digestOf("from parent")],
    });
});

test("clone plain files", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-clone-");
    await using bucket = await LocalBucket.open(join(directory, "bucket"), "space-test", world);

    // clone a plain file
    await bucket.put("plain", "plain contents");
    await bucket.clone("plain", join(directory, "cloned"));

    // refuse a missing key, an encrypted file and a multipart file
    await bucket.put("sealed", "sealed contents", { ssecKey: "a1".repeat(32) });
    const multipart = await bucket.createMultipartUpload("parts");
    const first = await multipart.uploadPart(1, "x".repeat(5 * 1024 * 1024));
    const second = await multipart.uploadPart(2, "tail");
    await multipart.complete([first, second]);
    const refusals = await Promise.all(
        [
            bucket.clone("missing", join(directory, "missing")),
            bucket.clone("sealed", join(directory, "sealed")),
            bucket.clone("parts", join(directory, "parts")),
        ].map((pending) => refusal(pending)),
    );

    expect({
        cloned: await world.files.readTextFile(join(directory, "cloned")),
        refusals,
    }).toEqual({
        cloned: "plain contents",
        refusals: [
            ["NOT_FOUND", "KEY_NOT_FOUND", "file 'missing' not found"],
            [
                "NOT_IMPLEMENTED",
                "CLONE_UNSUPPORTED",
                "cloning file 'sealed' is not supported: it is not a plain single-part file",
            ],
            [
                "NOT_IMPLEMENTED",
                "CLONE_UNSUPPORTED",
                "cloning file 'parts' is not supported: it is not a plain single-part file",
            ],
        ],
    });
});

/** Independent bucket behaviors exercised against both implementations. */
const cases = [
    { name: "preserve bodies, metadata, and content digests", run: exerciseContents },
    {
        name: "apply conditions and ranges without losing retained readers",
        run: exerciseConditions,
    },
    { name: "paginate literal keys and delete selected files", run: exerciseListing },
    { name: "paginate grouped prefixes while keys change", run: exerciseGroups },
    { name: "paginate past a folder marker key equal to the prefix", run: exerciseMarkers },
];

test.each(cases)("$name through local and R2 buckets", async ({ run }) => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("bucket-");
    await using local = await LocalBucket.open(join(directory, "local"), "space-test", world);
    await run(local);
    await runR2(run.name);
});

test("count R2 operations", async () => {
    await runR2("exerciseOperations");
});

test("resume multipart uploads", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-restart-");
    let uploadId: string;
    let selected: UploadedPart;
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        await bucket.put("document", "original");
        const multipart = await bucket.createMultipartUpload("document", {
            httpMetadata: {
                contentType: "text/plain",
                cacheExpiry: new Date("2030-01-01T00:00:00Z"),
            },
            customMetadata: { author: "alice" },
        });
        uploadId = multipart.uploadId;
        selected = await multipart.uploadPart(1, "replacement");
    }
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        const multipart = bucket.resumeMultipartUpload("document", uploadId);
        expect(await refusal(multipart.complete([{ ...selected, etag: "changed" }]))).toEqual([
            "BAD_REQUEST",
            "PART_INVALID",
            "selected part is invalid: it is missing or has changed",
        ]);
        expect(await present(await bucket.get("document"), "document").text()).toBe("original");
        const file = present(await multipart.complete([selected]), "file");
        expect(await present(await bucket.get("document"), "document").text()).toBe("replacement");
        expect(file.customMetadata).toEqual({ author: "alice" });
        expect(file.httpMetadata).toEqual({
            contentType: "text/plain",
            cacheExpiry: new Date("2030-01-01T00:00:00Z"),
        });
        expect(await refusal(multipart.complete([selected]))).toEqual([
            "NOT_FOUND",
            "UPLOAD_NOT_FOUND",
            "multipart upload not found",
        ]);
    }
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        const file = await bucket.head("document");
        await collectLater(simulation, bucket);
        expect(
            (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
        ).toEqual([digestOf("replacement")]);
        const aborted = await bucket.createMultipartUpload("document");
        await aborted.uploadPart(1, "discard");
        await aborted.abort();
        expect(await bucket.head("document")).toEqual(file);
        await collectLater(simulation, bucket);
        expect(
            (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
        ).toEqual([digestOf("replacement")]);
    }
});

test("reject undersized completions", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-abort-");
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        const original = await bucket.put("document", "original");
        const multipart = await bucket.createMultipartUpload("document");
        const uploaded = [
            await multipart.uploadPart(1, "small"),
            await multipart.uploadPart(2, "tail"),
        ];
        expect(await refusal(multipart.complete(uploaded))).toEqual([
            "BAD_REQUEST",
            "PART_INVALID",
            "multipart part size is invalid: parts need equal sizes of at least five MiB, except the final part",
        ]);
        expect(await bucket.head("document")).toEqual(original);

        // finish writing bytes only after another caller has discarded the upload
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        const writing = multipart.uploadPart(
            3,
            new ReadableStream<Uint8Array>({
                async start(controller) {
                    controller.enqueue(new TextEncoder().encode("partial"));
                    started.resolve();
                    await finish.promise;
                    controller.close();
                },
            }),
        );
        await started.promise;
        await multipart.abort();
        finish.resolve();
        expect(await refusal(writing)).toEqual([
            "NOT_FOUND",
            "UPLOAD_NOT_FOUND",
            "multipart upload not found",
        ]);
        expect(await bucket.head("document")).toEqual(original);
    }

    // reopen the bucket, and collect the aborted upload's blobs once their leases end
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    await collectLater(simulation, bucket);
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("original")]);
});

test("reclaim expired uploads", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-expire-");
    {
        await using bucket = await LocalBucket.open(directory, "space-test", world);
        await bucket.put("document", "retained");
        const multipart = await bucket.createMultipartUpload("document");
        await multipart.uploadPart(1, "expired");
    }

    // advance the stored expiration while the bucket is closed
    const database = await connectBunSqlite(
        join(directory, "bucket.db"),
        CatalogueStorage.database,
        {
            environment: world,
        },
    );
    try {
        await database.transaction(
            async (transaction) => await transaction.run(sql`UPDATE ${upload} SET expires = 0`),
        );
    } finally {
        await database.close();
    }

    await using bucket = await LocalBucket.open(directory, "space-test", world);
    const file = present(await bucket.get("document"), "document");
    expect([await file.text(), await bucket.sweep()]).toEqual(["retained", true]);
    await collectLater(simulation, bucket);
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("retained")]);
});

test("read across parts", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-segments-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    await bucket.put("retained", "kept");
    const multipart = await bucket.createMultipartUpload("document");

    // publish a full-size first part and a short final part without copying their bytes
    const first = new Uint8Array(5 * 1024 * 1024).map((_, index) => index % 251);
    const last = new TextEncoder().encode("final bytes");
    const file = await multipart.complete([
        await multipart.uploadPart(1, first),
        await multipart.uploadPart(2, last),
    ]);
    const contents = new Uint8Array(first.length + last.length);
    contents.set(first);
    contents.set(last, first.length);
    // compare the five MiB directly, since a structural comparison walks every byte slowly
    const restored = await present(await bucket.get("document"), "document").bytes();
    expect(Buffer.compare(restored, contents)).toBe(0);

    // read a range that ends three bytes into the final part
    const offset = first.length - 3;
    const ranged = present(
        await bucket.get("document", { range: { offset, length: 6 } }),
        "ranged",
    );
    expect(await ranged.bytes()).toEqual(contents.subarray(offset, offset + 6));

    // keep both part contents until the file is deleted, then collect them
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name)
            .length,
    ).toBe(3);
    expect(file.size).toBe(contents.length);
    await bucket.delete("document");
    await collectLater(simulation, bucket);
    expect(
        (await world.files.readDirectory(join(directory, "files"))).map((entry) => entry.name),
    ).toEqual([digestOf("kept")]);
});

test("list and copy parts", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-list-");
    await using bucket = await LocalBucket.open(directory, "space-test", world);
    await bucket.put("source", "0123456789");
    const first = await bucket.createMultipartUpload("media/a", {
        storageClass: "InfrequentAccess",
    });
    const second = await bucket.createMultipartUpload("media/b");
    const other = await bucket.createMultipartUpload("other");

    // list uploads by prefix and continue after a key marker
    const uploads = await bucket.listUploads({ prefix: "media/", limit: 1 });
    expect(uploads).toEqual({
        uploads: [
            {
                key: "media/a",
                uploadId: first.uploadId,
                initiated: nth(uploads.uploads, 0).initiated,
                storageClass: "InfrequentAccess",
            },
        ],
        truncated: true,
    });
    const next = await bucket.listUploads({ prefix: "media/", keyMarker: "media/a" });
    expect(next.uploads.map((entry) => entry.uploadId)).toEqual([second.uploadId]);
    expect(next.truncated).toBe(false);

    // copy a whole file and a range of it into parts, and list them in order
    const whole = await first.uploadPartCopy(2, "source");
    const range = await first.uploadPartCopy(1, "source", { range: { offset: 2, length: 3 } });
    expect(
        await refusal(first.uploadPartCopy(3, "source", { onlyIf: { etagMatches: "other" } })),
    ).toEqual([
        "PRECONDITION_FAILED",
        "PRECONDITION_BLOCKED",
        "cannot write the file: at least one of the preconditions did not hold",
    ]);
    expect(await refusal(first.uploadPartCopy(3, "missing"))).toEqual([
        "NOT_FOUND",
        "KEY_NOT_FOUND",
        "source file 'missing' not found",
    ]);
    const parts = await first.listParts();
    expect(parts).toEqual({
        parts: [
            { ...range, size: 3, uploaded: nth(parts.parts, 0).uploaded },
            { ...whole, size: 10, uploaded: nth(parts.parts, 1).uploaded },
        ],
        truncated: false,
    });
    const page = await first.listParts({ partNumberMarker: 1, limit: 1 });
    expect(page.parts.map((entry) => entry.partNumber)).toEqual([2]);

    // refuse listing the parts of an aborted upload
    await other.abort();
    expect(await refusal(other.listParts())).toEqual([
        "NOT_FOUND",
        "UPLOAD_NOT_FOUND",
        "multipart upload not found",
    ]);
    await first.abort();
    await second.abort();
    expect(await bucket.listUploads()).toEqual({ uploads: [], truncated: false });
});

test("expire uploads after a week", async () => {
    // start an upload with a part
    await using simulation = new Simulation({
        world: testWorldOptions(),
        seed: 1,
        start: Date.parse("2026-10-01T00:00:00Z"),
    });
    const { clock } = simulation;
    const world = simulation.environment("bucket");
    const directory = await world.files.makeTemporaryDirectory("multipart-expiry-");
    const bucket = await LocalBucket.open(directory, "space-test", world);
    const multipart = await bucket.createMultipartUpload("document");
    await multipart.uploadPart(1, "part");

    // keep it through a sweep before its seven days, and through a write once they pass
    await simulation.jump(clock.now() + UPLOAD_RETENTION - 1);
    await bucket.sweep();
    const before = await uploadsOf(bucket);
    await simulation.jump(clock.now() + 1);
    await bucket.put("other", "kept");
    const written = await uploadsOf(bucket);

    // expire it and its part as the next upload starts, and that one with its part on the close
    const draft = await bucket.createMultipartUpload("draft");
    const started = await uploadsOf(bucket);
    await draft.uploadPart(1, "draft part");
    await simulation.jump(clock.now() + UPLOAD_RETENTION);
    await bucket[Symbol.asyncDispose]();
    await using reopened = await LocalBucket.open(directory, "space-test", world);
    expect({ before, written, started, closed: await uploadsOf(reopened) }).toEqual({
        before: [1, 1],
        written: [1, 1],
        started: [1, 0],
        closed: [0, 0],
    });
});

/** Count a bucket's uploads and their parts. */
async function uploadsOf(bucket: LocalBucket): Promise<[number, number]> {
    const { database } = bucket.database();

    return [
        (await database.select({ id: upload.id }).from(upload)).length,
        (await database.select({ blob: part.blob }).from(part)).length,
    ];
}

test("publish identical files", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("host");
    const directory = await world.files.makeTemporaryDirectory("multipart-");
    await using local = await LocalBucket.open(join(directory, "local"), "space-test", world);
    await exerciseMultipart(local);
    await runR2("exerciseMultipart");
});
