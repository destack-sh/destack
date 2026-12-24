import { type Identifier, schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import { check, type Column, identifier, integer, json, text, uniqueIndex } from "@destack/db";
import { AccessError } from "../error/index.ts";

/** The schema of the object a manager is, and what it decides of the record. */
const ObjectSchema = schema.object({
    /** The object's identifier. */
    id: schema.string().min(1),
    /** The fields only the object changes. */
    fields: schema.array(schema.string().min(1)),
    /** Whether others delete the record too. */
    isDeletable: schema.boolean(),
});

/** The schema of what manages a record: a stack's declaration, or an object. */
const ManagerSchema = schema.object({
    /** The installation whose code manages the record. */
    installationId: schema.identifier("installation"),
    /** The immutable identity of the package the record is managed for. */
    packageId: PackageId,
    /** The name, unique for the installation and package, such as installations/notes. */
    name: schema.string().regex(/^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/u),
    /** The managing object, absent for a declaration, which decides every field it declares. */
    object: ObjectSchema.exactOptional(),
});
/** What manages a record: a stack's declaration, or an object. */
export type Manager = schema.Infer<typeof ManagerSchema>;

/** The manager columns every durable record has, with the time its manager detached it. */
export interface ManagerColumns {
    /** The installation whose code manages the record. */
    readonly managerInstallationId: Identifier<"installation"> | null;
    /** The package the record is managed for. */
    readonly managerPackageId: PackageId | null;
    /** The manager's name. */
    readonly managerName: string | null;
    /** The managing object, null for a declaration. */
    readonly managerObject: NonNullable<Manager["object"]> | null;
    /** When the manager detached the record, null while it manages it. */
    readonly detachedAt: number | null;
    /** The declared fields the manager detached, which its applies leave as they are. */
    readonly detachedFields: string[];
}

/** What manages a record: a stack's declaration, or an object. */
export const Manager = {
    /** The schema of a manager. */
    schema: ManagerSchema,

    /** Read a record's manager, or null for records managed at runtime. */
    read(columns: ManagerColumns): Manager | null {
        return columns.managerInstallationId === null
            ? null
            : ManagerSchema.parse({
                  installationId: columns.managerInstallationId,
                  packageId: columns.managerPackageId,
                  name: columns.managerName,
                  ...(columns.managerObject === null ? {} : { object: columns.managerObject }),
              });
    },

    /** Write a record's manager, or none, into its columns, as managing it now. */
    values(manager: Manager | null): ManagerColumns {
        return {
            managerInstallationId: manager?.installationId ?? null,
            managerPackageId: manager?.packageId ?? null,
            managerName: manager?.name ?? null,
            managerObject: manager?.object ?? null,
            detachedAt: null,
            detachedFields: [],
        };
    },

    /** Report whether a manager manages a record now, without having detached it. */
    manages(columns: ManagerColumns, manager: Manager): boolean {
        const written = Manager.values(manager);

        return (
            Manager.isManaged(columns) &&
            columns.managerInstallationId === written.managerInstallationId &&
            columns.managerPackageId === written.managerPackageId &&
            columns.managerName === written.managerName
        );
    },

    /** Report whether any manager manages a record now: one is set and has not detached it. */
    isManaged(columns: ManagerColumns): boolean {
        return columns.managerInstallationId !== null && columns.detachedAt === null;
    },

    /** Report whether others than its manager delete a record. */
    isDeletable(columns: ManagerColumns): boolean {
        return !Manager.isManaged(columns) || columns.managerObject?.isDeletable === true;
    },

    /** Read the managing object of a row's column, absent for a declaration. */
    object(column: unknown): Manager["object"] {
        return (column ?? null) === null ? undefined : ObjectSchema.parse(column);
    },

    /** Select the records a manager manages now: its columns, and not detached. */
    condition(manager: Manager) {
        return {
            managerInstallationId: manager.installationId,
            managerPackageId: manager.packageId,
            managerName: manager.name,
            detachedAt: { isNull: true },
        } as const;
    },

    /** Declare a managed table's columns: what manages a row, and what is detached of it. */
    columns() {
        return {
            /** The installation whose code manages the row, null for one made at runtime. */
            managerInstallationId: identifier("manager_installation_id", "installation"),
            /** The package the row is managed for. */
            managerPackageId: identifier("manager_package_id", "package"),
            /** The manager's name, unique for its installation and package. */
            managerName: text("manager_name"),
            /** The managing object with what it decides, null for a declaration. */
            managerObject: json("manager_object", ObjectSchema),
            /** When the declaration stopped managing the row, null while it manages it. */
            detachedAt: integer("detached_at"),
            /** The declared fields the declaration detached, which its applies leave. */
            detachedFields: json("detached_fields", schema.array(schema.string()))
                .notNull()
                .default([]),
        };
    },

    /** Declare a managed table's constraints: a full manager or none, one row per name. */
    constraints(
        name: string,
        columns: {
            /** The managing installation. */
            readonly managerInstallationId: Column;
            /** The managing package. */
            readonly managerPackageId: Column;
            /** The managing declaration's name. */
            readonly managerName: Column;
            /** The managing object. */
            readonly managerObject: Column;
            /** The time the declaration stopped managing the row. */
            readonly detachedAt: Column;
        },
    ) {
        return [
            check(`${name}_manager`, {
                OR: [
                    {
                        managerInstallationId: { isNull: true },
                        managerPackageId: { isNull: true },
                        managerName: { isNull: true },
                        managerObject: { isNull: true },
                    },
                    {
                        managerInstallationId: { isNotNull: true },
                        managerPackageId: { isNotNull: true },
                        managerName: { isNotNull: true },
                    },
                ],
            }),
            check(`${name}_detached`, {
                OR: [
                    { detachedAt: { isNull: true } },
                    { managerInstallationId: { isNotNull: true }, detachedAt: { gte: 0 } },
                ],
            }),
            uniqueIndex(`${name}_manager`)
                .on(columns.managerInstallationId, columns.managerPackageId, columns.managerName)
                .where({ managerInstallationId: { isNotNull: true } }),
        ];
    },

    /** Refuse changing a managed record from anything but its manager. */
    requireChangeable(columns: ManagerColumns, manager: Manager | null, name: string): void {
        if (
            Manager.isManaged(columns) &&
            (manager === null || !Manager.manages(columns, manager))
        ) {
            throw AccessError.of(
                "DECLARATION_BLOCKED",
                `cannot change '${name}': managed by its declaration, so detach it first`,
            );
        }
    },
};
