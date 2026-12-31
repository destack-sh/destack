import { SpaceAddress } from "@destack/account/address";
import { type AccessContext, principal } from "@destack/access";
import { now } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";
import { type Backup, backup, CREATE_CONTROLLER, installation } from "@destack/installation/object";
import { EXPORT_EXTENSION } from "@destack/installation/package";
import {
    ObjectController,
    ObjectFile,
    type ObjectReconciliation,
    type ObjectServer,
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
import { SpaceExport } from "./export.ts";
import { SpaceDifference } from "./difference.ts";
import { READY, SpaceRestore, WAIT_MILLISECONDS } from "./restore.ts";
import { LocalSnapshotStore, presentable, SpaceSnapshot } from "./snapshot.ts";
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
                // compare the backup with a local snapshot of the live database
                await SpaceSnapshot.read(space.blobs, requireFinished(call.target));
                const caller = Subject.object(present(call.caller.subject, "the person"));
                await using local = await LocalSnapshotStore.open(space.machine.environment);
                const digest = await SpaceSnapshot.database(space, local).catch(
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
                    { digest, store: local },
                    {
                        caller,
                        requestedAt: call.environment.clock.now(),
                        selection: call.input.selection ?? null,
                    },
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
                // copy a person's backup while the scheduled one waits
                concurrency: 2,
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
    reconciliation: ObjectReconciliation<typeof backup>,
): Promise<void | "waiting"> {
    // work on each backup alone
    const { rows, store, signal, observe } = reconciliation;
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
                await observe(backup, row, {
                    decision: READY,
                    fields: {
                        title: row.title ?? header.title,
                        copiedAt: header.createdAt,
                        omitted: header.omitted,
                        file: null,
                        snapshot: digest,
                        blobs,
                        contents: presentable(
                            await SpaceSnapshot.contents(space, digest),
                            store.objects,
                            space,
                        ),
                        size: row.file.size,
                    },
                });
                continue;
            }

            // copy the space, a scheduled one once the machine has room for it
            if (row.reason === "schedule") {
                const { backupSemaphore } = space.machine;
                await backupSemaphore.run(() => copy(space, row, reconciliation), signal);
            }
            // copy it at once for a person
            else {
                await copy(space, row, reconciliation);
            }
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

/** Copy the space for a backup, and count what it has and what changed since the one before. */
async function copy(
    space: Space,
    row: Backup,
    { database, store, observe }: ObjectReconciliation<typeof backup>,
): Promise<void> {
    // copy the space, and find the backup before
    const copiedAt = database.state.environment.clock.now();
    const { digest, blobs, missing } = await SpaceSnapshot.create(space);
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
                      base: { digest: base, store: space.blobs },
                      wanted: { digest, store: space.blobs },
                      selection: null,
                      restore: null,
                  })
              ).count(store.objects, null);
    const changes = counts?.types ?? null;

    // count what it has, going on from the backup before
    const known = before?.contents ?? null;
    const start = base === null || known === null ? undefined : { snapshot: base, contents: known };
    const contents = presentable(
        await SpaceSnapshot.contents(space, digest, start),
        store.objects,
        space,
    );
    const size = await space.blobs.size(blobs);
    await observe(backup, row, {
        decision: READY,
        fields: {
            copiedAt,
            omitted: missing,
            snapshot: digest,
            blobs,
            contents,
            size,
            changes,
        },
    });
}

/** Read the snapshot of a backup, refusing one without any. */
function requireFinished({ id, snapshot }: Backup): Digest {
    if (snapshot === null) {
        throw InstallationError.of("BACKUP_BLOCKED", `cannot restore backup '${id}': not finished`);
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
