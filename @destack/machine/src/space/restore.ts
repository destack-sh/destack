import { accessRelationship, principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import type { CatalogueBucketHost } from "@destack/bucket/catalogue";
import {
    and,
    blobTable,
    desc,
    eq,
    inArray,
    isNotNull,
    isNull,
    Key,
    type LogPosition,
    or,
    type Row,
    Table,
    TABLE,
} from "@destack/db";
import {
    batchesOf,
    type DatabaseConnection,
    DatabaseHandle,
    DatabaseSnapshot,
} from "@destack/db/database";
import { Failure } from "@destack/error";
import { eventSegment, personalKey } from "@destack/event";
import { DatabasePersonalKeyring } from "@destack/event/store";
import {
    type Backup,
    backup,
    type BackupRestore,
    BACKUP_INCOMPLETE,
    build,
    type Installation,
    installation,
    installationRevision,
    type BackupOmission,
    LIVE_BUILD_STATES,
    READY_CONDITION,
    RESTORED_CONDITION,
} from "@destack/installation/object";
import { InstallationError } from "@destack/installation/error";
import {
    call,
    Condition,
    type Decision,
    Numbered,
    ObjectController,
    type ObjectType,
    ResourceState,
    revision,
    SYNCED,
} from "@destack/object";
import { type ObjectStore, TrackedHistory } from "@destack/object/server";
import { ResourceRecord } from "@destack/resource";
import { type Digest, Duration, Identifier, present, Retention } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { BackupIndex } from "./blobs.ts";
import {
    AccessField,
    SpaceDifference,
    type SpaceDifferenceOptions,
    type SpaceResourceDifference,
} from "./difference.ts";
import { presentable, SpaceSnapshot, type StoredSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** How long a restore waits for a store, a network, an app or a registry: 5 minutes. */
export const WAIT_MILLISECONDS = 5 * 60_000;

/** The most rows written at once: 1024 keys of about 60 B are 60 kB. */
const BATCH_ROWS = 1024;

/** The decision on a finished backup, and on one whose restore finished. */
export const READY: Decision = { status: "true", reason: SYNCED, message: "" };

/** A restore of a backup over its space, which goes on after a stop at the step it was at. */
export class SpaceRestore {
    /** The space. */
    readonly #space: Space;
    /** The backup. */
    readonly #backup: Backup;

    /** Restore a backup over its space. */
    constructor(space: Space, backupRow: Backup) {
        this.#space = space;
        this.#backup = backupRow;
    }

    /** Report whether nobody did anything in the space besides its imports. */
    static async isNew({ database, events, id }: Space): Promise<boolean> {
        // require the calls since its creation, which the space retains for a year
        const reader = database.snapshot();
        const row = await reader.read(accountObject.space.table).findFirst({ where: { id } });
        const { createdAt, scope } = present(row, `the space '${id}'`);
        const age = database.state.environment.clock.now() - createdAt;
        if (age >= Duration.milliseconds(Retention.year)) {
            return false;
        }

        // find a call of anyone but the space and its apps, apart from opening one
        const imports = await reader.read(backup.table).findMany({ where: { reason: "import" } });
        const { events: calls } = await events.query(
            call.eventKind(),
            {
                scopes: [id],
                where: {
                    category: "activity",
                    method: { notIn: [installation.audit("open").name] },
                    target: { notIn: imports.map((each) => each.id) },
                    NOT: {
                        actor: {
                            type: { in: [principal.space.name, principal.installation.name] },
                        },
                    },
                },
            },
            { limit: 1 },
        );
        if (calls.length > 0) {
            return false;
        }

        // find access that its creation did not give, whose calls the account's home records
        const creation = accountObject.Space.creation({ id, scope });
        const created = creation.relationships?.map(({ subject }) => subject.id) ?? [];
        const own = new Set([id, ...created]);
        const kinds = new Set<string>([principal.machine.name, principal.installation.name]);
        const access = await database
            .select()
            .from(accessRelationship)
            .where(eq(accessRelationship.objectId, id));

        return access.every(
            ({ linkDigest, subjectId, subjectType }) =>
                linkDigest === null && (own.has(subjectId) || kinds.has(subjectType)),
        );
    }

    /** Read the person whose restore is under way, null for none. */
    static async restorer(
        { id }: Pick<Space, "id">,
        database: DatabaseConnection,
    ): Promise<Subject | null> {
        const { table } = backup;
        const rows = await database
            .select({ restore: table.restore })
            .from(table)
            .where(and(eq(table.scope, id), isNotNull(table.restore)));

        return rows[0]?.restore?.caller ?? null;
    }

    /** Begin or end the restore of a space, as its rows have one or none. */
    static async refresh(space: Space, database: DatabaseConnection): Promise<void> {
        const restorer = await SpaceRestore.restorer(space, database);
        if (restorer === null) {
            space.endRestore();
        } else {
            space.beginRestore(restorer);
        }
    }

    /** Go on with the restore of a space that opens, before anything reads its rows. */
    static async resume(
        space: Space,
        buckets: CatalogueBucketHost,
        migrate: () => Promise<void>,
    ): Promise<void> {
        // answer the person alone until it finishes
        await SpaceRestore.refresh(space, space.database);
        const rows = await space.database
            .snapshot()
            .read(backup.table)
            .findMany({ where: { scope: space.id } });
        for (const row of rows) {
            // record its changes in the open space
            if (row.restore !== null && row.restore.step !== "record") {
                await new SpaceRestore(space, row).#resume(row.restore, buckets, migrate);
            }
        }
    }

    /** Compare the space with the backup, starting from a snapshot of the space. */
    async difference(
        base: Digest,
        {
            caller,
            requestedAt,
            selection,
        }: Pick<BackupRestore, "caller" | "requestedAt" | "selection">,
        store?: SpaceDifferenceOptions["store"],
    ): Promise<SpaceDifference> {
        const { id, snapshot, undoesSnapshot } = this.#backup;

        return await SpaceDifference.of(this.#space, {
            base,
            wanted: present(snapshot, `the snapshot of '${id}'`),
            selection,
            restore: { undone: undoesSnapshot, caller, time: requestedAt },
            ...(store === undefined ? {} : { store }),
        });
    }

    /** Write the rows of the backup, then the content of its resources. */
    async write(
        restore: BackupRestore,
        buckets: CatalogueBucketHost,
        migrate: () => Promise<void>,
    ): Promise<void> {
        // copy the space as it is, unless a stopped run has
        const { database } = this.#space;
        const isCopied = restore.step !== "copy";
        const copy = isCopied
            ? { digest: snapshotOf(await this.#copy(restore)), blobs: [], size: 0, missing: [] }
            : await SpaceSnapshot.create(this.#space, { buckets });
        const difference = await this.difference(copy.digest, restore);
        const resources = difference.resources();

        // write the installations with the row of the copy
        let pending = isCopied ? restore.pending : resources.map(({ id }) => id);
        if (!isCopied) {
            const installed = await this.#installed(difference);
            await database.transaction(
                async (transaction) => {
                    // record the copy and the step
                    await this.#insertCopy(transaction, copy, restore, difference.position);
                    await this.#advance(transaction, { ...restore, step: "write", pending });

                    // write the installations, then the builds they need
                    await installed.write(transaction);
                    await this.#restoreBuilds(transaction);
                },
                { constraints: "deferred" },
            );
        }

        // write the objects, then each resource
        await this.#writeObjects(difference, migrate);
        const rename = (name: string) => difference.replace(name);
        for (const resource of resources.filter(({ id }) => pending.includes(id))) {
            await this.#writeResource(resource, buckets, rename);
            pending = pending.filter((id) => id !== resource.id);
            const next: BackupRestore = { ...restore, step: "write", pending };
            await database.transaction((transaction) => this.#advance(transaction, next));
        }
        await database.transaction((transaction) =>
            this.#advance(transaction, { ...restore, step: "record", failedAt: null, pending: [] }),
        );
    }

    /** Record what the restore changed and finish it, once the apps that came back are deployed. */
    async record(store: ObjectStore): Promise<void | "waiting"> {
        try {
            // wait for the apps, and go on without one that does not deploy in time
            const { database } = this.#space;
            const { waitsUntil } = this.#backup;
            const restore = present(this.#backup.restore, `the restore of '${this.#backup.id}'`);
            const now = database.state.environment.clock.now();
            const isOver = waitsUntil !== null && waitsUntil <= now;
            if (!isOver && (await this.#isDeploying())) {
                if (waitsUntil === null) {
                    await this.#update({ waitsUntil: now + WAIT_MILLISECONDS });
                }

                return "waiting";
            }

            // replace the people of another space before anyone else reads the objects
            const copy = await this.#describe(await this.#copy(restore), store);
            const difference = await this.difference(snapshotOf(copy), restore);
            const omitted = this.#backup.omitted.map((each) => ({
                ...each,
                id: difference.replace(each.id),
            }));
            if (difference.isMoved) {
                await this.#replacePeople(difference, store.objects, restore.caller);
                omitted.push(
                    ...(await this.#omitInstallations(difference, restore)),
                    ...(await this.#moveEvents(difference)),
                );
            }

            // record the changes in the history of each object
            await this.#recordHistory(store, difference, restore);
            await this.#finish({ decision: READY, omitted, isExpiring: true });
        } catch (error) {
            await this.#fail(error);
            this.reopen();
        }

        return undefined;
    }

    /** Write the copy before a failed restore, so the space is as it was. */
    async undo(
        restore: BackupRestore,
        buckets: CatalogueBucketHost,
        migrate: () => Promise<void>,
    ): Promise<void> {
        // compare the space with the copy
        const { digest } = await SpaceSnapshot.create(this.#space, { buckets });
        const difference = await SpaceDifference.of(this.#space, {
            base: digest,
            wanted: snapshotOf(await this.#copy(restore)),
            selection: null,
            restore: { undone: null, caller: null, time: restore.requestedAt },
        });

        // write the installations, the objects and the resources
        const installed = await this.#installed(difference);
        await this.#space.database.transaction((transaction) => installed.write(transaction), {
            constraints: "deferred",
        });
        await this.#writeObjects(difference, migrate);
        const rename = (name: string) => difference.replace(name);
        for (const resource of difference.resources()) {
            await this.#writeResource(resource, buckets, rename);
        }
    }

    /** Open the space again without waiting, as its closing waits for its controllers. */
    reopen(): void {
        const { id, machine } = this.#space;
        machine.pool.reopen(id).catch((error: unknown) => {
            machine.scope.captureException(error, { isEscaped: true });
        });
    }

    /** Write the backup, or undo what a failed restore wrote. */
    async #resume(
        restore: BackupRestore,
        buckets: CatalogueBucketHost,
        migrate: () => Promise<void>,
    ): Promise<void> {
        // write it, and undo it after an error that stays
        let failed: BackupRestore | undefined = restore;
        if (restore.step !== "undo") {
            try {
                await this.write(restore, buckets, migrate);

                return;
            } catch (error) {
                failed = await this.#fail(error);
            }
        }
        if (failed === undefined) {
            return;
        }

        // open the space incomplete when that fails too
        try {
            await this.undo(failed, buckets, migrate);
            await this.#finish({ isExpiring: true });
        } catch (error) {
            await this.#requireLasting(error);
            await this.#retainCopy(Failure.of(error));
        }
    }

    /** Finish a restore that neither ended nor was undone, and retain the copy before it. */
    async #retainCopy({ message }: Failure): Promise<void> {
        // read the copy before the restore
        const { restore } = await this.#read();
        const { number } = await this.#copy(restore);

        // state how to undo the restore later
        const decision: Decision = {
            status: "false",
            reason: BACKUP_INCOMPLETE,
            message: `cannot undo the restore: ${message}: run 'destack backup ${number} restore'`,
        };
        await this.#finish({ decision, isExpiring: false });
    }

    /** Throw an error again that may pass within the time that a restore waits. */
    async #requireLasting(error: unknown): Promise<void> {
        // record when the step first failed
        const { database, machine } = this.#space;
        const now = database.state.environment.clock.now();
        const { restore } = await this.#read();
        const failedAt = restore.failedAt ?? now;
        if (restore.failedAt === null) {
            await this.#update({ restore: { ...restore, failedAt } });
        }

        // wait for one that may pass, and report another one
        if (Failure.isTransient(Failure.of(error)) && now - failedAt < WAIT_MILLISECONDS) {
            throw error;
        }
        machine.scope.captureException(error);
    }

    /** Finish a restore that failed before it wrote anything, or return it to undo. */
    async #fail(error: unknown): Promise<BackupRestore | undefined> {
        // read the step it stopped at, once the error stays
        await this.#requireLasting(error);
        const { restore } = await this.#read();
        const { decision } = ObjectController.failed(Failure.of(error));
        const decided = present(decision, "the decision");
        if (restore.step === "copy") {
            await this.#finish({ decision: decided, isExpiring: true });

            return undefined;
        }

        // undo another one
        const undo: BackupRestore = { ...restore, step: "undo", failedAt: null, pending: [] };
        await this.#update({
            restore: undo,
            waitsUntil: null,
            conditions: await this.#decide(decided),
        });

        return undo;
    }

    /** Finish the restore and answer everyone again, with a decision unless a failure has one. */
    async #finish({
        decision,
        omitted,
        isExpiring,
    }: {
        /** The decision. */
        readonly decision?: Decision;
        /** What the file lacked, absent for no change. */
        readonly omitted?: BackupOmission[];
        /** Whether the copy before the restore, and an import, expire from now on. */
        readonly isExpiring: boolean;
    }): Promise<void> {
        // decide the condition, else read the one of the failure for the copy
        const conditions = decision === undefined ? undefined : await this.#decide(decision);
        const { [READY_CONDITION]: ended } = conditions ?? (await this.#read()).row.conditions;
        const outcome = present(ended, `the outcome of '${this.#backup.id}'`);

        // write both in one transaction
        try {
            const { database } = this.#space;
            const { table } = backup;
            const now = database.state.environment.clock.now();
            const expiresAt = now + Duration.milliseconds(Retention.month);
            const { id, reason, restore } = this.#backup;
            const { requestId } = present(restore, `the restore of '${id}'`);
            await database.transaction(async (transaction) => {
                // open the backup to another restore
                await transaction
                    .update(table)
                    .set({
                        restore: null,
                        waitsUntil: null,
                        ...(omitted === undefined ? {} : { omitted }),
                        ...(conditions === undefined ? {} : { conditions }),
                        ...(isExpiring && reason === "import" ? { expiresAt } : {}),
                    })
                    .where(eq(table.id, id));

                // record how the restore ended on the copy, none before the copy was made
                const isCopy = and(eq(table.undoesId, id), eq(table.requestId, requestId));
                const [copy] = await transaction.select().from(table).where(isCopy);
                if (copy !== undefined) {
                    await transaction
                        .update(table)
                        .set({
                            conditions: { ...copy.conditions, [RESTORED_CONDITION]: outcome },
                            ...(isExpiring ? { expiresAt } : {}),
                        })
                        .where(isCopy);
                }
            });
        } catch (error) {
            // go on after a commit whose answer was lost
            if ((await SpaceRestore.restorer(this.#space, this.#space.database)) !== null) {
                throw error;
            }
        }
        this.#space.endRestore();
    }

    /** Write a decision into the present conditions of the backup. */
    async #decide(decision: Decision): Promise<Backup["conditions"]> {
        // decide the condition
        const { row } = await this.#read();
        const { conditions, generation } = row;
        const now = this.#space.database.state.environment.clock.now();
        const condition = Condition.of(conditions[READY_CONDITION], decision, generation, now);

        return { ...conditions, [READY_CONDITION]: condition };
    }

    /** Read the backup and its restore as they are. */
    async #read(): Promise<{ readonly row: Backup; readonly restore: BackupRestore }> {
        // read the row
        const { id } = this.#backup;
        const found = await this.#space.database
            .snapshot()
            .read(backup.table)
            .findFirst({ where: { id } });
        const row = present(found, `the backup '${id}'`);

        return { row, restore: present(row.restore, `the restore of '${id}'`) };
    }

    /** Update the backup. */
    async #update(
        values: Partial<Pick<Backup, "restore" | "waitsUntil" | "conditions">>,
    ): Promise<void> {
        const { table } = backup;
        await this.#space.database.transaction(async (transaction) => {
            await transaction.update(table).set(values).where(eq(table.id, this.#backup.id));
        });
    }

    /** Write the step of the restore with the rows it wrote. */
    async #advance(transaction: DatabaseConnection, restore: BackupRestore): Promise<void> {
        const { table } = backup;
        await transaction.update(table).set({ restore }).where(eq(table.id, this.#backup.id));
    }

    /** Read the copy of the space made for a restore, as each restore of the backup has one. */
    async #copy({ requestId }: Pick<BackupRestore, "requestId">): Promise<Backup> {
        const { id, scope } = this.#backup;
        const copy = await this.#space.database
            .snapshot()
            .read(backup.table)
            .findFirst({ where: { scope, undoes: { id }, requestId } });

        return present(copy, `the copy before '${id}'`);
    }

    /** Insert the copy of the space as a backup that undoes this restore. */
    async #insertCopy(
        transaction: DatabaseConnection,
        { digest, blobs, size, missing }: StoredSnapshot,
        { requestId, caller, requestedAt: time }: BackupRestore,
        from: LogPosition,
    ): Promise<void> {
        // find whether it undoes the last restore
        const { table } = backup;
        const [last] = await transaction
            .select({ id: table.id })
            .from(table)
            .where(eq(table.reason, "restore"))
            .orderBy(desc(table.number))
            .limit(1);
        const isUndo = last?.id === this.#backup.id;

        // index its blobs with those of the restored backup, which an undo compares with
        const { id, scope, snapshot: undoesSnapshot, sequence: restored } = this.#backup;
        const index = new BackupIndex(this.#space);
        const others = await index.list(transaction, present(restored, `the sequence of '${id}'`));
        const sequence = await index.add(transaction, [...blobs, ...others]);

        // number the copy
        const numbered = await Numbered.insert(backup, { scope }, transaction);
        const copy = {
            ...numbered,
            id: Identifier.create("backup", this.#space.database.state.environment),
            scope,
            createdAt: time,
            createdBy: caller,
            updatedAt: time,
            updatedBy: caller,
            reason: "restore",
            copiedAt: time,
            omitted: missing,
            snapshot: digest,
            undoesSnapshot,
            sequence,
            size,
            undoes: { id },
            requestId,
            conditions: { [READY_CONDITION]: Condition.of(undefined, READY, 1, time) },
        };
        const row = Table.completeRow(table, Table.values(table, copy));
        await transaction.insert(table).values(row);

        // record the restore in the history, an undo in the entry of the restore it undoes
        const { crypto } = this.#space.database.state.environment;
        const kind = isUndo ? "create" : "revert";
        const request = { requestId, caller, time, from, kind } as const;
        const recorded = await TrackedHistory.addition(backup, row, request, crypto);
        await transaction.insert(revision.table).values(recorded);
    }

    /** Count what the copy has, once the types that people see are known. */
    async #describe(copy: Backup, store: ObjectStore): Promise<Backup> {
        // leave one that a stopped run counted
        if (copy.contents !== null) {
            return copy;
        }

        // count its objects from those of the backup
        const { database } = this.#space;
        const { contents: known, snapshot } = this.#backup;
        const former =
            known === null || snapshot === null ? undefined : { snapshot, contents: known };
        const counts = await SpaceSnapshot.contents(this.#space, snapshotOf(copy), former);
        const contents = presentable(counts, store.objects, this.#space);
        const { table } = backup;
        await database.transaction(async (transaction) => {
            await transaction.update(table).set({ contents }).where(eq(table.id, copy.id));
        });

        return { ...copy, contents };
    }

    /** Declare the applied tables, so that the log has what the restore writes. */
    async #tables(): Promise<Table[]> {
        // read them, then declare them
        const { database } = this.#space;
        const tables = await DatabaseHandle.applied(database);
        database.state.declare(tables);

        return tables;
    }

    /** Make the expired builds of installations live, or run the live ones of their sources. */
    async #restoreBuilds(transaction: DatabaseConnection): Promise<void> {
        // find the expired builds with files that installations select or target
        const { table } = build;
        const { table: installations } = installation;
        const { table: revisions } = installationRevision;
        const expired = await transaction
            .selectDistinct({ id: table.id, key: table.key })
            .from(installations)
            .leftJoin(revisions, eq(revisions.id, installations.desiredId))
            .innerJoin(
                table,
                or(eq(table.id, installations.versionId), eq(table.id, revisions.buildId)),
            )
            .innerJoin(blobTable, eq(blobTable.digest, table.image))
            .where(isNotNull(table.expiredAt));

        // make each one live, or replace it
        for (const { id, key } of expired) {
            // find the live build of its source
            const [live] = await transaction
                .select({ id: table.id })
                .from(table)
                .where(
                    and(
                        eq(table.key, key),
                        inArray(table.state, LIVE_BUILD_STATES),
                        isNull(table.expiredAt),
                    ),
                );

            // make it live without one
            if (live === undefined) {
                await transaction.update(table).set({ expiredAt: null }).where(eq(table.id, id));
            }
            // else run that one
            else {
                await transaction
                    .update(revisions)
                    .set({ buildId: live.id })
                    .where(eq(revisions.buildId, id));
                const selected = await transaction
                    .update(installations)
                    .set({ versionId: live.id })
                    .where(eq(installations.versionId, id))
                    .returning({ id: installations.id, source: installations.source });
                for (const row of selected.filter(({ source }) => source.kind === "build")) {
                    await transaction
                        .update(installations)
                        .set({ source: { kind: "build", build: live.id } })
                        .where(eq(installations.id, row.id));
                }
            }
        }
    }

    /** Compare the installations and resources. */
    async #installed(difference: SpaceDifference) {
        const tables = await this.#tables();

        return await difference.database(tables.filter(SpaceDifference.isInstalled));
    }

    /** Write the objects once the tables of their apps are there. */
    async #writeObjects(difference: SpaceDifference, migrate: () => Promise<void>): Promise<void> {
        // compare the tables that the apps have now
        await migrate();
        const { database } = this.#space;
        const tables = await this.#tables();
        const objects = await difference.database(
            tables.filter((table) => !SpaceDifference.isInstalled(table)),
        );
        await database.transaction((transaction) => objects.write(transaction), {
            constraints: "deferred",
        });
    }

    /** Provision a resource from its row, and write its content. */
    async #writeResource(
        { id, snapshot, base }: SpaceResourceDifference,
        buckets: CatalogueBucketHost,
        rename: (name: string) => string,
    ): Promise<void> {
        // find its row and a provider here
        const { blobs, database, machine } = this.#space;
        const providers = this.#space.resourceProviders(buckets);
        const { object, row } = present(
            await providers.find(database.snapshot(), this.#space.id, id),
            `the resource '${id}'`,
        );
        const provider = providers.restoring(object, row);
        const { kind, code, provision, reconcile, snapshot: snapshotter } = provider;
        const applied = ResourceState.applied(
            await ResourceState.read(database.snapshot(), object, row),
        );
        const states = await Promise.all(
            applied.map((digest) => blobs.readJson(digest, kind.provisioned.state)),
        );

        // provision it, which leaves a present one as it is
        const { reference, location } = await provision.provision(ResourceRecord.of(kind, row));
        const record = ResourceRecord.of(kind, { ...row, reference });
        if (reconcile !== undefined) {
            await reconcile.apply(record, states, await reconcile.plan(record, states));
        }
        const { table } = object;
        await database.transaction(async (transaction) => {
            await transaction
                .update(table)
                .set({
                    provider: code,
                    reference,
                    location: location ?? null,
                    machineId: machine.id,
                })
                .where(eq(table.id, row.id));
        });

        // write its content
        const { copiedAt, createdAt } = this.#backup;
        await snapshotter.restore(record, states, snapshot, blobs, {
            base,
            mode: "add",
            copiedAt: copiedAt ?? createdAt,
            rename,
        });
    }

    /** Report whether an app deploys that the space does not run yet. */
    async #isDeploying(): Promise<boolean> {
        return (await this.#installations()).some(
            (row) =>
                row.deletedAt === null &&
                row.status === "enabled" &&
                row.waits === null &&
                row.current === null &&
                installation.progress(row) === "waiting",
        );
    }

    /** Read the installations of the space. */
    async #installations(): Promise<Installation[]> {
        const { database, id } = this.#space;

        return await database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { scope: id } });
    }

    /** Replace each principal in a field with access that has none in the space. */
    async #replacePeople(
        difference: SpaceDifference,
        objects: readonly ObjectType[],
        caller: Subject,
    ): Promise<void> {
        const { database } = this.#space;
        const members = new Set([...(await difference.members()), caller.id]);
        for (const object of objects) {
            const { table } = object;
            const fields = AccessField.of(object);
            const changes = fields.length === 0 ? [] : difference.rows(table);
            for await (const batch of batchesOf(changes, BATCH_ROWS)) {
                const removed: Key[] = [];
                const changed: { readonly row: Row; readonly values: Row }[] = [];
                for (const { row } of batch.filter(({ kind }) => kind !== "deleted")) {
                    // find the fields with a principal of another space
                    const others = fields.filter((field) => {
                        const id = field.principal(row);

                        return id !== undefined && !members.has(id);
                    });
                    const written = others.filter(({ replacement }) => replacement !== "none");

                    // delete the row, or write its fields
                    if (others.some(({ replacement }) => replacement === "delete")) {
                        removed.push(Key.of(table, row));
                    } else if (written.length > 0) {
                        const values = written.flatMap((field) =>
                            Object.entries(
                                field.replace(field.replacement === "clear" ? null : caller),
                            ),
                        );
                        changed.push({ row, values: Object.fromEntries(values) });
                    }
                }

                // write them together
                await database.transaction(
                    async (transaction) => {
                        await transaction.remove(table, removed);
                        for (const { row, values } of changed) {
                            await transaction
                                .update(table)
                                .set(values)
                                .where(Key.match(table, row));
                        }
                    },
                    { constraints: "deferred" },
                );
            }
        }
    }

    /** Remove the apps of a file that have no code here, with their rows. */
    async #omitInstallations(
        difference: SpaceDifference,
        { requestedAt }: BackupRestore,
    ): Promise<BackupOmission[]> {
        // find those that the space does not run
        const { database } = this.#space;
        const listed = new Set((await difference.added()).map(({ id }) => id));
        const absent = (await this.#installations()).filter(
            ({ id, current }) => listed.has(id) && current === null,
        );
        if (absent.length === 0) {
            return [];
        }

        // leave a suspended one that has code
        const omissions = await difference.omissions(await difference.roots());
        const unserved = absent.filter(
            ({ packageId, status }) => status === "enabled" || omissions.has(packageId),
        );

        // fail with one that has code, as it may load later
        const waiting = unserved.find(({ packageId }) => !omissions.has(packageId));
        if (waiting !== undefined) {
            throw InstallationError.of(
                "BACKUP_BLOCKED",
                `cannot import the backup: app '${waiting.name}' did not load`,
            );
        }

        // delete the rows that came with each, and remove it as a person does
        const tables = await this.#tables();
        for (const { id, packageId } of unserved) {
            for (const table of tables.filter((each) => each[TABLE].package?.id === packageId)) {
                for await (const batch of batchesOf(difference.rows(table), BATCH_ROWS)) {
                    const keys = batch.flatMap(({ kind, row }) =>
                        kind === "added" ? [Key.of(table, row)] : [],
                    );
                    await database.transaction((transaction) => transaction.remove(table, keys), {
                        constraints: "deferred",
                    });
                }
            }
            const { table } = installation;
            await database.transaction(async (transaction) => {
                await transaction
                    .update(table)
                    .set({ deletedAt: requestedAt })
                    .where(eq(table.id, id));
            });
        }

        return [...omissions.values()];
    }

    /** Move the history of a file into the space, and count the events of kinds it lacks. */
    async #moveEvents(difference: SpaceDifference): Promise<BackupOmission[]> {
        // read the keys of the people in it, by the identifiers they have there
        const { blobs, database, events, machine } = this.#space;
        const { environment } = database.state;
        const { wanted } = difference;
        const keyring = new DatabasePersonalKeyring(database, machine.keyring, environment);
        const people = new Map(
            (await Array.fromAsync(DatabaseSnapshot.rows(blobs, wanted, personalKey, environment)))
                .flat()
                .map((row) => Table.completeRow(personalKey, row))
                .map((row) => [`${row.subject} ${row.id}`, row]),
        );
        const replace = (text: string) => difference.replace(text);
        const keyOf = async (subject: string, id: string) => {
            const key = people.get(`${subject} ${id}`);

            return key === undefined ? undefined : await keyring.open(key);
        };

        // move the segments, the latest first, as they may have an event several times
        const kinds = new Map(events.kinds.map((kind) => [kind.key, kind]));
        const pages = DatabaseSnapshot.rows(blobs, wanted, eventSegment, environment);
        const segments = (await Array.fromAsync(pages))
            .flat()
            .map((row) => Table.completeRow(eventSegment, row));
        const absent = new Map<string, number>();
        for (const segment of segments.toSorted((one, other) => other.flushedAt - one.flushedAt)) {
            const kind = kinds.get(segment.kind);
            if (kind === undefined) {
                absent.set(segment.kind, (absent.get(segment.kind) ?? 0) + segment.rows);
            } else {
                await events.move(kind, await events.segment(kind, segment), replace, keyOf);
            }
        }

        // move the events that no segment has yet
        const applied = new Map(
            (await this.#tables()).map((table) => [table[TABLE].sqlName, table]),
        );
        for (const kind of kinds.values()) {
            const table = applied.get(kind.table[TABLE].sqlName);
            if (table !== undefined) {
                for await (const page of DatabaseSnapshot.rows(blobs, wanted, table, environment)) {
                    const moved = page.map((row) => kind.event(row));
                    await events.move(kind, moved, replace, keyOf);
                }
            }
        }

        return [...absent].map(([kind, count]) => ({
            kind: "event",
            id: kind,
            title: kind,
            count,
        }));
    }

    /** Record the changed objects, without those whose history came with them. */
    async #recordHistory(
        store: ObjectStore,
        difference: SpaceDifference,
        { requestId, caller, requestedAt }: BackupRestore,
    ): Promise<void> {
        const written = await difference.database(await this.#tables());
        const recorded = written.map((_table, each) =>
            each.kind === "added" && difference.isHistoryAbsent ? undefined : each,
        );
        await TrackedHistory.recordDifference(store, recorded, {
            kind: "restore",
            requestId,
            caller,
            time: requestedAt,
            from: difference.position,
        });
    }
}

/** Read the digest of a backup's snapshot. */
function snapshotOf({ id, snapshot }: Backup): Digest {
    return present(snapshot, `the snapshot of '${id}'`);
}
