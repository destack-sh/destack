import { accessRelationship, accessRole, principal, TableMapping } from "@destack/access";
import { isNotNull, type Row, Table, TABLE } from "@destack/db";
import {
    DatabaseDifference,
    type DatabaseDifferenceOptions,
    DatabaseHandle,
    DatabaseSelection,
    type RowReference,
    DatabaseSnapshot,
    type RowDifference,
    SnapshotPage,
} from "@destack/db/database";
import { compareDatabase } from "@destack/db/inspect";
import { Failure } from "@destack/error";
import { eventSegment } from "@destack/event";
import {
    type BackupInstallation,
    build,
    databaseState,
    type ExportInstallation,
    type BackupOmission,
    installation,
    type ResourceDifference,
    type PersonCount,
    type SpaceSelection,
    type TypeDifference,
} from "@destack/installation/object";
import { MAIN_DATABASE } from "@destack/installation/declare";
import installationPackage from "@destack/installation/package";
import {
    AccessPresentation,
    branch,
    counter,
    InstallationSource,
    ObjectType,
    PackageDescription,
    StepDescription,
} from "@destack/object";
import { planAccess } from "@destack/object/inspect";
import type { PackageId } from "@destack/package";
import { type ChangeCount, ResourceId } from "@destack/resource";
import { Digest, type JsonObject, present, schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { InstallationTarget } from "../installation/target.ts";
import { ReleaseTypes } from "./database.ts";
import { SpaceExport } from "./export.ts";
import { BuildRow, InstallationRow } from "./install.ts";
import { IdentifierMap } from "./identifier.ts";
import { cascadingBlobs, presentable, SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The types of the principals that a field gives access to. */
const PRINCIPALS: ReadonlySet<unknown> = new Set(
    Object.values(principal).map(({ definition }) => definition.name),
);

/** The tables of an app that the database of a file has. */
interface AppliedState {
    /** The digest of the types. */
    readonly digest: Digest;
    /** The types with their tables. */
    readonly types: ReleaseTypes;
}

/** The count of no rows. */
const NO_ROWS: Readonly<Record<RowDifference["kind"], number>> = {
    added: 0,
    changed: 0,
    trashed: 0,
    deleted: 0,
};

/** The fields with the authors of an object, who have no access by them. */
const AUTHORS = new Set(["createdById", "updatedById", "deletedById"]);

/** How a restore writes a difference, and for whom. */
interface RestoreOptions {
    /** The snapshot whose restore the person undoes, null for none. */
    readonly undone: Digest | null;
    /** The person who restores, null to undo a restore that failed before anyone saw it. */
    readonly caller: Subject | null;
    /** When the person requested it, in Unix milliseconds. */
    readonly time: number;
}

/** What a difference lies between. */
export interface SpaceDifferenceOptions {
    /** The snapshot it starts from. */
    readonly base: Digest;
    /** The snapshot it ends with. */
    readonly wanted: Digest;
    /** The objects to compare, null for the whole space. */
    readonly selection: SpaceSelection | null;
    /** How a restore writes it, null to compare alone. */
    readonly restore: RestoreOptions | null;
}

/** A resource with other content in a snapshot. */
export interface SpaceResourceDifference {
    /** The resource. */
    readonly id: ResourceId;
    /** The digest of its content in the snapshot. */
    readonly snapshot: Digest;
    /** The digest of its present content, absent for a resource that the space lacks. */
    readonly base?: Digest;
}

/** The installations, resources and tables that a restore brought back to a space. */
interface Additions {
    /** The identifiers of the installations and resources, some from the trash. */
    readonly objects: ReadonlySet<unknown>;
    /** The SQL names of the tables. */
    readonly tables: readonly string[];
    /** The identifiers of the links that it left as they were. */
    readonly links: ReadonlySet<unknown>;
}

/** A field of a type that gives a principal access to its object. */
export class AccessField {
    /** The property with the identifier. */
    readonly #id: string;
    /** The properties with the rest of the subject, absent for a field of one type. */
    readonly #subject: Readonly<Record<string, string | undefined>> | undefined;
    /** Whether a person can be in it. */
    readonly #isPersonal: boolean;

    /** Describe a field by its properties. */
    private constructor(
        id: string,
        subject: Readonly<Record<string, string | undefined>> | undefined,
        isPersonal: boolean,
    ) {
        this.#id = id;
        this.#subject = subject;
        this.#isPersonal = isPersonal;
    }

    /** List the fields of a type that give a principal access to its objects. */
    static of(type: ObjectType): AccessField[] {
        const declared = type.policy.definition.relations;

        return Object.entries(type.mapping.relations).flatMap(
            ([name, { column, key, subject }]) => {
                // read the subjects that the relation accepts
                const relation = declared[name];
                const isOpen = relation?.open === true;
                const kinds = relation?.subjects ?? [];
                const isPrincipal =
                    isOpen || kinds.some((kind) => TableMapping.isPrincipalType(kind));
                const isPersonal =
                    isOpen || kinds.some((kind) => kind.type === principal.user.name);

                return key === undefined && isPrincipal
                    ? [new AccessField(column, subject, isPersonal)]
                    : [];
            },
        );
    }

    /** Read the principal in the field of a row, absent for none. */
    principal(row: Readonly<Record<string, unknown>>): string | undefined {
        // read the identifier of a principal
        const value = row[this.#id];
        const type = this.#subject?.["type"];
        const isPrincipal = type === undefined || PRINCIPALS.has(row[type]);

        return typeof value === "string" && isPrincipal ? value : undefined;
    }

    /** Write a person into the field, or clear it where no person can be. */
    replace({ [TABLE]: { columns } }: Table, person: Subject): Row {
        // write the person
        const id = this.#id;
        const properties = Object.entries(this.#subject ?? {}).flatMap(([part, property]) =>
            property === undefined ? [] : [[part, property] as const],
        );
        if (this.#isPersonal) {
            const parts: JsonObject = { ...person };
            const rest = properties.map(
                ([part, property]) => [property, parts[part] ?? null] as const,
            );

            return { [id]: person.id, ...Object.fromEntries(rest) };
        }

        // clear the field
        if (columns[id]?.definition.nullable !== true) {
            throw new TypeError(`field '${id}' is invalid: accepts no person and cannot be empty`);
        }

        return {
            [id]: null,
            ...Object.fromEntries(properties.map(([, property]) => [property, null])),
        };
    }

    /** The property with the identifier. */
    get id(): string {
        return this.#id;
    }
}

/** What separates two snapshots of a space: its rows, and the content of its resources. */
export class SpaceDifference {
    /** The space. */
    readonly #space: Space;
    /** What it lies between. */
    readonly options: SpaceDifferenceOptions;
    /** The snapshot it starts from. */
    readonly #base: SpaceSnapshot;
    /** The snapshot it ends with. */
    readonly #wanted: SpaceSnapshot;
    /** What the rows are compared with. */
    readonly #comparison: Omit<DatabaseDifferenceOptions, "selection">;
    /** The present identifiers by those of the snapshot. */
    readonly #identifiers: IdentifierMap;
    /** What a restore to undo added. */
    readonly #additions: Additions;
    /** Whether the space lacks the history of the snapshot. */
    readonly isHistoryAbsent: boolean;
    /** The keys of the types whose objects no restore writes. */
    readonly #unrestored: ReadonlySet<string | undefined>;
    /** The keys of the types whose present objects every restore leaves. */
    readonly #present: ReadonlySet<string>;
    /** The roles that the apps of the space manage, which the file of another space leaves. */
    readonly #managed: ReadonlySet<unknown>;

    /** Store what the rows are compared with. */
    private constructor(
        space: Space,
        options: SpaceDifferenceOptions,
        snapshots: { readonly base: SpaceSnapshot; readonly wanted: SpaceSnapshot },
        comparison: Omit<DatabaseDifferenceOptions, "selection">,
        identifiers: IdentifierMap,
        additions: Additions,
        managed: ReadonlySet<unknown>,
        isHistoryAbsent: boolean,
    ) {
        // set the space and the snapshots
        this.#space = space;
        this.options = options;
        this.#base = snapshots.base;
        this.#wanted = snapshots.wanted;
        this.#comparison = comparison;
        this.#identifiers = identifiers;
        this.#additions = additions;
        this.#managed = managed;
        this.isHistoryAbsent = isHistoryAbsent;
        const typesOf = (rules: readonly string[]) =>
            space.database.tables
                .filter((table) => rules.includes(table[TABLE].restore))
                .flatMap((table) => table[TABLE].tags?.names ?? []);
        this.#unrestored = new Set(typesOf(["none"]));
        this.#present = new Set(typesOf(["none", "missing"]));
    }

    /** Compare two snapshots, the wanted one with the identifiers that its objects have here. */
    static async of(space: Space, options: SpaceDifferenceOptions): Promise<SpaceDifference> {
        // read both
        const { blobs, database } = space;
        const snapshots = {
            base: await SpaceSnapshot.read(blobs, options.base),
            wanted: await SpaceSnapshot.read(blobs, options.wanted),
        };
        const base = await DatabaseSnapshot.read(blobs, snapshots.base.database);
        const wanted = await DatabaseSnapshot.read(blobs, snapshots.wanted.database);

        // map the identifiers of a file, and rewrite the rows with the present ones
        const identifiers = await IdentifierMap.of(space, snapshots.wanted, wanted);
        const { isMoved } = identifiers;
        const comparison = {
            base,
            snapshot: wanted,
            store: await blobs.reader([
                ...new Set(
                    [base, wanted].flatMap(({ tables }) =>
                        Object.values(tables).flatMap((pages) => pages.map(({ blob }) => blob)),
                    ),
                ),
            ]),
            rewrite: async (table: Table, row: Row) => identifiers.rewrite(table, row),
        };
        const { restore } = options;
        if (restore === null) {
            const stamp = { properties: stampedOf, write: (_table: Table, row: Row) => row };

            return new SpaceDifference(
                space,
                options,
                snapshots,
                { ...comparison, stamp },
                identifiers,
                { objects: new Set(), tables: [], links: new Set() },
                new Set(),
                false,
            );
        }

        // find what the space has anew, and what the restore to undo added
        const applied = await DatabaseHandle.applied(database);
        const roles = isMoved ? accessRole[TABLE].sqlName : undefined;
        const tables = applied.filter(
            (table) => isAppended(table) || table[TABLE].sqlName === roles,
        );
        await addAliases(space, tables, comparison, identifiers);
        const additions = await additionsOf(space, options, comparison);

        // find the roles that apps manage here
        const managed = isMoved
            ? await database
                  .select({ id: accessRole.id })
                  .from(accessRole)
                  .where(isNotNull(accessRole.managerInstallationId))
            : [];

        // compare over the empty tables of an app that a restore to undo added
        const isHistoryAbsent = isMoved || (await isHistoryAbsentIn(space, base, wanted));
        const { sequence } = await database.log.position();
        const empty = Object.fromEntries(additions.tables.map((name) => [name, []]));

        return new SpaceDifference(
            space,
            options,
            snapshots,
            {
                ...comparison,
                snapshot: { ...wanted, tables: { ...empty, ...wanted.tables } },
                stamp: stampOf(restore, isHistoryAbsent ? 0 : sequence + 1),
            },
            identifiers,
            additions,
            new Set(managed.map(({ id }) => id)),
            isHistoryAbsent,
        );
    }

    /** Report whether a table has the installations or resources of a space. */
    static isInstalled(this: void, table: Table): boolean {
        return table[TABLE].package?.id === installationPackage.id;
    }

    /** Read an installation of a file from its row, none for one in the trash. */
    static installation(row: Readonly<Record<string, unknown>>): ExportInstallation[] {
        const { id, name, source, deletedAt } = InstallationRow.parse(row);

        return deletedAt === null ? [{ id, name, code: SpaceDifference.codeOf(source) }] : [];
    }

    /** Find where the code of an installation in a file comes from. */
    static codeOf(source: InstallationSource): ExportInstallation["code"] {
        const isOwnBuild = source.kind === "build" || source.kind === "checkout";
        const isDistributed = InstallationSource.isDistribution(source);

        return isOwnBuild ? "file" : isDistributed ? "destack" : "release";
    }

    /** Whether the wanted snapshot is of a file. */
    get isFile(): boolean {
        return this.#wanted.ancestors !== null;
    }

    /** Whether the wanted snapshot is of another space. */
    get isMoved(): boolean {
        return this.#identifiers.isMoved;
    }

    /** Whether it undoes a restore, before which the space had what it lacks now. */
    get #isUndo(): boolean {
        const { restore } = this.options;

        return restore !== null && (restore.undone !== null || restore.caller === null);
    }

    /** The position of the log before the difference. */
    get position(): DatabaseSnapshot["position"] {
        return this.#comparison.base.position;
    }

    /** The object type of each table of the wanted snapshot, by the table's SQL name. */
    get types(): SpaceSnapshot["types"] {
        return this.#wanted.types;
    }

    /** The rows of the wanted snapshot, with the identifiers they have there. */
    get wanted(): DatabaseSnapshot {
        return this.#comparison.snapshot;
    }

    /** Write the present identifiers into a text of the wanted snapshot. */
    replace(text: string): string {
        return this.#identifiers.replace(text);
    }

    /** Compare some tables, as a restore writes them if there is one. */
    async database(tables: readonly Table[]): Promise<DatabaseDifference> {
        // compare the rows
        const compared = await DatabaseDifference.of(
            this.#space.database,
            tables.filter((table) => table[TABLE].restore !== "none"),
            { ...this.#comparison, selection: await this.#selection() },
        );
        const { restore } = this.options;
        if (restore === null) {
            return compared;
        }

        // leave out what a restore gives nobody back, and move what it deletes to the trash
        const { caller } = restore;
        const missing = await this.#missing(compared);
        const moved = await compared
            .map((table, each) => {
                const isMissing =
                    each.kind === "added" &&
                    cascadingBlobs(table, each.row).some((digest) => missing.has(digest));

                return isMissing || this.#isWithheld(table, each) ? undefined : each;
            })
            .trash((table, row) => {
                const isPresent = row["deletedAt"] === null;
                const trashed = isPresent ? { ...row, ...deletionOf(table, restore) } : row;

                return this.#isTrashed(table, row) ? trashed : undefined;
            });

        // follow the rule of each table, and delete the rest of what a failed restore added
        const returned = moved.map((table, each) => this.#trashAgain(table, each));
        const restricted = await returned.restrict({
            isHistoryAbsent: this.isHistoryAbsent && !this.isMoved,
            isDeleted: (table) => caller === null && !SpaceDifference.isInstalled(table),
        });

        // write each row
        return restricted.map((table, each) => {
            // refuse a value of a file that is not encrypted
            if (this.isFile && each.kind !== "deleted") {
                SpaceExport.requireEncrypted(this.#space, table, each.row);
            }

            // deploy an installation that comes back again
            const isInstallation =
                each.kind === "added" && table[TABLE].sqlName === installation.table[TABLE].sqlName;

            return isInstallation
                ? {
                      ...each,
                      row: {
                          ...each.row,
                          deployedId: null,
                          currentId: null,
                          inputs: null,
                          waits: null,
                          ...(this.isFile && caller !== null
                              ? authorOf(table, "submittedBy", caller)
                              : {}),
                      },
                  }
                : each;
        });
    }

    /** Read the rows of a table that separate the snapshots, whatever a restore writes. */
    async *rows(table: Table): AsyncGenerator<RowDifference> {
        const { database } = this.#space;
        const difference = await DatabaseDifference.of(database, [table], this.#comparison);
        yield* difference.rows(table);
    }

    /** List the resources with other content, none for selected objects. */
    resources(): SpaceResourceDifference[] {
        // compare the content of each with that of the present one
        const current = new Map(
            this.#base.resources.map((each) => [each.resource.id, each.snapshot]),
        );

        return (this.options.selection === null ? this.#wanted.resources : []).flatMap(
            ({ resource, snapshot }) => {
                const id = ResourceId.parse(this.replace(resource.id));
                const base = current.get(id);

                return base === snapshot
                    ? []
                    : [{ id, snapshot, ...(base === undefined ? {} : { base }) }];
            },
        );
    }

    /** Count what a restore changes in each resource, as its content now is no snapshot yet. */
    async compareResources(copiedAt: number): Promise<ResourceDifference[]> {
        // find the present resources, and the providers of the missing ones
        const { blobs } = this.#space;
        const current = new Map(
            (await this.#space.resources()).map((each) => [each.reference.id, each]),
        );
        const providers = this.#space.resourceProviders();
        const wanted = this.options.selection === null ? this.#wanted.resources : [];

        // count those whose content changed since the copy
        const differences: ResourceDifference[] = [];
        for (const { resource, name, mark, snapshot } of wanted) {
            const id = this.replace(resource.id);
            const resident = current.get(id);
            const { snapshotter = providers.snapshotter(resource.type) } = resident ?? {};
            const isSame =
                resident !== undefined &&
                (await snapshotter.mark(resident.record, resident.states)) === mark;
            if (isSame) {
                continue;
            }

            const counts = await snapshotter.compare(resident, snapshot, blobs, {
                copiedAt,
                rename: (text) => this.replace(text),
            });
            if (counts.added + counts.changed + counts.deleted > 0) {
                differences.push({ type: resource.type, id, name, ...counts });
            }
        }

        return differences;
    }

    /** Count the objects that people see by type, all other rows, and who gets access. */
    async count(
        objects: readonly ObjectType[],
        caller: Subject | null,
    ): Promise<{
        readonly types: TypeDifference[];
        readonly other: ChangeCount;
        readonly people: PersonCount[];
    }> {
        // compare the tables of the apps that the space has
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const difference = await this.database(await DatabaseHandle.applied(database));
        const { base, snapshot } = this.#comparison;
        const { restore, selection } = this.options;

        // count the rows of a table, all of them for one that a snapshot lacks
        const counts: TypeDifference[] = [];
        const every = { ...this.#base.types, ...this.#wanted.types };
        const seen = new Set(presentable(Object.values(every), objects, this.#space));
        const types = Object.fromEntries(
            Object.entries(every).filter(([, type]) => seen.has(type)),
        );
        const people = new Map<string, number>();
        const countPeople =
            caller === null ? undefined : await this.#countPeople(objects, caller, people);
        const managed = new Map<string, Record<RowDifference["kind"], number>>();
        const observe = (table: Table, each: RowDifference) => {
            countPeople?.(table, each);
            if ((each.row["managerInstallationId"] ?? null) !== null) {
                const { sqlName } = table[TABLE];
                const known = managed.get(sqlName) ?? NO_ROWS;
                managed.set(sqlName, { ...known, [each.kind]: known[each.kind] + 1 });
            }
        };
        const written = await difference.counts(
            (table) => table[TABLE].sqlName in types,
            parentsOf([...difference.tables.values()], types),
            observe,
        );
        for (const [name, type] of Object.entries(types)) {
            const table = difference.tables.get(name);
            const isAdded = base.tables[name] === undefined && selection === null;
            const isDeleted = snapshot.tables[name] === undefined && restore === null;
            const countOf = async (rows: DatabaseSnapshot) =>
                await DatabaseSnapshot.count(blobs, rows, environment, name);
            const count =
                table === undefined
                    ? {
                          added: isAdded ? await countOf(snapshot) : 0,
                          changed: 0,
                          trashed: 0,
                          deleted: isDeleted ? await countOf(base) : 0,
                      }
                    : subtract(
                          present(written.get(name), `the count of '${name}'`),
                          managed.get(name),
                      );
            if (Object.values(count).some((total) => total > 0)) {
                counts.push({ ...type, ...count });
            }
        }

        // add up the rows that belong to no such object, and the objects that apps manage
        const rest = [...written].flatMap(([name, count]) =>
            name in types ? (managed.get(name) ?? []) : [count],
        );

        return {
            types: counts,
            other: sumOf(rest),
            people: [...people].map(([id, total]) => ({ id, count: total })),
        };
    }

    /** List the installations that a file adds by name, without those in its trash. */
    async added(): Promise<InstallationRow[]> {
        const listed: InstallationRow[] = [];
        for await (const { kind, row } of this.rows(installation.table)) {
            const installed = InstallationRow.parse(row);
            listed.push(...(kind === "added" && installed.deletedAt === null ? [installed] : []));
        }

        return listed.toSorted((one, other) => one.name.localeCompare(other.name, "en"));
    }

    /** Describe the apps that a file adds with their access, but for those that it leaves out. */
    async installations(
        objects: readonly ObjectType[],
        omissions: ReadonlyMap<string, BackupOmission>,
    ): Promise<BackupInstallation[]> {
        // read the apps and the builds once
        const rows = await this.added();
        const added = rows.filter(({ packageId }) => !omissions.has(packageId));
        const builds = await this.#builds();

        return await Promise.all(
            added.map(async (row) => ({
                id: row.id,
                name: row.name,
                code: SpaceDifference.codeOf(row.source),
                trust: row.trust,
                access: await this.#access(row, builds, objects),
            })),
        );
    }

    /** Describe what an app requests on its first deploy, as an approver of an update reads it. */
    async #access(
        row: InstallationRow,
        builds: ReadonlyMap<string, BuildRow>,
        objects: readonly ObjectType[],
    ): Promise<AccessPresentation[]> {
        // read the declaration of the package
        const { packageId } = row;
        const image = present(await this.#image(row, builds), `the image of '${row.name}'`);
        const own = await this.#space.builds.rootOf(image);
        const reader = own ?? (await this.#space.root(packageId, image));
        const described = await PackageDescription.of(reader);
        const description = present(described, `the description of '${row.name}'`);

        // describe each step that a person approves
        const { steps } = planAccess(description, packageId);
        const requested = steps.filter(({ risk }) => risk === "privileged");

        return AccessPresentation.merge(
            requested.map((step) =>
                StepDescription.access(step, (type) => ObjectType.find(objects, { type })),
            ),
        );
    }

    /** Read the builds of the file by their identifiers. */
    async #builds(): Promise<ReadonlyMap<string, BuildRow>> {
        // read every page
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const pages = DatabaseSnapshot.rows(blobs, this.wanted, build.table, environment);
        const rows = (await Array.fromAsync(pages)).flat().map((row) => BuildRow.parse(row));

        return new Map(rows.map((row) => [this.replace(row.id), row]));
    }

    /** Find the image that an app of a file runs here, none without code. */
    async #image(
        { packageId, source }: InstallationRow,
        builds: ReadonlyMap<string, BuildRow>,
    ): Promise<Digest | undefined> {
        // read the release
        const { machine } = this.#space;
        if (source.kind === "distribution") {
            return machine.distribution.release(packageId)?.image;
        } else if (source.kind !== "build" && source.kind !== "checkout") {
            return (await machine.cache.release(packageId, source))?.image;
        }

        // read the build of the file
        const built = source.kind === "build" ? builds.get(source.build) : undefined;
        const image = built?.image ?? undefined;
        if (image === undefined) {
            return undefined;
        }
        const isStored = (await this.#space.builds.rootOf(image)) !== undefined;

        return isStored || (await this.#space.isLoadable(image)) ? image : undefined;
    }

    /** Find the apps that a file adds without code here, or whose code refuses its tables. */
    async omissions(): Promise<ReadonlyMap<string, BackupOmission>> {
        // read each app that the file adds
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const omissions = new Map<string, BackupOmission>();
        const builds = await this.#builds();
        const states = await this.#states();
        const added = await Promise.all(
            (await this.added()).map(async (row) => {
                const image = await this.#image(row, builds);
                const isReadable =
                    image !== undefined && (await this.#isReadable(row.packageId, image, states));

                return { ...row, image, isReadable };
            }),
        );
        for (const { id, name, packageId, image, isReadable } of added) {
            // skip one whose code reads its tables
            if (isReadable) {
                continue;
            }

            // count its objects in the file
            const types = Object.entries(this.types).filter(
                ([, type]) => type.packageId === packageId,
            );
            const counts = await Promise.all(
                types.map(
                    async ([table]) =>
                        await DatabaseSnapshot.count(blobs, this.wanted, environment, table),
                ),
            );
            const count = counts.reduce((total, each) => total + each, 0);
            const kind = image === undefined ? "installation" : "release";
            omissions.set(packageId, { kind, id, title: name, count });
        }

        return new Map(
            [...omissions].toSorted(([, one], [, other]) =>
                one.title.localeCompare(other.title, "en"),
            ),
        );
    }

    /** Read the applied tables of each app in the file by package. */
    async #states(): Promise<ReadonlyMap<PackageId, readonly AppliedState[]>> {
        // read the states that the database has
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const pages = DatabaseSnapshot.rows(blobs, this.wanted, databaseState.table, environment);
        const rows = (await Array.fromAsync(pages)).flat();
        const applied = rows.filter(({ status }) => status === "applied");
        const states = await Promise.all(
            applied.map(async ({ phase, state }) => {
                const digest = Digest.parse(state);

                return { digest, phase, types: await blobs.readJson(digest, ReleaseTypes) };
            }),
        );

        // leave the states that an update replaces, unless an app has no other
        const byPackage = Map.groupBy(states, ({ types }) => types.packageId);

        return new Map(
            [...byPackage].map(([packageId, each]) => {
                const active = each.filter(({ phase }) => phase === "active");

                return [packageId, active.length === 0 ? each : active];
            }),
        );
    }

    /** Report whether an image changes the tables of its app in the file without deleting data. */
    async #isReadable(
        packageId: PackageId,
        image: Digest,
        states: ReadonlyMap<PackageId, readonly AppliedState[]>,
    ): Promise<boolean> {
        // read the tables of the image, once the space has it
        const { blobs, machine } = this.#space;
        if ((await this.#space.builds.rootOf(image)) === undefined) {
            await this.#space.pull(packageId, image);
        }
        const described = await InstallationTarget.describe(image, { space: this.#space, blobs });
        const next = described.states[MAIN_DATABASE];

        // accept the same tables
        const others = (states.get(packageId) ?? []).filter(({ digest }) => digest !== next);
        if (next === undefined || others.length === 0) {
            return true;
        }

        // plan the change of each state as an update does
        const describe = (types: ReleaseTypes) => ({
            description: {
                name: MAIN_DATABASE,
                spec: { replicated: [] },
                ...machine.schema.describe(types),
            },
            symbol: { package: installationPackage },
        });
        const wanted = describe(await blobs.readJson(next, ReleaseTypes));
        try {
            const plans = others.map(({ types }) => compareDatabase(describe(types), wanted));

            return plans.every(({ steps }) => steps.every(({ risk }) => risk !== "destructive"));
        } catch (error) {
            if (!Failure.isRefusal(error)) {
                throw error;
            }

            return false;
        }
    }

    /** Count the principals that get access into a map, by unserved types and then by each row. */
    async #countPeople(
        objects: readonly ObjectType[],
        caller: Subject,
        people: Map<string, number>,
    ): Promise<(table: Table, difference: RowDifference) => void> {
        // count an object once for each, without those that the import gives to its caller
        const members = await this.members();
        const own = await this.#own();
        const count = (ids: readonly (string | undefined)[]) => {
            for (const id of new Set(ids)) {
                const isOther = id !== undefined && id !== caller.id && !own.has(id);
                if (isOther && (!this.isMoved || members.has(id))) {
                    people.set(id, (people.get(id) ?? 0) + 1);
                }
            }
        };

        // read every field with a principal of the types that no app serves yet
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const served = new Set(objects.map(({ table }) => table[TABLE].sqlName));
        const unserved = Object.keys(this.#wanted.types).filter((each) => !served.has(each));
        for (const name of this.options.selection === null ? unserved : []) {
            for (const page of this.wanted.tables[name] ?? []) {
                for (const row of await SnapshotPage.encoded(blobs, page, environment)) {
                    count(principalsOf(row).map((id) => this.replace(id)));
                }
            }
        }

        // read the fields with access of the other types
        const fields = new Map(
            objects.map((type) => [type.table[TABLE].sqlName, AccessField.of(type)]),
        );

        return (table, each) => {
            if (each.kind === "added" || each.kind === "changed") {
                const { sqlName } = table[TABLE];
                const accesses = fields.get(sqlName) ?? [];
                const base = each.kind === "changed" ? each.base : undefined;
                const named = new Set(accesses.map((field) => base && field.principal(base)));
                const wanted = accesses.map((field) => field.principal(each.row));
                count(wanted.filter((id) => !named.has(id)));
            }
        };
    }

    /** Read who has access in the space today, with the space and its installations. */
    async members(): Promise<ReadonlySet<string>> {
        const rows = await this.#space.database
            .select({ id: accessRelationship.subjectId })
            .from(accessRelationship)
            .groupBy(accessRelationship.subjectId);

        return new Set(rows.map(({ id }) => id)).union(await this.#own());
    }

    /** Read the identifiers of the space and its installations. */
    async #own(): Promise<ReadonlySet<string>> {
        // read the present installations and those of the file
        const { table } = installation;
        const rows = await this.#space.database.select({ id: table.id }).from(table);
        const brought = (await this.added()).map(({ id }) => id);

        return new Set([this.#space.id, ...rows.map(({ id }) => id), ...brought]);
    }

    /** Select the rows to compare, absent for all. */
    async #selection(): Promise<DatabaseSelection | undefined> {
        // take the objects that the snapshot was cut to, unless a person selected some
        const selection = this.options.selection ?? this.#wanted.selection;
        if (selection === null) {
            return undefined;
        }

        // select over every table, whichever of them a step writes
        const { database } = this.#space;
        const tables = await DatabaseHandle.applied(database);

        return await DatabaseSelection.of(database, tables, {
            ...this.#comparison,
            roots: SpaceSnapshot.conditions(this.#wanted.types, tables, selection),
        });
    }

    /** Report whether a restore moves a deleted row to the trash. */
    #isTrashed(table: Table, row: Row): boolean {
        // return the installations and resources that the restore to undo brought back
        const { columns, restore: rule, sqlName } = table[TABLE];
        if (rule === "missing") {
            return this.#isReturned(table, row);
        }

        // delete an object with its app, or as nobody has seen it
        const isObject = rule === "all" && columns["deletedAt"] !== undefined;

        return (
            isObject &&
            this.options.restore?.caller !== null &&
            !this.#additions.tables.includes(sqlName)
        );
    }

    /** Report whether the restore to undo brought back an installation or a resource. */
    #isReturned(table: Table, row: Row): boolean {
        return (
            isControlled(table) &&
            isAppended(table) &&
            (this.options.restore?.caller === null || this.#additions.objects.has(row["id"]))
        );
    }

    /** Move an installation or resource to the trash again if the restore to undo returned it. */
    #trashAgain(table: Table, each: RowDifference): RowDifference {
        // leave any other row
        if (each.kind !== "changed" || !this.#isReturned(table, each.row)) {
            return each;
        }

        // write when it was deleted before
        const { base, row } = each;
        const { deletedAt = null } = row;

        return base["deletedAt"] === null && deletedAt !== null
            ? { kind: "trashed", row: { ...base, deletedAt }, base }
            : each;
    }

    /** List the blobs that the space lacks, of those that added rows are deleted with. */
    async #missing(difference: DatabaseDifference): Promise<ReadonlySet<Digest>> {
        const digests = new Set<Digest>();
        for (const table of difference.tables.values()) {
            const isCascading = table[TABLE].entries.some(
                ([, { definition }]) => definition.blob?.onDelete === "cascade",
            );
            for await (const { kind, row } of isCascading ? difference.rows(table) : []) {
                if (kind === "added") {
                    cascadingBlobs(table, row).forEach((digest) => digests.add(digest));
                }
            }
        }

        return new Set(await this.#space.blobs.missing([...digests]));
    }

    /** Report whether a restore leaves a row out, whatever its table's rule is. */
    #isWithheld(table: Table, { kind, row }: RowDifference): boolean {
        // leave the place of the space
        const { restore: rule, sqlName } = table[TABLE];
        if (sqlName === Scope.table[TABLE].sqlName && row["scope"] === this.#space.id) {
            return true;
        }
        // leave what belongs to an object that no restore writes, such as a backup, or counts them
        else if (
            this.#unrestored.has(
                sqlName === counter[TABLE].sqlName ? countedOf(row) : parentOf(row),
            )
        ) {
            return true;
        }
        // leave a role with its permissions as the app here manages it
        else if (this.#managed.has(row["id"]) || this.#managed.has(row["roleId"])) {
            return true;
        }
        // delete no scope of a present object, and nothing where a person could not read all
        else if (kind === "deleted") {
            const isScope = sqlName === Scope.table[TABLE].sqlName;

            return this.#wanted.omitted > 0 || (isScope && this.#present.has(countedOf(row)));
        }
        // leave out a link that its owner may have withdrawn since, and access that an app grants
        else if (sqlName === accessRelationship[TABLE].sqlName) {
            const isWithdrawn = !this.#isUndo || this.#additions.links.has(row["id"]);

            return (
                (row["linkDigest"] !== null && isWithdrawn) ||
                (row["managerInstallationId"] !== null && !this.#isUndo)
            );
        }

        // leave out a file's rows of a table that its app declares to stay in a space
        return this.isFile && rule === "owned";
    }
}

/** Subtract a count of rows from another one. */
function subtract<Count extends Readonly<Record<RowDifference["kind"], number>>>(
    count: Count,
    { added, changed, trashed, deleted }: typeof NO_ROWS = NO_ROWS,
): Count {
    return {
        ...count,
        added: count.added - added,
        changed: count.changed - changed,
        trashed: count.trashed - trashed,
        deleted: count.deleted - deleted,
    };
}

/** List the principals that a row of an unknown type names in any field, but not its authors. */
export function principalsOf(row: JsonObject): string[] {
    return Object.entries(row).flatMap(([key, value]) => {
        // read a reference by the type beside it, or by the one of its identifier
        if (typeof value !== "string" || !key.endsWith("Id") || AUTHORS.has(key)) {
            return [];
        }
        const type = row[key.replace(/Id$/u, "Type")] ?? IdentifierMap.type(value);

        return PRINCIPALS.has(type) ? [value] : [];
    });
}

/** List the properties of a table by which records and controllers count and date changes. */
function stampedOf(table: Table): readonly string[] {
    // find the columns of a record
    const { columns } = table[TABLE];
    const isRecord = ["revision", "updatedAt"].every((each) => Object.hasOwn(columns, each));

    return [
        ...(isRecord ? ["revision", "updatedAt", ...authorColumns(table, "updatedBy").keys()] : []),
        ...(isControlled(table) ? ["generation", "conditions"] : []),
        ...(table[TABLE].sqlName === branch.table[TABLE].sqlName ? ["built"] : []),
    ];
}

/** Report whether controllers reconcile the rows of a table. */
function isControlled(table: Table): boolean {
    const { columns } = table[TABLE];

    return ["generation", "conditions", "released"].every((each) => Object.hasOwn(columns, each));
}

/** Report whether a restore adds the installations or resources of a table that a space lacks. */
function isAppended(table: Table): boolean {
    const isObject = SpaceDifference.isInstalled(table) || isControlled(table);

    return isObject && table[TABLE].restore === "missing";
}

/** Map the installations, resources and roles of a snapshot that the space has anew. */
async function addAliases(
    { database }: Space,
    tables: readonly Table[],
    comparison: Omit<DatabaseDifferenceOptions, "selection">,
    identifiers: IdentifierMap,
): Promise<void> {
    // compare again after each find, as a resource is known by its installation
    for (;;) {
        const difference = await DatabaseDifference.of(database, tables, comparison);
        const matches = await Promise.all(
            [...difference.tables.values()].map((table) => difference.matches(table)),
        );
        const found = matches
            .flat()
            .flatMap(([{ id }, { id: other }]) =>
                typeof id === "string" && typeof other === "string" && id !== other
                    ? [[id, other] as const]
                    : [],
            );
        if (found.length === 0) {
            return;
        }

        // map what maps to an identifier found now to the present one too
        for (const [id, other] of found) {
            identifiers.set(id, other);
        }
    }
}

/** List what the restore to undo brought back to a space, which undoing it removes. */
async function additionsOf(
    space: Space,
    { wanted, restore }: SpaceDifferenceOptions,
    { base, snapshot }: Pick<DatabaseDifferenceOptions, "base" | "snapshot">,
): Promise<Additions> {
    // list the tables that a failed restore added, and none without one to undo
    const addedTo = (rows: DatabaseSnapshot) =>
        Object.keys(rows.tables).filter((name) => !Object.hasOwn(snapshot.tables, name));
    const objects = new Set<unknown>();
    if (restore === null || restore.undone === null) {
        const tables = restore?.caller === null ? addedTo(base) : [];

        return { objects, tables, links: new Set() };
    }

    // compare the snapshot that it restored with the one before it
    const restored = await SpaceDifference.of(space, {
        base: wanted,
        wanted: restore.undone,
        selection: null,
        restore: null,
    });
    for (const table of await DatabaseHandle.applied(space.database)) {
        if (!isAppended(table) || !isControlled(table)) {
            continue;
        }
        for await (const each of restored.rows(table)) {
            const isReturned =
                each.kind === "changed" &&
                each.base["deletedAt"] !== null &&
                each.row["deletedAt"] === null;
            if (each.kind === "added" || isReturned) {
                objects.add(each.row["id"]);
            }
        }
    }

    // list the links of the restored snapshot, of which it deleted none
    const { blobs, database } = space;
    const { environment } = database.state;
    const links = new Set<unknown>();
    for await (const rows of DatabaseSnapshot.rows(
        blobs,
        restored.wanted,
        accessRelationship,
        environment,
    )) {
        rows.filter((row) => row["linkDigest"] !== null).forEach((row) => links.add(row["id"]));
    }

    return { objects, tables: addedTo(restored.wanted), links };
}

/** Write when and by whom a restore moves a row to the trash. */
function deletionOf(table: Table, { caller, time }: RestoreOptions): Row {
    return {
        ...(caller === null ? {} : authorOf(table, "deletedBy", caller)),
        deletedAt: time,
    };
}

/** List the columns that a described table has for a subject by its parts, none in some tables. */
function authorColumns({ [TABLE]: { columns } }: Table, name: string): Map<string, string> {
    const parts = Object.keys(Subject.shape).map(
        (part) => [`${name}${part.slice(0, 1).toUpperCase()}${part.slice(1)}`, part] as const,
    );

    return new Map(parts.filter(([property]) => Object.hasOwn(columns, property)));
}

/** Write a person into the columns that a described table has for one, clearing the other parts. */
function authorOf(table: Table, name: string, person: Subject): Row {
    const values = new Map<string, string>(Object.entries(person));

    return Object.fromEntries(
        [...authorColumns(table, name)].map(([property, part]) => [
            property,
            values.get(part) ?? null,
        ]),
    );
}

/** Count and date the rows that a restore writes after those that the space has or had. */
function stampOf(
    { caller, time }: RestoreOptions,
    advance: number,
): DatabaseDifferenceOptions["stamp"] {
    return {
        properties: stampedOf,
        write: (table, row, other) => {
            // count on from the present row, or past every number that the lost one had
            const { columns } = table[TABLE];
            const count = (property: string) =>
                columns[property] === undefined
                    ? {}
                    : {
                          [property]:
                              other === undefined
                                  ? Number(row[property]) + advance
                                  : Number(other[property]) + 1,
                      };
            const stamped = new Set(stampedOf(table));
            const isDated = stamped.has("updatedAt") && other !== undefined;

            return {
                ...row,
                ...(stamped.has("revision") ? count("revision") : {}),
                ...(isDated && caller !== null
                    ? { updatedAt: time, ...authorOf(table, "updatedBy", caller) }
                    : {}),
                // let the controllers decide again
                ...(stamped.has("generation")
                    ? { ...count("generation"), conditions: other?.["conditions"] ?? {} }
                    : {}),
                // let a branch build its rows again
                ...(stamped.has("built") ? { built: null } : {}),
            };
        },
    };
}

/** Report whether a space has no history as old as that of a backup, so it never had that one. */
async function isHistoryAbsentIn(
    { blobs, database }: Space,
    base: DatabaseSnapshot,
    snapshot: DatabaseSnapshot,
): Promise<boolean> {
    // read the segments of both, whose times stay when small ones become a large one
    const { environment } = database.state;
    const segmentsOf = async (each: DatabaseSnapshot) => {
        const pages = DatabaseSnapshot.rows(blobs, each, eventSegment, environment);

        return (await Array.fromAsync(pages))
            .flat()
            .map((row) => Table.completeRow(eventSegment, row));
    };
    const current = await segmentsOf(base);
    const wanted = await segmentsOf(snapshot);

    // require only newer history here, and some there that no retention has deleted
    const latest = wanted.reduce((last, { to }) => Math.max(last, to), 0);
    const now = environment.clock.now();

    return (
        wanted.some(({ expiresAt }) => expiresAt > now) &&
        current.every(({ from }) => from > latest)
    );
}

/** Add up some counts, one in the trash as deleted. */
function sumOf(counts: readonly (ChangeCount & { readonly trashed: number })[]): ChangeCount {
    const total = { added: 0, changed: 0, deleted: 0 };
    for (const { added, changed, trashed, deleted } of counts) {
        total.added += added;
        total.changed += changed;
        total.deleted += trashed + deleted;
    }

    return total;
}

/** Read the key of the type whose numbers a row counts. */
function countedOf(row: Row): string {
    const { packageId, type } = row;

    return [packageId, type].map((each) => schema.string().parse(each)).join(":");
}

/** Read the key of the type that a row hangs on, absent for a row without a parent. */
function parentOf(row: Row): string | undefined {
    const { parentPackageId, parentType } = row;

    return typeof parentPackageId === "string" && typeof parentType === "string"
        ? `${parentPackageId}:${parentType}`
        : undefined;
}

/** List the references of the rows that hang on an object of some types. */
function parentsOf(tables: readonly Table[], types: SpaceSnapshot["types"]): RowReference[] {
    // find the tables whose rows name their parent
    const sources = tables.filter(({ [TABLE]: { columns } }) =>
        ["parentPackageId", "parentType", "parentId"].every((each) => Object.hasOwn(columns, each)),
    );

    // reference each type by them
    return sources.flatMap(({ [TABLE]: { sqlName: source } }) =>
        Object.entries(types).map(([table, { packageId, type }]) => ({
            table,
            source,
            keys: [{ column: "parent_id", references: "id" }],
            where: [
                { column: "parent_package_id", value: packageId },
                { column: "parent_type", value: type },
            ],
            onDelete: "cascade" as const,
        })),
    );
}
