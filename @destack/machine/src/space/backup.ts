import { type AccessContext, principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { eq, now } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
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
import { canonicalize, type Digest, present, schema } from "@destack/schema";
import { Archive } from "./archive.ts";
import { SpaceManifest } from "./manifest.ts";
import type { Space } from "./space.ts";

/** The media type of a space's file, a gzip stream (RFC 6713). */
const FILE_TYPE = "application/gzip";

/** How long the file of an export stays: a day, as an upload's parts do. */
const FILE_MILLISECONDS = 24 * 60 * 60_000;

/** What a controller writes into a backup's row. */
type BackupChange = Partial<
    Pick<Backup, "file" | "fileExpiresAt" | "snapshot" | "blobs" | "status" | "failure">
>;

/** Serve a space's backups: take or read each, write its file, and restore it. */
export function backupServer(space: Space): ObjectServer<typeof backup> {
    return {
        methods: {
            create: async (call, next) => {
                // require a person, and take one backup at a time, as each copies the whole space
                requirePerson(call.caller, call.id);
                const unfinished = await call
                    .read(backup.table)
                    .findMany({ where: { scope: space.id, status: "pending" } });
                const pending = unfinished.find((row) => row.file === null);
                if ((call.input.file ?? null) === null && pending !== undefined) {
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

                // find the apps that the space lacks, refusing code that only another space has
                const snapshot = requireSnapshot(call.target);
                const { installations } = await SpaceManifest.read(space.blobs, snapshot);
                const rows = await call
                    .read(installation.table)
                    .findMany({ where: { scope: space.id, deletedAt: { isNull: true } } });
                const known = new Set(rows.map((row) => row.packageId));
                const lacking = installations.filter(
                    (each) => each.kind === "manual" && !known.has(each.packageId),
                );
                const releases = lacking.flatMap(({ name, packageId, source }) => {
                    const { data } = ReleaseSource.safeParse(source);

                    return data === undefined ? [] : [{ name, packageId, source: data }];
                });
                if (releases.length < lacking.length) {
                    const names = new Set(releases.map((each) => each.name));
                    throw unpublished(lacking.filter((each) => !names.has(each.name)));
                }

                // add them as the person, with the entry that the restore completes
                await call.mutate(call.caller, [
                    ...releases.map((each) =>
                        installation.call("create", { ...installation.in(space.id), ...each }),
                    ),
                    backup.call("record", {
                        ...backup.in(space.id),
                        status: "waiting",
                        before: { method: "restore", target: call.target.id },
                    }),
                ]);

                return await call.update({ status: "installing", failure: null });
            },
            delete: async (call, next) => {
                // refuse a restore that writes, and the entry of one, to anybody but the space
                const { id, status, before } = call.target;
                const isOwn = call.caller.subject.type === principal.space.name;
                if (!isOwn && (status === "checking" || status === "restoring")) {
                    throw InstallationError.of(
                        "RESTORE_BLOCKED",
                        `cannot delete backup '${id}': it is '${status}'`,
                    );
                } else if (!isOwn && status === "waiting") {
                    throw InstallationError.of(
                        "RESTORE_BLOCKED",
                        `cannot delete backup '${id}': delete backup '${present(before, `the restore of ${id}`).target}' to stop its restore`,
                    );
                }

                // delete the entry of a restore that did not end, which stops it
                await call.mutate(call.self, await deletions(call, call.target));

                return await next(call);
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
                    if (file !== null) {
                        await requireReleases(space, await SpaceManifest.read(blobs, snapshot));
                    }
                    const listed = SpaceManifest.blobs(blobs, snapshot, environment);

                    return {
                        status: "ready",
                        snapshot,
                        blobs: await Array.fromAsync(listed),
                        file: null,
                    };
                }, "fail"),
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
                }, "fail"),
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
                reconcile: step(async (row, store) => {
                    // find the apps whose tables are not there yet
                    const { installations } = await SpaceManifest.read(
                        store.blobs,
                        requireSnapshot(row),
                    );
                    const wanted = new Set(installations.map((each) => each.packageId));
                    const installed = await store.database
                        .snapshot()
                        .read(installation.table)
                        .findMany({ where: { scope: space.id, deletedAt: { isNull: true } } });
                    const waiting = installed.filter(
                        (each) =>
                            wanted.has(each.packageId) &&
                            !(each.status === "suspended"
                                ? each.deployed !== null
                                : Installation.isServed(each)),
                    );

                    // refuse one that failed, and say which one waits for a person
                    const failed = waiting.find(
                        (each) => installation.cause(each)?.progress === "failed",
                    );
                    const stalled = waiting.find(
                        (each) =>
                            each.status === "suspended" ||
                            installation.cause(each)?.progress === "stalled",
                    );
                    if (failed !== undefined) {
                        throw Installation.unavailable(failed);
                    } else if (waiting.length === 0) {
                        return { status: "checking", failure: null };
                    }

                    return {
                        failure:
                            stalled === undefined
                                ? null
                                : Failure.of(Installation.unavailable(stalled)),
                    };
                }),
            },
            {
                name: "check",
                when: { status: "checking" },
                reconcile: step(async (row, { blobs, environment, database }, mutate) => {
                    // refuse a space with something in it before the first write
                    await space.requireEmpty();

                    // copy the space as it is for the entry of the restore
                    const snapshot = await space.snapshot();
                    const listed = SpaceManifest.blobs(blobs, snapshot, environment);
                    const entry = await entryOf(database.snapshot(), row);
                    await mutate([
                        backup.call("update", {
                            ...backup.target(entry),
                            snapshot,
                            blobs: await Array.fromAsync(listed),
                        }),
                    ]);

                    return { status: "restoring" };
                }),
            },
            {
                name: "restore",
                when: { status: "restoring" },
                reconcile: step(async (row, store) => {
                    // write the snapshot, and its entry together with the rows
                    const entry = await entryOf(store.database.snapshot(), row);
                    await space.restore(requireSnapshot(row), async (transaction) => {
                        // end the restore and its entry
                        const { table } = backup;
                        await transaction
                            .update(table)
                            .set({ status: "ready" })
                            .where(eq(table.id, entry.id));
                        await transaction
                            .update(table)
                            .set({ status: "restored", failure: null })
                            .where(eq(table.id, row.id));

                        // skip the jobs of changes, as a restored revision notifies nobody
                        await store.skip(transaction);
                    });

                    return {};
                }),
            },
        ],
    };
}

/** Writes calls as the space. */
type Mutate = ObjectReconciliation<typeof backup>["mutate"];

/**
 * Run a step of each backup, recording what it changes or why it refuses for good.
 *
 * A step that starts over at a person's next call fails at any error, and others run again.
 */
function step(
    run: (row: Backup, store: ObjectStore, mutate: Mutate) => Promise<BackupChange>,
    otherwise: "repeat" | "fail" = "repeat",
) {
    return async ({ rows, store, mutate, signal }: ObjectReconciliation<typeof backup>) => {
        const errors: unknown[] = [];
        for (const row of rows) {
            // run it for this backup alone, so another one still has its turn
            try {
                const change = await run(row, store, mutate);
                if (await isPresent(store, row)) {
                    await record(row, change, mutate);
                }
            } catch (error) {
                // leave a backup that was deleted meanwhile
                if (!(await isPresent(store, row))) {
                    continue;
                }

                // end it at a refusal, along with the entry of its restore
                if (!signal.aborted && (otherwise === "fail" || Failure.isRefusal(error))) {
                    const failure = Failure.of(error);
                    await mutate(await deletions(store.database.snapshot(), row));
                    await record(row, { status: "failed", failure }, mutate);
                }
                // run it again otherwise
                else {
                    errors.push(error);
                }
            }
        }

        // report what runs again
        if (errors.length > 0) {
            throw errors.length === 1
                ? errors[0]
                : new AggregateError(errors, "backups did not finish their step");
        }
    };
}

/** Report whether a backup is still there. */
async function isPresent(store: ObjectStore, { id }: Backup): Promise<boolean> {
    const found = await store.database.snapshot().read(backup.table).findFirst({ where: { id } });

    return found !== undefined;
}

/** Write what a step changes, nothing for the values a backup has. */
async function record(row: Backup, change: BackupChange, mutate: Mutate): Promise<void> {
    const values = schema.looseObject({}).parse(row);
    const isChanged = Object.entries(change).some(
        ([name, value]) => canonicalize(value ?? null) !== canonicalize(values[name] ?? null),
    );
    if (isChanged) {
        await mutate([backup.call("update", { ...backup.target(row), ...change })]);
    }
}

/** Find the entries of restores of a backup that did not end. */
async function entriesOf(
    view: Pick<Snapshot, "read">,
    { id, scope }: Pick<Backup, "id" | "scope">,
): Promise<Backup[]> {
    const waiting = await view.read(backup.table).findMany({ where: { scope, status: "waiting" } });

    return waiting.filter(({ before }) => before?.target === id);
}

/** Read the entry of a backup's restore. */
async function entryOf(view: Pick<Snapshot, "read">, row: Backup): Promise<Backup> {
    const [entry] = await entriesOf(view, row);

    return present(entry, `the entry of the restore of ${row.id}`);
}

/** Delete the entries of restores of a backup that did not end. */
async function deletions(view: Pick<Snapshot, "read">, row: Pick<Backup, "id" | "scope">) {
    const entries = await entriesOf(view, row);

    return entries.map((entry) => backup.call("delete", backup.target(entry)));
}

/** Refuse a file with apps that this universe has no release of, all of them at once. */
async function requireReleases(space: Space, { installations }: SpaceManifest): Promise<void> {
    // resolve the release of each app a person added
    const missing: typeof installations = [];
    for (const each of installations.filter(({ kind }) => kind === "manual")) {
        const { data } = ReleaseSource.safeParse(each.source);
        if (data?.kind === "distribution") {
            continue;
        }

        // take an app without a release or a publisher as missing
        const isFound =
            data !== undefined &&
            (await space.machine.cache
                .resolve(each.packageId, data.kind === "channel" ? data.channel : data.version)
                .then(
                    () => true,
                    (error: unknown) => {
                        if (Failure.of(error).code !== "NOT_FOUND") {
                            throw error;
                        }

                        return false;
                    },
                ));
        if (!isFound) {
            missing.push(each);
        }
    }

    // refuse them together
    if (missing.length > 0) {
        throw unpublished(missing);
    }
}

/** Refuse apps without a release. */
function unpublished(apps: readonly { readonly name: string }[]): Error {
    const names = apps.map(({ name }) => name).join(", ");

    return InstallationError.of(
        "RELEASE_UNAVAILABLE",
        `release of '${names}' is unavailable: publish it first`,
    );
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
