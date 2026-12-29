import { DatabaseKind, type SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { MAIN_DATABASE } from "../declare/definition.ts";
import { through } from "@destack/access";
import {
    defineObject,
    type ObjectOf,
    type ObjectType,
    provisioned,
    ResourceState,
} from "@destack/object";
import { space } from "@destack/account/object";
import { sudo } from "@destack/account/authentication";
import { type Identifier, present, schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import { argument, plural, t } from "@destack/locale";

/** The provider that stores a space's main database in the space's own storage. */
export const SPACE_PROVIDER = "space";

/** A space's database resource. */
export const database = defineObject(
    {
        name: "database",
        plural: "databases",
        title: t`${plural(argument("count"), { one: "database", other: "databases" })}`,
        restore: "missing",
        scope: space,
        fields: {},
        access: {
            suspended: ["read", "manage"],
            elevated: { manage: sudo },
        },
        traits: [provisioned({ kind: DatabaseKind, states: (): ObjectType => databaseState })],
    },
    (method) => ({
        /** Drop a package's old columns and tables. */
        purge: method.mutation({
            title: t.context("action")`Delete data`,
            icon: "trash-x",
            permission: "manage",
            question: t`Delete the app’s data from ${argument("objects")}?`,
            success: t`Data deleted from ${argument("objects")}`,
            failure: t`Could not delete the data from ${argument("objects")}`,
            input: schema.object({
                /** The package to purge. */
                packageId: PackageId,
            }),
            isDestructive: true,
            isPredicted: false,
        }),
    }),
);

/** The declared state of the database. */
const declared = ResourceState.declare((): ObjectOf<{ identity: "database" }> => database);

/** One desired state of a database, such as one release's tables. */
export const databaseState = defineObject(
    {
        name: "database-state",
        plural: "databaseStates",
        title: t`${plural(argument("count"), { one: "database state", other: "database states" })}`,
        restore: "missing",
        scope: space,
        fields: declared.fields,
        constraints: declared.constraints,
        access: {
            permissions: {
                read: through("resource", "read"),
                list: through("resource", "read"),
                declare: through("resource", "declare"),
            },
        },
    },
    () => declared.methods,
);

/** A persisted database resource. */
export type Database = SelectRecord<typeof database.table>;

/** The databases of spaces. */
export const Database = {
    /** Report whether a resource of some type is a space's main database. */
    isMain(object: ObjectType, row: Readonly<Record<string, unknown>>): boolean {
        return object.same(database) && row["name"] === MAIN_DATABASE;
    },

    /** Read a space's main database, which the space has from its birth on. */
    async main(snapshot: Pick<Snapshot, "read">, spaceId: Identifier<"space">): Promise<Database> {
        return present(
            await Database.mainMaybe(snapshot, spaceId),
            `the main database of ${spaceId}`,
        );
    },

    /** Read a space's main database, absent where its row has not arrived yet. */
    async mainMaybe(
        snapshot: Pick<Snapshot, "read">,
        spaceId: Identifier<"space">,
    ): Promise<Database | undefined> {
        return snapshot
            .read(database.table)
            .findFirst({ where: { scope: spaceId, name: MAIN_DATABASE } });
    },

    /** Read a database's desired states in creation order. */
    async states(
        snapshot: Pick<Snapshot, "read">,
        row: Pick<Database, "scope" | "id">,
    ): Promise<ResourceState[]> {
        return await ResourceState.read(snapshot, database, row);
    },
};
