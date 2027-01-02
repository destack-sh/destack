import { accessRelationship, principal } from "@destack/access";
import { Connection, connection } from "@destack/connection/object";
import { type Row, type Select, TABLE, Table } from "@destack/db";
import {
    build,
    BuildSource,
    database,
    type Installation,
    installation,
    installationRevision,
} from "@destack/installation/object";
import { InstallationSource } from "@destack/object";
import { DeclarationName, PackageId } from "@destack/package";
import { EGRESS_PROVIDER } from "@destack/resource";
import { Digest, present, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { secret } from "@destack/vault/object";

/** A connection in a file. */
const ConnectionRow = schema.looseObject({
    /** The space that has the connection. */
    scope: schema.string(),
    /** The package that declares the connection. */
    definitionPackageId: PackageId,
    /** The name of the declaration. */
    definitionName: schema.string(),
    /** The client that signs in, null for none. */
    integration: ObjectReference.nullable(),
    /** The provider's identifier of the account or of the installed app, null for none. */
    subject: schema.string().nullable(),
    /** What the connection signs in with. */
    spec: schema.looseObject({ protocol: schema.looseObject({ kind: schema.string() }) }),
});

/** An installation in a file. */
export const InstallationRow = schema.looseObject({
    /** Its identifier. */
    id: schema.identifier("installation"),
    /** Its name. */
    name: DeclarationName,
    /** The package that it runs. */
    packageId: PackageId,
    /** Where its code comes from. */
    source: InstallationSource,
    /** Whether the space trusts it. */
    trust: schema.enum(["trusted", "untrusted"]).default("untrusted"),
    /** The revision that receives traffic, null for none. */
    currentId: schema.string().nullable().default(null),
    /** The revision that it deployed, null for none. */
    deployedId: schema.string().nullable().default(null),
    /** When it was removed, null for a present one. */
    deletedAt: schema.number().nullable().default(null),
});
/** An installation in a file. */
export type InstallationRow = schema.Infer<typeof InstallationRow>;

/** A revision in a file. */
export const RevisionRow = schema.looseObject({
    /** The identifier. */
    id: schema.string(),
    /** The build that it evaluates. */
    buildId: schema.identifier("build"),
});

/** A build in a file. */
export const BuildRow = schema.looseObject({
    /** The identifier. */
    id: schema.identifier("build"),
    /** What it is compiled from. */
    source: BuildSource,
    /** The digest of its image, null before it has one. */
    image: Digest.nullable().default(null),
});
/** A build in a file. */
export type BuildRow = schema.Infer<typeof BuildRow>;

/** The columns of each object that a file sets: names, places, versions, authors and times. */
const OBJECT_COLUMNS = [
    "id",
    "revision",
    "scope",
    "name",
    "labels",
    "createdAt",
    "createdByPackageId",
    "createdByType",
    "createdByScope",
    "createdById",
    "updatedAt",
    "updatedByPackageId",
    "updatedByType",
    "updatedByScope",
    "updatedById",
    "deletedAt",
] as const;

/** The values of what a controller has not reconciled yet. */
const CONTROLLED = { generation: 1, conditions: {}, released: [] };

/** The values of an installation that its controller has not deployed yet. */
const UNDEPLOYED = {
    ...CONTROLLED,
    detachedFields: [],
    bindings: {},
    directories: [],
    panels: [],
    routes: [],
    actions: [],
    locales: [],
};

/** The columns of an installation that a file sets, as its controller writes the others. */
const INSTALLATION_COLUMNS = [
    ...OBJECT_COLUMNS,
    "packageId",
    "status",
    "compute",
    "kind",
    "reclaim",
    "parentId",
    "title",
    "icon",
    "color",
] as const satisfies readonly (keyof Select<typeof installation.table>)[];

/** The columns of a resource that a file sets, as its provider writes the others. */
const RESOURCE_COLUMNS = [
    ...OBJECT_COLUMNS,
    "managerInstallationId",
    "managerPackageId",
    "managerName",
    "managerObject",
    "detachedAt",
    "detachedFields",
    "definitionPackageId",
    "definitionVersion",
    "definitionName",
    "spec",
    "placement",
    "access",
    "retention",
    "ownerPackageId",
    "ownerType",
    "ownerScope",
    "ownerId",
] as const satisfies readonly (keyof Select<typeof database.table> | "access")[];

/** How a space imports the installations of a file. */
export class InstallationImport {
    /** The source and the trust of each installation. */
    readonly installations: ReadonlyMap<string, Pick<Installation, "source" | "trust">>;
    /** The builds of releases, which the space records again. */
    readonly builds: ReadonlySet<unknown>;
    /** The secrets that installations wrote, which they write again. */
    readonly secrets: ReadonlySet<unknown>;

    /** Set what the space decided. */
    constructor({
        installations,
        builds,
        secrets,
    }: Pick<InstallationImport, "installations" | "builds" | "secrets">) {
        this.installations = installations;
        this.builds = builds;
        this.secrets = secrets;
    }

    /** Report whether an import writes rows of a table as an install does. */
    static has(table: Table): boolean {
        const tables: readonly Table[] = [
            installation.table,
            installationRevision.table,
            build.table,
            Scope.table,
            accessRelationship,
            secret.table,
        ];

        return isResource(table) || tables.some((each) => isTable(table, each));
    }

    /** Follow a build by its release, and a checkout by the build that ran last. */
    static source(
        source: InstallationSource,
        last: BuildRow | undefined,
        builds: ReadonlyMap<string, BuildRow>,
    ): InstallationSource {
        // leave a release
        if (source.kind !== "build" && source.kind !== "checkout") {
            return source;
        }

        // find the build
        const built = source.kind === "build" ? builds.get(source.build) : last;
        if (built === undefined) {
            return source;
        }

        return built.source.kind === "release"
            ? { kind: "release", version: built.source.version }
            : { kind: "build", build: built.id };
    }

    /** Write a row as an install does, none for one that a controller writes. */
    row(table: Table, row: Row): Row | undefined {
        // evaluate each build again
        if (isTable(table, installationRevision.table)) {
            return undefined;
        }
        // record a release again, with its scope
        else if (isTable(table, build.table) || isTable(table, Scope.table)) {
            const id = isTable(table, build.table) ? row["id"] : row["scope"];

            return this.builds.has(id) ? undefined : row;
        }
        // leave out the access of installations
        else if (isTable(table, accessRelationship)) {
            return row["subjectType"] === principal.installation.name ? undefined : row;
        }
        // leave out the secrets that installations write again
        else if (isTable(table, secret.table)) {
            return this.secrets.has(row["id"]) ? undefined : row;
        }
        // install an installation
        else if (isTable(table, installation.table)) {
            const id = schema.string().parse(row["id"]);
            const decided = present(this.installations.get(id), `the source of '${id}'`);
            const columns = pick(row, INSTALLATION_COLUMNS);

            return Table.completeRow(table, { ...columns, ...UNDEPLOYED, ...decided });
        }
        // require a sign-in again, due at once
        else if (isTable(table, connection.table)) {
            const columns = pick(row, [...RESOURCE_COLUMNS, "title", "granted"]);
            const reference = schema.string().parse(row["id"]);
            const renewAt = schema.number().int().parse(row["createdAt"]);
            const address = { provider: EGRESS_PROVIDER, reference, renewAt };

            // return to the client of a publisher, and register one of the space again
            const parsed = ConnectionRow.parse(row);
            const isPublished =
                Connection.isAccount(parsed) && parsed.integration?.scope !== parsed.scope;
            const integration = isPublished ? parsed.integration : null;

            // read the subject of an account
            const isInstalled = parsed.spec.protocol.kind === "installation";
            const subject = isInstalled ? null : parsed.subject;

            return Table.completeRow(table, {
                ...columns,
                ...CONTROLLED,
                ...address,
                integration,
                subject,
            });
        }
        // provision a resource
        else if (isResource(table)) {
            return Table.completeRow(table, { ...pick(row, RESOURCE_COLUMNS), ...CONTROLLED });
        }

        return row;
    }
}

/** Report whether a table has resources. */
function isResource(table: Table): boolean {
    return RESOURCE_COLUMNS.every((each) => Object.hasOwn(table[TABLE].columns, each));
}

/** Report whether two tables are the same one of a database. */
function isTable(table: Table, other: Table): boolean {
    return table[TABLE].sqlName === other[TABLE].sqlName;
}

/** Copy some columns of a row that has them. */
function pick(row: Row, columns: readonly string[]): Row {
    return Object.fromEntries(Object.entries(row).filter(([name]) => columns.includes(name)));
}
