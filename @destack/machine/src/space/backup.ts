import { AccessContext, Caller } from "@destack/access";
import { type Backup, backup } from "@destack/installation/object";
import { InstallationError } from "@destack/installation/error";
import { Failure } from "@destack/error";
import { ObjectFile, type ObjectServer, PART_BYTES } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { Digest } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";
import type { Space } from "./space.ts";

/** The media type of a space's file, a gzip stream (RFC 6713). */
const FILE_TYPE = "application/gzip";

/** What a controller writes into a backup's row. */
type BackupChange = Partial<Pick<Backup, "file" | "snapshot" | "blobs" | "status" | "failure">>;

/** Serve a space's backups: take or read each, write its file, and restore it. */
export function backupServer(space: Space): ObjectServer<typeof backup> {
    // run a step of some backups, recording what it changes or why it fails
    const step =
        (run: (row: Backup, store: ObjectStore) => Promise<BackupChange>) =>
        async ({ rows, store }: { rows: readonly Backup[]; store: ObjectStore }) => {
            for (const row of rows) {
                const change = await run(row, store).catch((error: unknown) => ({
                    status: "failed" as const,
                    failure: Failure.of(error),
                }));
                await store.mutate(
                    AccessContext.of(Caller.of(space.principal), store.environment.clock.now()),
                    {
                        id: RequestId.create(store.environment),
                        calls: [backup.call("update", { ...backup.target(row), ...change })],
                    },
                    { component: backup.name },
                );
            }

            return undefined;
        };

    return {
        methods: {
            export: async (call) => {
                requireSnapshot(call.target);

                return await call.update({ status: "exporting", failure: null });
            },
            restore: async (call) => {
                requireSnapshot(call.target);

                return await call.update({ status: "checking", failure: null });
            },
        },
        controllers: [
            {
                name: "take",
                when: { status: "pending" },
                reconcile: step(async ({ file }, store) => {
                    // read the backup's file, or copy the space
                    const { blobs, environment } = store;
                    const snapshot =
                        file === null
                            ? await space.snapshot()
                            : await new Archive(blobs, environment).read(bytesOf(file, store));
                    const listed = SpaceManifest.blobs(blobs, snapshot, environment);

                    return { status: "ready", snapshot, blobs: await Array.fromAsync(listed) };
                }),
            },
            {
                name: "export",
                when: { status: "exporting" },
                reconcile: step(async (row, store) => ({
                    status: "ready",
                    file: await writeFile(row, store),
                })),
            },
            {
                name: "check",
                when: { status: "checking" },
                reconcile: step(async () => {
                    // refuse a space with something in it before the first write
                    await space.requireEmpty();

                    return { status: "restoring" };
                }),
            },
            {
                name: "restore",
                when: { status: "restoring" },
                reconcile: step(async (row) => {
                    // write the snapshot, which a second try repeats
                    await space.restore(requireSnapshot(row));

                    return { status: "restored" };
                }),
            },
        ],
    };
}

/** Read a backup's snapshot, refusing a backup without one. */
function requireSnapshot({ id, snapshot }: Pick<Backup, "id" | "snapshot">): Digest {
    if (snapshot === null) {
        throw InstallationError.of("SNAPSHOT_NOT_FOUND", `snapshot of backup '${id}' not found`);
    }

    return snapshot;
}

/** Read a file's bytes, its parts in order. */
function bytesOf({ parts }: ObjectFile, { blobs }: ObjectStore): ReadableStream<Uint8Array> {
    const entries = blobs.batch(parts)[Symbol.asyncIterator]();
    let body: AsyncIterator<Uint8Array> | undefined;

    return new ReadableStream({
        async pull(controller) {
            // pass on the next chunk of a part, then open the next part
            for (;;) {
                const chunk = await body?.next();
                if (chunk?.done === false) {
                    controller.enqueue(chunk.value);

                    return;
                }
                const entry = await entries.next();
                if (entry.done === true) {
                    controller.close();

                    return;
                }
                body = entry.value.body[Symbol.asyncIterator]();
            }
        },
        async cancel() {
            await entries.return?.();
        },
    });
}

/** Write a backup's snapshot into a signed file of the store. */
async function writeFile(row: Backup, store: ObjectStore): Promise<ObjectFile> {
    // store the stream in parts, with one in memory
    const { blobs, environment } = store;
    const archive = new Archive(blobs, environment);
    const parts: Digest[] = [];
    const part = new Uint8Array(PART_BYTES);
    let filled = 0;
    let size = 0;
    const flush = async () => {
        parts.push(await blobs.write(new Blob([part.subarray(0, filled)]).stream()));
        size += filled;
        filled = 0;
    };
    for await (const chunk of await archive.write(requireSnapshot(row), row.createdAt)) {
        for (let start = 0; start < chunk.length;) {
            const taken = chunk.subarray(start, start + PART_BYTES - filled);
            part.set(taken, filled);
            filled += taken.length;
            start += taken.length;
            if (filled === PART_BYTES) {
                await flush();
            }
        }
    }
    if (filled > 0) {
        await flush();
    }

    // sign it as the store signs the files it takes
    const name = `${row.id}.destack`;

    return ObjectFile.sign(
        { parts, size, name, type: FILE_TYPE, image: null },
        await store.fileKey(),
    );
}
