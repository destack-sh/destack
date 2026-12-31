import {
    type AccessContext,
    type AccessExpression,
    accessRelationship,
    accessRole,
    principal,
    TableMapping,
} from "@destack/access";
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
    BackupInstallation,
    BackupType,
    build,
    databaseState,
    type ExportInstallation,
    type BackupOmission,
    installation,
    type ObjectDifference,
    type ResourceDifference,
    type BackupComparison,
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
    ObjectDescription,
    ObjectType,
    ObjectTypePool,
    PackageDescription,
    StepDescription,
} from "@destack/object";
import { planAccess } from "@destack/object/inspect";
import type { PackageId } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { packageObject } from "@destack/registry/object";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { type ChangeCount, type ContentStore, ResourceId } from "@destack/resource";
import { Digest, type Identifier, type JsonObject, present, schema } from "@destack/schema";
import { ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { InstallationTarget } from "../installation/target.ts";
import { isReturned, ObjectChangeList } from "./change.ts";
import { ReleaseTypes } from "./database.ts";
import { SpaceExport } from "./export.ts";
import { BuildRow, InstallationRow } from "./installation.ts";
import { IdentifierMap } from "./identifier.ts";
import { cascadingBlobs, presentable, SpaceSnapshot, type SnapshotSource } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The types of the principals that a field gives access to. */
const PRINCIPALS: ReadonlySet<unknown> = new Set(
    Object.values(principal).map(({ definition }) => definition.name),
);

/** The tables of an app that the database of a file has. */
interface PackageState {
    /** The digest of the types. */
    readonly digest: Digest;
    /** The types with their tables. */
    readonly types: ReleaseTypes;
}

/** An installation that a file adds, with its code. */
export interface InstallationRoot {
    /** Its row. */
    readonly row: InstallationRow;
    /** Its image and the root build of it, absent without code here. */
    readonly code: { readonly image: Digest; readonly reader: BuildReader } | undefined;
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

/** The rules that a row or a request meets, without access by another object. */
const ROW_RULES: ReadonlySet<AccessExpression["kind"]> = new Set([
    "relation",
    "resource",
    "context",
]);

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
    readonly base: SnapshotSource;
    /** The snapshot it ends with. */
    readonly wanted: SnapshotSource;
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

/**
 * What an import does with another person in a field with access.
 *
 * It deletes a row that is one of each person's own, such as a favorite, and clears an optional
 * field.
 * It replaces a person who gets access by the field alone, and changes no others, such as authors.
 */
type AccessReplacement = "delete" | "clear" | "replace" | "none";

/** A field of a type that gives a principal access to its object. */
export class AccessField {
    /** The property with the identifier. */
    readonly #id: string;
    /** The properties with the rest of the subject, absent for a field of one type. */
    readonly #subject: Readonly<Record<string, string | undefined>> | undefined;
    /** Whether a person can be in it. */
    readonly #isPersonal: boolean;
    /** What an import does with another person in it. */
    readonly replacement: AccessReplacement;

    /** Describe a field by its properties. */
    private constructor(
        id: string,
        subject: Readonly<Record<string, string | undefined>> | undefined,
        isPersonal: boolean,
        replacement: AccessReplacement,
    ) {
        // store its columns and its decision
        this.#id = id;
        this.#subject = subject;
        this.#isPersonal = isPersonal;
        this.replacement = replacement;
    }

    /** List the fields of a type that give a principal access to its objects. */
    static of(type: ObjectType): AccessField[] {
        const { relations: declared, permissions } = type.policy.definition;
        const { columns, uniqueKeys } = type.table[TABLE];

        return Object.entries(type.mapping.relations).flatMap(
            ([name, { column, key, subject }]) => {
                // read the subjects that the relation accepts
                const relation = declared[name];
                const isOpen = relation?.open === true;
                const kinds = relation?.subjects ?? [];
                const isPrincipal =
                    isOpen || kinds.some((kind) => TableMapping.isPrincipalType(kind));
                if (key !== undefined || !isPrincipal) {
                    return [];
                }

                // decide on a person by its key, its column and its permissions
                const isOwn = uniqueKeys.some((unique) => unique.columns.includes(column));
                const isOptional = columns[column]?.definition.nullable === true;
                const isGranting = Object.values(permissions).some((expression) =>
                    AccessField.#isGranting(expression, name, permissions),
                );
                const other = isGranting ? "replace" : "none";
                const replacement = isOwn ? "delete" : isOptional ? "clear" : other;

                // report whether it accepts people
                const isPersonal =
                    isOpen || kinds.some((kind) => kind.type === principal.user.name);

                return [new AccessField(column, subject, isPersonal, replacement)];
            },
        );
    }

    /** Report whether a relation can meet a rule without access by another object. */
    static #isGranting(
        expression: AccessExpression,
        name: string,
        permissions: Readonly<Record<string, AccessExpression>>,
    ): boolean {
        const isGranting = (each: AccessExpression) =>
            AccessField.#isGranting(each, name, permissions);
        if (expression.kind === "relation") {
            return expression.name === name;
        } else if (expression.kind === "permission") {
            const named = permissions[expression.name];

            return named !== undefined && isGranting(named);
        } else if (expression.kind === "union") {
            return expression.expressions.some(isGranting);
        } else if (expression.kind === "intersection") {
            const { expressions } = expression;
            const isMet = (each: AccessExpression) => ROW_RULES.has(each.kind) || isGranting(each);

            return expressions.some(isGranting) && expressions.every(isMet);
        } else {
            return expression.kind === "exclusion" && isGranting(expression.include);
        }
    }

    /** Read the principal in the field of a row, absent for none. */
    principal(row: Readonly<Record<string, unknown>>): string | undefined {
        // read the identifier of a principal
        const value = row[this.#id];
        const type = this.#subject?.["type"];
        const isPrincipal = type === undefined || PRINCIPALS.has(row[type]);

        return typeof value === "string" && isPrincipal ? value : undefined;
    }

    /** Write a person into the field, or clear it. */
    replace(person: Subject | null): Row {
        // refuse a person in a field for others, such as agents
        if (person !== null && !this.#isPersonal) {
            throw new TypeError(`field '${this.#id}' is invalid: accepts no person`);
        }

        // write each column of the subject
        const parts: JsonObject = { ...person };
        const rest = Object.entries(this.#subject ?? {}).flatMap(([part, property]) =>
            property === undefined ? [] : [[property, parts[part] ?? null] as const],
        );

        return { [this.#id]: person?.id ?? null, ...Object.fromEntries(rest) };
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
        tables: readonly Table[],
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
            tables
                .filter((table) => rules.includes(table[TABLE].restore))
                .flatMap((table) => table[TABLE].tags?.names ?? []);
        this.#unrestored = new Set(typesOf(["none"]));
        this.#present = new Set(typesOf(["none", "missing"]));
    }

    /** Compare two snapshots, the wanted one with the identifiers that its objects have here. */
    static async of(space: Space, options: SpaceDifferenceOptions): Promise<SpaceDifference> {
        // read both snapshots from their own stores
        const { database } = space;
        const snapshots = {
            base: await SpaceSnapshot.read(options.base.store, options.base.digest),
            wanted: await SpaceSnapshot.read(options.wanted.store, options.wanted.digest),
        };
        const base = await DatabaseSnapshot.read(options.base.store, snapshots.base.database);
        const wanted = await DatabaseSnapshot.read(options.wanted.store, snapshots.wanted.database);

        // map the identifiers of a file, and rewrite the rows with the present ones
        const identifiers = await IdentifierMap.of(space, snapshots.wanted, wanted);
        const { isMoved } = identifiers;

        // prepare a reader for each snapshot's own store
        const baseDigests = new Set(
            Object.values(base.tables).flatMap((pages) => pages.map(({ blob }) => blob)),
        );
        const wantedDigests = new Set(
            Object.values(wanted.tables).flatMap((pages) => pages.map(({ blob }) => blob)),
        );
        const baseReader = await options.base.store.reader([...baseDigests]);
        const wantedReader = await options.wanted.store.reader([...wantedDigests]);
        const store: Pick<ContentStore, "read"> = {
            read: (digest) =>
                baseDigests.has(digest) ? baseReader.read(digest) : wantedReader.read(digest),
        };
        const comparison = {
            base,
            snapshot: wanted,
            store,
            rewrite: async (table: Table, row: Row) => identifiers.rewrite(table, row),
        };

        // read the tables of the installed apps
        const listed = await space.tables();

        // compare without a restore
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
                listed,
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
        const isHistoryAbsent =
            isMoved || (await isHistoryAbsentIn(comparison, database.state.environment));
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
            listed,
        );
    }

    /** The store serving the pages of both snapshots in this comparison. */
    get store(): DatabaseDifferenceOptions["store"] {
        return this.#comparison.store;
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
        readonly people: BackupComparison["people"];
        readonly changes: ObjectChangeList;
    }> {
        // compare the tables of the apps that the space has
        const { database } = this.#space;
        const { environment } = database.state;
        const applied = await DatabaseHandle.applied(database);
        const difference = await this.database(applied);
        const { base, snapshot, store } = this.#comparison;
        const { restore, selection } = this.options;

        // skip the types that no restore writes, which an earlier backup can have
        const unwritten = new Set(
            applied
                .filter((table) => table[TABLE].restore === "none")
                .map((table) => table[TABLE].sqlName),
        );

        // count the rows of a table, all of them for one that a snapshot lacks
        const counts: TypeDifference[] = [];
        const every = { ...this.#base.types, ...this.#wanted.types };
        const seen = new Set(presentable(Object.values(every), objects, this.#space));
        const types = Object.fromEntries(
            Object.entries(every).filter(([name, type]) => seen.has(type) && !unwritten.has(name)),
        );
        const people = new Map<string, number>();
        const countPeople =
            caller === null ? undefined : await this.#countPeople(objects, caller, people);
        const managed = new Map<string, Record<RowDifference["kind"], number>>();
        const changes = new ObjectChangeList();
        const returned = new Map<string, number>();
        const observe = (table: Table, each: RowDifference) => {
            // add an object that people see, else count one that an app manages
            countPeople?.(table, each);
            changes.addText(table, each);
            const { sqlName } = table[TABLE];
            if ((each.row["managerInstallationId"] ?? null) === null) {
                if (sqlName in types) {
                    changes.add(sqlName, each);
                    if (isReturned(each)) {
                        returned.set(sqlName, (returned.get(sqlName) ?? 0) + 1);
                    }
                }
            } else {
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
            const countOf = async (rows: DatabaseSnapshot, kind: "added" | "deleted") => {
                // count each row outside the trash
                let total = 0;
                for (const page of rows.tables[name] ?? []) {
                    for (const row of await SnapshotPage.encoded(store, page, environment)) {
                        if ((row["deletedAt"] ?? null) === null) {
                            changes.addEncoded(name, { kind, row });
                            total += 1;
                        }
                    }
                }

                return total;
            };
            const count =
                table === undefined
                    ? {
                          added: isAdded ? await countOf(snapshot, "added") : 0,
                          changed: 0,
                          trashed: 0,
                          deleted: isDeleted ? await countOf(base, "deleted") : 0,
                      }
                    : subtract(
                          present(written.get(name), `the count of '${name}'`),
                          managed.get(name),
                      );

            // count an object from the trash as an added one
            const back = returned.get(name) ?? 0;
            if (Object.values(count).some((total) => total > 0)) {
                counts.push({
                    ...type,
                    ...count,
                    added: count.added + back,
                    changed: count.changed - back,
                });
            }
        }

        // add up the rows that belong to no such object, and the objects that apps manage
        const rest = [...written].flatMap(([name, count]) =>
            name in types ? (managed.get(name) ?? []) : [count],
        );

        return {
            types: counts,
            other: sumOf(rest),
            people: [...people].map(([id, total]) => ({ id, type: principalOf(id), count: total })),
            changes,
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

    /** Describe the objects changed last by type, without those that a person cannot read. */
    async objects(
        changes: ObjectChangeList,
        types: readonly ObjectType[],
        caller: AccessContext,
        file: { readonly added: readonly InstallationRoot[]; readonly isUploader: boolean },
    ): Promise<(type: ObjectTypeReference) => ObjectDifference[]> {
        // declare the types of the apps that a file adds, unless one refers to an unknown type
        const { added, isUploader } = file;
        const readers = isUploader ? added.flatMap(({ code }) => code?.reader ?? []) : [];
        const descriptions = await Promise.all(
            readers.map(async (reader) => await ObjectDescription.read(reader)),
        );
        const missing = ObjectTypePool.of(KNOWN_TYPES).missing(descriptions.flat());
        const outside = missing.flatMap((type) => ObjectType.find(types, { type }) ?? []);
        const pool = ObjectTypePool.of([...KNOWN_TYPES, ...outside]);
        const isKnown = outside.length === missing.length;
        const described = await changes.describe({
            space: this.#space,
            caller,
            wanted: this.wanted,
            isUploader,
            types,
            added: isKnown ? pool.declare(descriptions.flat()) : [],
        });

        // find them by the type
        const byType = new Map(
            Object.entries({ ...this.#base.types, ...this.#wanted.types }).map(([name, type]) => [
                ObjectTypeReference.key(type),
                described.get(name) ?? [],
            ]),
        );

        return (type) => byType.get(ObjectTypeReference.key(type)) ?? [];
    }

    /** Describe the apps that a file adds with their access, but for those that it leaves out. */
    async installations(
        objects: readonly ObjectType[],
        added: readonly InstallationRoot[],
        omissions: ReadonlyMap<string, BackupOmission>,
    ): Promise<BackupInstallation[]> {
        const listed = added.filter(({ row }) => !omissions.has(row.packageId));

        return await Promise.all(
            listed.map(async ({ row, code }) => {
                // read what its image declares
                const { reader } = present(code, `the image of '${row.name}'`);
                const description = await PackageDescription.of(reader);
                const types = await ObjectDescription.read(reader);

                return {
                    id: row.id,
                    name: row.name,
                    ...BackupInstallation.appearance(row.name, description),
                    publisher: await this.#publisher(row),
                    types: types.map((type) => BackupType.of(type)),
                    code: SpaceDifference.codeOf(row.source),
                    trust: row.trust,
                    access:
                        description === undefined
                            ? []
                            : SpaceDifference.#accessOf(description, row.packageId, objects),
                };
            }),
        );
    }

    /** Open the image of each app that a file adds. */
    async roots(): Promise<InstallationRoot[]> {
        const rows = await this.added();
        const builds = await this.#builds();

        return await Promise.all(
            rows.map(async (row) => {
                // find its image, if any
                const image = await this.#image(row, builds);
                if (image === undefined) {
                    return { row, code: undefined };
                }

                // read it here, or from the registry unless only the file has it
                const isOwn = row.source.kind === "build" || row.source.kind === "checkout";
                const own = await this.#space.builds.rootOf(image);
                if (own === undefined && isOwn && !(await this.#space.isLoadable(image))) {
                    return { row, code: undefined };
                }
                const reader = own ?? (await this.#space.root(row.packageId, image));

                return { row, code: { image, reader } };
            }),
        );
    }

    /** Find the account that publishes an app, null for code of no registry. */
    async #publisher({
        packageId,
        source,
    }: InstallationRow): Promise<Identifier<"account"> | null> {
        if (source.kind === "build" || source.kind === "checkout") {
            return null;
        }
        const { directory } = this.#space.machine;

        return (await directory.owner(packageObject, packageId)) ?? null;
    }

    /** Describe what an app requests on its first deploy, as an approver of an update reads it. */
    static #accessOf(
        description: PackageDescription,
        packageId: PackageId,
        objects: readonly ObjectType[],
    ): AccessPresentation[] {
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
        const { database } = this.#space;
        const { environment } = database.state;
        const pages = DatabaseSnapshot.rows(
            this.#comparison.store,
            this.wanted,
            build.table,
            environment,
        );
        const rows = (await Array.fromAsync(pages)).flat().map((row) => BuildRow.parse(row));

        return new Map(rows.map((row) => [this.replace(row.id), row]));
    }

    /** Find the image that an app of a file runs, none for a release that no registry has. */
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

        return built?.image ?? undefined;
    }

    /** Find the apps that a file adds without code here, or whose code refuses its tables. */
    async omissions(
        added: readonly InstallationRoot[],
    ): Promise<ReadonlyMap<string, BackupOmission>> {
        // compare the tables of each with its code
        if (added.length === 0) {
            return new Map();
        }
        const { database } = this.#space;
        const { environment } = database.state;
        const omissions = new Map<string, BackupOmission>();
        const states = await this.#states();
        const compared = await Promise.all(
            added.map(async ({ row, code }) => {
                const isReadable =
                    code !== undefined &&
                    (await this.#isReadable(row.packageId, code.image, states));

                return { ...row, code, isReadable };
            }),
        );
        for (const { id, name, packageId, code, isReadable } of compared) {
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
                        await DatabaseSnapshot.count(
                            this.#comparison.store,
                            this.wanted,
                            environment,
                            table,
                        ),
                ),
            );
            const count = counts.reduce((total, each) => total + each, 0);
            const kind = code === undefined ? "installation" : "release";
            omissions.set(packageId, { kind, id, title: name, count });
        }

        return new Map(
            [...omissions].toSorted(([, one], [, other]) =>
                one.title.localeCompare(other.title, "en"),
            ),
        );
    }

    /** Read the applied tables of each app in the file by package. */
    async #states(): Promise<ReadonlyMap<PackageId, readonly PackageState[]>> {
        // read the states that the database has
        const { blobs, database } = this.#space;
        const { environment } = database.state;
        const pages = DatabaseSnapshot.rows(
            this.#comparison.store,
            this.wanted,
            databaseState.table,
            environment,
        );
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
        states: ReadonlyMap<PackageId, readonly PackageState[]>,
    ): Promise<boolean> {
        // read the tables of the image
        const { blobs, machine } = this.#space;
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
        const { database } = this.#space;
        const { environment } = database.state;
        const served = new Set(objects.map(({ table }) => table[TABLE].sqlName));
        const unserved = Object.keys(this.#wanted.types).filter((each) => !served.has(each));
        for (const name of this.options.selection === null ? unserved : []) {
            for (const page of this.wanted.tables[name] ?? []) {
                for (const row of await SnapshotPage.encoded(
                    this.#comparison.store,
                    page,
                    environment,
                )) {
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
        // select the objects that the snapshot was cut to, unless a person selected some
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

/** Read the type of a principal by its identifier, a contact for an address. */
function principalOf(id: string): string {
    const type = IdentifierMap.type(id);

    return PRINCIPALS.has(type) ? type : principal.contact.name;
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

/** Map the installations, resources and roles that a space has under other identifiers. */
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
        wanted: { digest: restore.undone, store: space.blobs },
        selection: null,
        restore: null,
    });
    for (const table of await DatabaseHandle.applied(space.database)) {
        if (!isAppended(table) || !isControlled(table)) {
            continue;
        }
        for await (const each of restored.rows(table)) {
            if (each.kind === "added" || isReturned(each)) {
                objects.add(each.row["id"]);
            }
        }
    }

    // list the links of the restored snapshot, of which it deleted none
    const { environment } = space.database.state;
    const links = new Set<unknown>();
    for await (const rows of DatabaseSnapshot.rows(
        restored.store,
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
    { store, base, snapshot }: Pick<DatabaseDifferenceOptions, "store" | "base" | "snapshot">,
    environment: Space["database"]["state"]["environment"],
): Promise<boolean> {
    // read the segments of both, whose times stay when small ones become a large one
    const segmentsOf = async (each: DatabaseSnapshot) => {
        const pages = DatabaseSnapshot.rows(store, each, eventSegment, environment);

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
