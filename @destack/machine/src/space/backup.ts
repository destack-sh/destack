import { SpaceAddress } from "@destack/account/address";
import { type AccessContext, principal } from "@destack/access";
import { eq, now } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";
import {
    type Backup,
    backup,
    CREATE_CONTROLLER,
    installation,
    READY_CONDITION,
} from "@destack/installation/object";
import { EXPORT_EXTENSION } from "@destack/installation/package";
import {
    ObjectController,
    ObjectFile,
    type ObjectReconciliation,
    type ObjectServer,
    Report,
} from "@destack/object";
import type { MountFetch } from "@destack/object/server";
import {
    type Digest,
    Duration,
    type Identifier,
    present,
    Retention,
    schema,
    TimeZone,
} from "@destack/schema";
import { Subject } from "@destack/sync";
import { MachineError } from "../error/index.ts";
import { BackupIndex } from "./blobs.ts";
import { SpaceExport } from "./export.ts";
import { SpaceDifference } from "./difference.ts";
import { READY, SpaceRestore, WAIT_MILLISECONDS } from "./restore.ts";
import { presentable, SpaceSnapshot, TemporaryBlobs } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The reasons that a person makes a backup for, whose other ones the space writes. */
const PERSON_REASONS: ReadonlySet<string> = new Set(["person", "export"]);

/** Serve a space's backups: copy the space, and restore it from a copy. */
export function backupServer(space: Space): ObjectServer<typeof backup> {
    return {
        methods: {
            create: async (call, next) => {
                // require a person, and a reason that a person has
                requirePerson(call.caller, call.id);
                const { reason = "person" } = call.input;
                if (!PERSON_REASONS.has(reason)) {
                    throw InstallationError.of(
                        "BACKUP_INVALID",
                        `backup is invalid: reason '${reason}' is not a person's`,
                    );
                }

                return await next(call);
            },
            import: async (call, next) => {
                // require a person with a file
                requirePerson(call.caller, call.id);
                if (call.input.file === undefined || call.input.file === null) {
                    throw InstallationError.of("BACKUP_INVALID", "import is invalid: missing file");
                }

                // wait for the answer of the person
                const input = { ...call.input, reason: "import" as const };

                return await next(call.with({ input }));
            },
            restore: async (call) => {
                // require a person, a finished backup, and a space without another restore
                const { id } = call.target;
                requirePerson(call.caller, id);
                const digest = requireFinished(call.target);
                await requireIdle(space, id, call.transaction.database);
                await SpaceSnapshot.read(space.blobs, digest);

                // record the request, which the space works on as it opens
                const requestedAt = call.environment.clock.now();
                const selection = call.input.selection ?? null;
                const caller = Subject.object(present(call.caller.subject, "the person"));

                return await call.update({
                    restore: {
                        requestId: call.requireRequestId(),
                        requestedAt,
                        caller,
                        step: "copy",
                        failedAt: null,
                        pending: [],
                        selection,
                    },
                });
            },
            compare: async (call) => {
                // compare the backup with the rows that changed since
                const snapshot = await SpaceSnapshot.read(
                    space.blobs,
                    requireFinished(call.target),
                );
                const caller = Subject.object(present(call.caller.subject, "the person"));
                await using blobs = await TemporaryBlobs.open(space);
                const digest = await SpaceSnapshot.database(space, blobs, snapshot).catch(
                    (error: unknown) => {
                        // refuse a full disk
                        if (Failure.find(error)?.reason === "DISK_EXHAUSTED") {
                            const message = "comparison exceeds the space on the disk";
                            throw MachineError.of("DISK_EXHAUSTED", message, { cause: error });
                        }
                        throw error;
                    },
                );
                const difference = await new SpaceRestore(space, call.target).difference(
                    digest,
                    {
                        caller,
                        requestedAt: call.environment.clock.now(),
                        selection: call.input.selection ?? null,
                    },
                    blobs,
                );

                // count what it writes, in one count for what people do not see
                const { objects } = await space.store();
                const added = difference.isFile ? await difference.roots() : [];
                const omissions = await difference.omissions(added);
                const { types, other, people, changes } = await difference.count(objects, caller);
                const counted = types.filter(({ packageId }) => !omissions.has(packageId));

                // describe the objects changed last to the person alone
                const isUploader = call.target.createdBy?.id === caller.id;
                const objectsOf = await difference.objects(changes, objects, call.caller, {
                    added: added.filter(({ row }) => !omissions.has(row.packageId)),
                    isUploader: difference.isFile && isUploader,
                });

                // list what comes with a file
                const file = difference.isFile
                    ? {
                          installations: await difference.installations(objects, added, omissions),
                          omitted: [...omissions.values()],
                      }
                    : null;

                return {
                    changes: counted.map((each) => ({ ...each, objects: objectsOf(each) })),
                    people,
                    other,
                    resources: await difference.compareResources(
                        call.target.copiedAt ?? call.target.createdAt,
                    ),
                    file,
                };
            },
            isNew: async () => await SpaceRestore.isNew(space),
            export: async (call) => {
                // require a person and a finished backup
                requirePerson(call.caller, call.id);
                await SpaceSnapshot.read(space.blobs, requireFinished(call.target));

                return null;
            },
            delete: async (call, next) => {
                await requireIdle(space, call.target.id, call.transaction.database);

                return await next(call);
            },
        },
        controllers: [
            {
                name: CREATE_CONTROLLER,
                when: { snapshot: { isNull: true } },
                reconcile: (reconciliation) => create(space, reconciliation),
            },
            {
                name: "restore",
                reads: [
                    // go on at each step
                    {
                        table: backup.table,
                        fields: ["restore"],
                        on: { id: "id" },
                        isObserving: true,
                    },
                    // go on once the apps that came back are deployed
                    {
                        table: installation.table,
                        fields: ["currentId", "waits", "conditions"],
                        on: { scope: "scope" },
                        isListing: true,
                        isObserving: true,
                    },
                ],
                reconcile: async ({ rows, store }) => {
                    // answer everyone again after a finish whose answer was lost
                    await SpaceRestore.refresh(space, store.database);

                    // continue each restore
                    let outcome: "waiting" | undefined;
                    for (const row of rows) {
                        // open the space again to restore it, or record what the restore changed
                        const isLate =
                            row.waitsUntil !== null && row.waitsUntil <= store.clock.now();
                        if (row.restore?.step === "record" && !isLate) {
                            outcome = (await new SpaceRestore(space, row).record(store)) ?? outcome;
                        } else if (row.restore !== null && row.restore.step !== "record") {
                            new SpaceRestore(space, row).reopen();
                        }
                    }

                    return outcome;
                },
            },
            {
                name: "finish",
                // go on without the apps that did not deploy in time
                when: { waitsUntil: { lte: now } },
                reconcile: async ({ rows, store }) => {
                    for (const row of rows) {
                        await new SpaceRestore(space, row).record(store);
                    }
                },
            },
        ],
    };
}

/** Answer a person's request for the file of a backup. */
export function exportMount(space: Space): MountFetch {
    return async (request, caller, _context, store) => {
        // require the person's permission, then read the backup
        const id = schema.identifier("backup").parse(new URL(request.url).pathname.slice(1));
        await store.query(caller, backup.call("export", { spaceId: space.id, id }));
        const row = present(
            await store.database.snapshot().read(backup.table).findFirst({ where: { id } }),
            `the backup '${id}'`,
        );

        // name its file by the space's address and the day of the copy
        const origin = present(
            await space.machine.directory.origin(space.id),
            `the address of ${space.id}`,
        );
        const name = SpaceAddress.of(origin).slice(1).split("/").at(-1);
        const day = TimeZone.date(TimeZone.utc, row.copiedAt ?? row.createdAt);

        // write it while the person reads it
        return new Response(new SpaceExport(space).write(row), {
            headers: {
                "content-disposition": `attachment; filename="${name}-${day}${EXPORT_EXTENSION}"`,
                "content-type": "application/octet-stream",
                "x-content-type-options": "nosniff",
            },
        });
    };
}

/** Copy the space for a backup, recording an error that stays. */
async function create(
    space: Space,
    { rows, database, store, signal, mutate, observe }: ObjectReconciliation<typeof backup>,
): Promise<void | "waiting"> {
    // finish a backup, and index its blobs
    const index = new BackupIndex(space);
    const finish = async (
        row: Backup,
        blobs: readonly Digest[],
        fields: NonNullable<Report["fields"]>,
    ) => {
        await store.database.commit(async (transaction) => {
            // report the copy
            const report = { decision: READY, fields };
            await mutate([Report.call(backup, row, report, READY_CONDITION)], { transaction });

            // index its blobs in the same commit
            const { table } = backup;
            transaction.record(async (committing) => {
                const sequence = await index.add(committing, blobs);
                await committing.update(table).set({ sequence }).where(eq(table.id, row.id));
            });
        });
    };

    // copy the space for each backup
    let outcome: "waiting" | undefined;
    for (const row of rows) {
        // leave a backup that failed, whose time has passed
        if (backup.progress(row) === "failed") {
            outcome = "waiting";
            continue;
        }

        try {
            // read the file of an import
            if (row.file !== null) {
                const file = ObjectFile.read(row.file, space.blobs);
                const { header, digest, blobs } = await new SpaceExport(space).read(file);
                const counts = await SpaceSnapshot.contents(space, digest);
                await finish(row, blobs, {
                    title: row.title ?? header.title,
                    copiedAt: header.createdAt,
                    omitted: header.omitted,
                    file: null,
                    snapshot: digest,
                    contents: presentable(counts, store.objects, space),
                    size: row.file.size,
                });
                continue;
            }

            // copy the space, and find the backup before
            const copiedAt = database.state.environment.clock.now();
            const { digest, blobs, size, missing } = await SpaceSnapshot.create(space);
            const before = await database
                .snapshot()
                .read(backup.table)
                .findFirst({
                    where: {
                        scope: row.scope,
                        createdAt: { lt: row.createdAt },
                        snapshot: { isNotNull: true },
                        reason: { notIn: ["import"] },
                    },
                    orderBy: { createdAt: "desc" },
                });

            // count what changed since a readable one, leaving out types that no person sees
            const former = before?.snapshot ?? null;
            const isReadable =
                former !== null && (await SpaceSnapshot.find(space.blobs, former)) !== undefined;
            const base = isReadable ? former : null;
            const counts =
                base === null
                    ? null
                    : await (
                          await SpaceDifference.of(space, {
                              base,
                              wanted: digest,
                              selection: null,
                              restore: null,
                          })
                      ).count(store.objects, null);
            const changes = counts?.types ?? null;

            // count what it has, going on from the backup before
            const known = before?.contents ?? null;
            const start =
                base === null || known === null ? undefined : { snapshot: base, contents: known };
            const contents = presentable(
                await SpaceSnapshot.contents(space, digest, start),
                store.objects,
                space,
            );
            await finish(row, blobs, {
                copiedAt,
                omitted: missing,
                snapshot: digest,
                contents,
                size,
                changes,
            });
        } catch (error) {
            // show that the registry does not answer, until the import ends
            const failure = Failure.of(error);
            const { reason, message } = failure;
            const isUnreached = reason === "REGISTRY_UNAVAILABLE";
            const waitsUntil = row.createdAt + WAIT_MILLISECONDS;
            const isLate = isUnreached && store.clock.now() >= waitsUntil;
            if (isUnreached && !isLate && !signal.aborted) {
                await observe(backup, row, { decision: { status: "unknown", reason, message } });
            }

            // run it again after an error that may pass
            if (signal.aborted || (Failure.isTransient(failure) && !isLate)) {
                throw error;
            }

            // end it otherwise, reporting an unexpected one
            if (!Failure.isRefusal(error)) {
                store.database.state.scope.captureException(error);
            }

            // delete a file that nobody can restore after a month, as a finished import
            const expiresAt = store.clock.now() + Duration.milliseconds(Retention.month);
            await observe(backup, row, {
                ...ObjectController.failed(failure),
                ...(row.reason === "import" ? { fields: { expiresAt } } : {}),
            });
        }
    }

    return outcome;
}

/** Read the snapshot of a backup, refusing one without any or of another version. */
function requireFinished({ id, snapshot, sequence }: Backup): Digest {
    if (snapshot === null) {
        throw InstallationError.of("BACKUP_BLOCKED", `cannot restore backup '${id}': not finished`);
    }

    // refuse one whose blobs are not listed
    if (sequence === null) {
        throw InstallationError.of(
            "BACKUP_UNSUPPORTED",
            `backup '${id}' is not supported: has no list of its files`,
        );
    }

    return snapshot;
}

/** Refuse to change a backup during a restore, which reads its copy and those that it undoes. */
async function requireIdle(
    space: Space,
    id: Identifier<"backup">,
    database: DatabaseConnection,
): Promise<void> {
    if ((await SpaceRestore.restorer(space, database)) !== null) {
        throw InstallationError.of(
            "BACKUP_BLOCKED",
            `cannot change backup '${id}': space is being restored`,
        );
    }
}

/** Refuse a program acting for itself, whose key passes as a fresh sign-in, but the space. */
function requirePerson({ subject }: AccessContext, id: string): void {
    if (subject?.type !== principal.user.name && subject?.type !== principal.space.name) {
        throw InstallationError.of(
            "PERMISSION_DENIED",
            `backup '${id}' is forbidden: programs cannot create or restore one`,
        );
    }
}
