import { type AccessContext, principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { now } from "@destack/db";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";
import { type Backup, backup, Installation, installation } from "@destack/installation/object";
import {
    ObjectFile,
    type ObjectReconciliation,
    type ObjectServer,
    ReleaseSource,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { Digest } from "@destack/schema";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";
import type { Space } from "./space.ts";

/** The media type of a space's file, a gzip stream (RFC 6713). */
const FILE_TYPE = "application/gzip";

/** How long the file of an export stays: a day, as an upload's parts do. */
const FILE_MILLISECONDS = 24 * 60 * 60_000;

/** What a controller writes into a backup's row. */
type BackupChange = Partial<
    Pick<
        Backup,
        "file" | "fileExpiresAt" | "snapshot" | "blobs" | "installations" | "status" | "failure"
    >
>;

/** Serve a space's backups: take or read each, write its file, and restore it. */
export function backupServer(space: Space): ObjectServer<typeof backup> {
    return {
        methods: {
            create: async (call, next) => {
                // require a person, and take one backup at a time, as each copies the whole space
                requirePerson(call.caller, call.id);
                const pending = await call
                    .read(backup.table)
                    .findFirst({ where: { scope: space.id, status: "pending" } });
                if (pending !== undefined) {
                    throw InstallationError.of(
                        "RESTORE_BLOCKED",
                        `cannot take backup '${call.id}': backup '${pending.id}' is 'pending'`,
                    );
                }

                return await next(call);
            },
            export: async (call) => {
                requirePerson(call.caller, call.target.id);
                requireIdle(call.target);

                return await call.update({ status: "exporting", failure: null });
            },
            restore: async (call) => {
                // require a person, and a backup that no step works on
                requirePerson(call.caller, call.target.id);
                requireIdle(call.target);

                // add the apps that the space lacks as the person
                const rows = await call
                    .read(installation.table)
                    .findMany({ where: { scope: space.id, deletedAt: { isNull: true } } });
                const known = new Set(rows.map((row) => row.packageId));
                const lacking = call.target.installations.filter(
                    (each) => each.kind === "manual" && !known.has(each.packageId),
                );
                await call.mutate(
                    call.caller,
                    lacking.map(({ name, packageId, source }) => {
                        // refuse code that only the other space has
                        const release = ReleaseSource.safeParse(source);
                        if (!release.success) {
                            throw InstallationError.of(
                                "RELEASE_UNAVAILABLE",
                                `app '${name}' is unavailable: it has no release`,
                            );
                        }

                        return installation.call("create", {
                            ...installation.in(space.id),
                            name,
                            packageId,
                            source: release.data,
                        });
                    }),
                );

                return await call.update({ status: "installing", failure: null });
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
                            : await new Archive(blobs, environment).read(
                                  ObjectFile.read(file, blobs),
                              );
                    const { installations } = await SpaceManifest.read(blobs, snapshot);
                    const listed = SpaceManifest.blobs(blobs, snapshot, environment);

                    return {
                        status: "ready",
                        snapshot,
                        installations,
                        blobs: await Array.fromAsync(listed),
                        file: null,
                    };
                }),
            },
            {
                name: "export",
                when: { status: "exporting" },
                reconcile: step(async (row, store) => {
                    // write the file for a day
                    const { blobs, environment } = store;
                    const archive = new Archive(blobs, environment);
                    const body = await archive.write(requireSnapshot(row), row.createdAt);
                    const name = `${await nameOf(space, store)}-${dayOf(row.createdAt)}.destack`;
                    const file = await ObjectFile.write(body, { name, type: FILE_TYPE }, store);

                    return {
                        status: "ready",
                        file,
                        fileExpiresAt: environment.clock.now() + FILE_MILLISECONDS,
                    };
                }),
            },
            {
                name: "clear",
                when: { fileExpiresAt: { lte: now } },
                reconcile: step(async () => ({ file: null, fileExpiresAt: null })),
            },
            {
                name: "install",
                when: { status: "installing" },
                by: ["scope"],
                reads: [
                    {
                        table: installation.table,
                        fields: ["currentId", "conditions"],
                        on: { scope: "scope" },
                        isObserving: true,
                    },
                ],
                reconcile: step(async ({ installations }, store) => {
                    // wait until each app serves, refusing one that failed for good
                    const rows = await store.database
                        .snapshot()
                        .read(installation.table)
                        .findMany({ where: { scope: space.id, deletedAt: { isNull: true } } });
                    const wanted = new Set(installations.map((each) => each.packageId));
                    const waiting = rows.filter(
                        (row) => wanted.has(row.packageId) && !Installation.isServed(row),
                    );
                    const failed = waiting.find(
                        (row) => installation.cause(row)?.progress === "failed",
                    );
                    if (failed !== undefined) {
                        throw InstallationError.of(
                            "INSTALLATION_BLOCKED",
                            `cannot restore app '${failed.name}': ${installation.cause(failed)?.condition?.message ?? ""}`,
                        );
                    }

                    return waiting.length > 0 ? "waiting" : { status: "checking" };
                }),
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

/** Run a step of each backup, recording what it changes or why it refuses for good. */
function step(run: (row: Backup, store: ObjectStore) => Promise<BackupChange | "waiting">) {
    return async ({ rows, store, mutate }: ObjectReconciliation<typeof backup>) => {
        for (const row of rows) {
            // leave any other failure to the controller, which runs the step again
            const change = await run(row, store).catch((error: unknown) => {
                if (!Failure.isRefusal(error)) {
                    throw error;
                }

                return { status: "failed" as const, failure: Failure.of(error) };
            });
            if (change !== "waiting") {
                await mutate([backup.call("update", { ...backup.target(row), ...change })]);
            }
        }
    };
}

/** Refuse a program acting for itself, whose key passes as a fresh sign-in, but the space. */
function requirePerson({ subject }: AccessContext, id: string): void {
    if (subject?.type !== principal.user.name && subject?.type !== principal.space.name) {
        throw InstallationError.of(
            "PERMISSION_DENIED",
            `backup '${id}' is forbidden: programs cannot take, export or restore one`,
        );
    }
}

/** Refuse a backup without a snapshot, or in the middle of a step. */
function requireIdle(row: Pick<Backup, "id" | "snapshot" | "status">): void {
    requireSnapshot(row);
    if (!["ready", "restored", "failed"].includes(row.status)) {
        throw InstallationError.of(
            "RESTORE_BLOCKED",
            `cannot change backup '${row.id}': it is '${row.status}'`,
        );
    }
}

/** Read a backup's snapshot, refusing a backup without one. */
function requireSnapshot({ id, snapshot }: Pick<Backup, "id" | "snapshot">): Digest {
    if (snapshot === null) {
        throw InstallationError.of("SNAPSHOT_NOT_FOUND", `snapshot of backup '${id}' not found`);
    }

    return snapshot;
}

/** Read the space's name, its identifier before the universe sent its row. */
async function nameOf(space: Space, store: ObjectStore): Promise<string> {
    const row = await store.database
        .snapshot()
        .read(accountObject.space.table)
        .findFirst({ where: { id: space.id } });

    return row?.name ?? space.id;
}

/** Write a moment's day in UTC, such as 2026-12-29. */
function dayOf(time: number): string {
    return new Date(time).toISOString().slice(0, "2026-12-29".length);
}
