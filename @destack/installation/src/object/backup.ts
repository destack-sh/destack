import { none, role, through } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { space } from "@destack/account/object";
import {
    blob,
    Condition,
    defineTable,
    Expression,
    index,
    integer,
    type SelectRecord,
    text,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { CatalogIconName } from "@destack/icon";
import { argument, BYTES, Message, plural, t } from "@destack/locale";
import {
    AccessPresentation,
    controlled,
    defineObject,
    FieldRevision,
    expiring,
    field,
    Icon,
    Layout,
    numbered,
    ObjectDescription,
    type ObjectOf,
    type ObjectType,
    type PackageDescription,
    presentable,
    tracked,
} from "@destack/object";
import { ChangeCount, ResourceId } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { ObjectTypeReference, RequestId, Subject } from "@destack/sync";
import { gitStorage } from "./git.ts";
import { installation, READY_CONDITION } from "./installation.ts";
import { installationRevision } from "./revision.ts";

/** Why a backup was made. */
export const BACKUP_REASONS = {
    person: { title: t.context("option")`Manual` },
    schedule: { title: t.context("option")`Automatic` },
    restore: { title: t.context("option")`Before a restore` },
    import: { title: t.context("option")`Import` },
    export: { title: t.context("option")`Export` },
};

/** The controller that copies the space, or reads the file of an import. */
export const CREATE_CONTROLLER = "create";

/** The objects of some types that a person selects, all of a type without a condition. */
export const SpaceSelection = schema.array(
    ObjectTypeReference.extend({
        /** The condition of the selected objects, absent for all of the type. */
        where: Condition.schema.exactOptional(),
    }),
);
/** The objects of some types that a person selects. */
export type SpaceSelection = schema.Infer<typeof SpaceSelection>;

/** The steps of a restore: copy the space, write the backup, record it, or undo a failed one. */
export const BACKUP_RESTORE_STEPS = ["copy", "write", "record", "undo"] as const;

/** The titles of the steps of a restore. */
export const BACKUP_STEP_TITLES: Readonly<Record<(typeof BACKUP_RESTORE_STEPS)[number], Message>> =
    {
        copy: t.context("label")`copying`,
        write: t.context("label")`writing`,
        record: t.context("label")`recording`,
        undo: t.context("label")`undoing`,
    };

/** The reason of a backup whose failed restore could not be undone, so the space has part of it. */
export const BACKUP_INCOMPLETE = "Incomplete";

/** The condition of a copy that says how the restore after it ended. */
export const RESTORED_CONDITION = "restored";

/** How far a backup or its restore is. */
export type BackupPhase =
    | "copying"
    | "copied"
    | "copyFailed"
    | "restoring"
    | "restoreFailed"
    | "partial";

/** The title of each phase, and what a failure means for the space. */
export const BACKUP_PHASES: Readonly<
    Record<BackupPhase, { readonly title: Message; readonly description?: Message }>
> = {
    copying: { title: t.context("label")`Backing up` },
    copied: { title: t.context("label")`Backed up` },
    copyFailed: {
        title: t.context("label")`Backup failed`,
        description: t`The backup could not be written.`,
    },
    restoring: { title: t.context("label")`Restoring` },
    restoreFailed: {
        title: t.context("label")`Restore failed`,
        description: t`Nothing changed in the space.`,
    },
    partial: { title: t.context("label")`Restored in part` },
};

/** A restore of a backup under way. */
export const BackupRestore = schema.object({
    /** The request, which each revision that the restore records has too. */
    requestId: RequestId.schema,
    /** When a person requested it, in Unix milliseconds. */
    requestedAt: schema.number().int(),
    /** The person. */
    caller: Subject,
    /** The step it is at. */
    step: schema.enum(BACKUP_RESTORE_STEPS),
    /** When the step first failed, in Unix milliseconds, null while it runs. */
    failedAt: schema.number().int().nullable(),
    /** The resources it has yet to write. */
    pending: schema.array(ResourceId),
    /** The objects it restores, null for the whole space. */
    selection: SpaceSelection.nullable(),
});
/** A restore of a backup under way. */
export type BackupRestore = schema.Infer<typeof BackupRestore>;

/** What a backup or a file can lack. */
export const BACKUP_OMISSION_KINDS = [
    "secret",
    "connection",
    "member",
    "share",
    "installation",
    "release",
    "event",
    "file",
] as const;

/** What a backup or a file can lack by its kind: its title, its count, and why it is missing. */
export const BACKUP_OMISSIONS: Readonly<
    Record<
        (typeof BACKUP_OMISSION_KINDS)[number],
        { readonly title: Message; readonly amount: Message<"count">; readonly reason: Message }
    >
> = {
    secret: {
        title: t.context("label")`passwords`,
        amount: t`${plural(argument("count"), { one: "# password", other: "# passwords" })}`,
        reason: t`Enter it again`,
    },
    connection: {
        title: t.context("label")`connections`,
        amount: t`${plural(argument("count"), { one: "# connection", other: "# connections" })}`,
        reason: t.context("label")`Connect again`,
    },
    member: {
        title: t.context("label")`members`,
        amount: t`${plural(argument("count"), { one: "# member", other: "# members" })}`,
        reason: t.context("label")`Share again`,
    },
    share: {
        title: t.context("label")`shares`,
        amount: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
        reason: t.context("label")`Share again`,
    },
    installation: {
        title: t.context("label")`missing apps`,
        amount: t`${plural(argument("count"), { one: "# app", other: "# apps" })}`,
        reason: t`Cannot run here`,
    },
    release: {
        title: t.context("label")`apps of another version`,
        amount: t`${plural(argument("count"), { one: "# app", other: "# apps" })}`,
        reason: t`Made with another version`,
    },
    event: {
        title: t.context("label")`events`,
        amount: t`${plural(argument("count"), { one: "# event", other: "# events" })}`,
        reason: t`No app here reads them`,
    },
    file: {
        title: t.context("label")`missing files`,
        amount: t`${plural(argument("count"), { one: "# missing file", other: "# missing files" })}`,
        reason: t`Cannot be restored`,
    },
};

/** Something that a backup, a space's file or its import lacks. */
export const BackupOmission = schema.object({
    /** What it is. */
    kind: schema.enum(BACKUP_OMISSION_KINDS),
    /** The object, the space for its members, the kind of the events, or the files' SQL table. */
    id: schema.string(),
    /** Its title. */
    title: schema.string(),
    /** How many values, people and links with access, objects of an app, events, or files. */
    count: schema.number().int().nonnegative(),
});
/** Something that a backup, a space's file or its import lacks. */
export type BackupOmission = schema.Infer<typeof BackupOmission>;

/** How many objects of a type a backup has. */
export const TypeCount = ObjectTypeReference.extend({
    /** The objects, without those in the trash. */
    count: schema.number().int().min(0),
});
/** How many objects of a type a backup has. */
export type TypeCount = schema.Infer<typeof TypeCount>;

/** How many objects of a type separate two backups, or a backup and its space. */
export const TypeDifference = ObjectTypeReference.extend({
    ...ChangeCount.shape,
    /** The objects moved to the trash. */
    trashed: schema.number().int().min(0),
});
/** How many objects of a type separate two backups, or a backup and its space. */
export type TypeDifference = schema.Infer<typeof TypeDifference>;

/** An object that a restore changes. */
export const ObjectDifference = schema.object({
    /** The identifier. */
    id: schema.string(),
    /** Its title, null for an object without one. */
    title: schema.string().nullable(),
    /** Its icon, absent for a type without one. */
    icon: Icon.exactOptional(),
    /** What it says beside its title, null for nothing. */
    description: schema.string().nullable(),
    /** What happens to it. */
    kind: schema.enum(["added", "changed", "deleted"]),
    /** Who changed it last, null where the space does not know them. */
    author: Subject.nullable(),
    /** When it was changed last, null where its type does not store it. */
    updatedAt: schema.number().nullable(),
    /** The fields that change with their values, null for an object that is added or deleted. */
    edit: schema
        .object({
            /** The edition of the type's fields that the values are in. */
            edition: schema.number().int(),
            /** The value of each changed field now, and after the restore. */
            fields: schema.record(schema.string(), FieldRevision),
            /** The changed fields without their values, such as a text. */
            texts: schema.array(schema.string()),
            /** The number of changed fields past those listed. */
            others: schema.number().int(),
        })
        .nullable(),
});
/** An object that a restore changes. */
export type ObjectDifference = schema.Infer<typeof ObjectDifference>;

/** What a restore changes in a bucket, a Git storage or another resource. */
export const ResourceDifference = ChangeCount.extend({
    /** The object type, such as bucket. */
    type: schema.string(),
    /** The identifier. */
    id: schema.string(),
    /** The name. */
    name: schema.string(),
});
/** What a restore changes in a bucket, a Git storage or another resource. */
export type ResourceDifference = schema.Infer<typeof ResourceDifference>;

/** An app of a file. */
export const ExportInstallation = schema.object({
    /** The identifier. */
    id: schema.string(),
    /** Its name. */
    name: schema.string(),
    /** Whether its code comes from its release, with Destack, or from the file. */
    code: schema.enum(["release", "destack", "file"]),
});
/** An app of a file. */
export type ExportInstallation = schema.Infer<typeof ExportInstallation>;

/** An object type of an app that a space lacks, as lists show it. */
const backupType = ObjectTypeReference.extend({
    /** Its title, for one object or more. */
    title: Message,
    /** Its icon, absent for one of the package's own. */
    icon: CatalogIconName.exactOptional(),
});
/** An object type of an app that a space lacks, as lists show it. */
export type BackupType = schema.Infer<typeof backupType>;

/** An object type of an app that a space lacks, as lists show it. */
export const BackupType = Object.assign(backupType, {
    /** Read the title and the icon that an image declares. */
    of(description: ObjectDescription): BackupType {
        const icon = CatalogIconName.safeParse(description.definition["icon"]).data;

        return {
            packageId: description.package.id,
            type: description.name,
            title: ObjectDescription.title(description),
            ...(icon === undefined ? {} : { icon }),
        };
    },
});

/** An app that a restore of a file installs. */
const backupInstallation = ExportInstallation.extend({
    /** Its title, the name for a package without one. */
    title: schema.union([Message, schema.string()]),
    /** Its icon, absent for one of the package's own. */
    icon: CatalogIconName.exactOptional(),
    /** The hue of its tile. */
    color: Hue,
    /** The account that publishes it, null for code of no registry. */
    publisher: schema.identifier("account").nullable(),
    /** Its object types. */
    types: schema.array(backupType),
    /** Whether the space trusts it. */
    trust: schema.enum(["trusted", "untrusted"]),
    /** What it may do from its first deploy on, empty for one that requests nothing. */
    access: schema.array(AccessPresentation),
});
/** An app that a restore of a file installs. */
export type BackupInstallation = schema.Infer<typeof backupInstallation>;

/** An app that a restore of a file installs. */
export const BackupInstallation = Object.assign(backupInstallation, {
    /** Read the title, the icon and the color of a package, the name for one without them. */
    appearance(
        name: string,
        description: PackageDescription | undefined,
    ): Pick<BackupInstallation, "title" | "icon" | "color"> {
        const icon = CatalogIconName.safeParse(description?.icon).data;

        return {
            title: description?.title ?? name,
            ...(icon === undefined ? {} : { icon }),
            color: description?.color ?? "gray",
        };
    },
});

/** How many objects give a person, a group, an agent or a contact access by a field. */
export const PersonCount = schema.object({
    /** The identifier. */
    id: schema.string(),
    /** The objects. */
    count: schema.number().int().min(1),
});
/** How many objects give a person, a group, an agent or a contact access by a field. */
export type PersonCount = schema.Infer<typeof PersonCount>;

/** What it means for a person that a space does not trust an app. */
export const ISOLATED = t`Isolated from other apps, as its publisher is not verified`;

/** The title of the apps, which people do not know as installations. */
const APPS = t.context("label")`apps`;

/** The title of the content of every repository. */
const CODE = t.context("label")`code`;

/** The titles of the resources with files or rows, by their type. */
const RESOURCES: Readonly<Record<string, Message<"name">>> = {
    bucket: t`files in ${argument("name")}`,
    database: t`rows in ${argument("name")}`,
};

/** What a restore changes of one kind. */
export interface BackupChange {
    /** Its title, such as the plural of a type. */
    readonly title: Message;
    /** The type of the objects, absent for other content. */
    readonly type?: ObjectTypeReference;
    /** The icon of a type that the space lacks, absent for other content. */
    readonly icon?: CatalogIconName;
    /** The counts. */
    readonly count: ChangeCount;
    /** The objects changed last that the person can read. */
    readonly objects: readonly ObjectDifference[];
}

/** What a restore of a backup changes now. */
const backupComparison = schema.object({
    /** The objects by type, with those changed last that the person can read. */
    changes: schema.array(TypeDifference.extend({ objects: schema.array(ObjectDifference) })),
    /** What it changes that people do not see. */
    other: ChangeCount,
    /** Those whom objects give access by a field that does not name them now. */
    people: schema.array(
        PersonCount.extend({
            /** The type of the principal. */
            type: schema.string(),
        }),
    ),
    /** The resources with other content, none for selected objects. */
    resources: schema.array(ResourceDifference),
    /** What comes with a file, null for a backup made here. */
    file: schema
        .object({
            /** The apps that the space lacks. */
            installations: schema.array(backupInstallation),
            /** The apps that it leaves out, as they cannot run here or read their objects. */
            omitted: schema.array(BackupOmission),
        })
        .nullable(),
});
/** What a restore of a backup changes now. */
export type BackupComparison = schema.Infer<typeof backupComparison>;

/** What a restore of a backup changes now. */
export const BackupComparison = Object.assign(backupComparison, {
    /** Report whether a restore changes nothing that people know. */
    isEmpty({ changes, resources, people, file }: BackupComparison): boolean {
        const installations = file?.installations ?? [];
        const isUnchanged = changes.every((type) => isSame(type, installationRevision));

        return (
            isUnchanged &&
            resources.length === 0 &&
            people.length === 0 &&
            installations.length === 0
        );
    },

    /** List the changes by the kinds that people know. */
    changes(
        { changes, resources, file }: BackupComparison,
        titleOf: (type: ObjectTypeReference) => Message | undefined,
    ): BackupChange[] {
        // add the counts of each kind
        const listed = new Map<string, BackupChange>();
        const add = (key: string, { count, ...change }: BackupChange) => {
            const known = listed.get(key)?.count ?? { added: 0, changed: 0, deleted: 0 };
            listed.set(key, {
                ...change,
                count: {
                    added: known.added + count.added,
                    changed: known.changed + count.changed,
                    deleted: known.deleted + count.deleted,
                },
            });
        };

        // read the titles of the types that come with a file
        const types = (file?.installations ?? []).flatMap((each) => each.types);
        const imported = new Map(types.map((each) => [ObjectTypeReference.key(each), each]));

        // count the types, but for the versions of apps, and for the apps of a file
        for (const { added, changed, trashed, deleted, objects, ...type } of changes) {
            const count = { added, changed, deleted: trashed + deleted };
            const isApp = isSame(type, installation);
            const known = imported.get(ObjectTypeReference.key(type));
            const plurals = known && { ...known.title, values: { count: 2 } };
            const title = isApp ? APPS : (plurals ?? titleOf(type));
            const isListed = !isSame(type, installationRevision) && !(isApp && file !== null);
            if (isListed && title !== undefined) {
                add(ObjectTypeReference.key(type), {
                    title,
                    type,
                    ...(known?.icon === undefined ? {} : { icon: known.icon }),
                    count,
                    objects,
                });
            }
        }

        // count the content of the resources, all code in one
        for (const { type, name, added, changed, deleted } of resources) {
            const isCode = type === gitStorage.name;
            const source = RESOURCES[type] ?? t`${argument("name")}`;
            const title = isCode ? CODE : { ...source, values: { name } };
            const count = { added, changed, deleted };
            add(isCode ? type : `${type} ${name}`, { title, count, objects: [] });
        }

        return [...listed.values()];
    },
});

/** Report whether a reference is of a type. */
function isSame(type: ObjectTypeReference, object: Pick<ObjectType, "typeReference">): boolean {
    return ObjectTypeReference.isSame(type, object.typeReference);
}

/** A copy of a space's objects and files. */
export const backup = defineObject(
    {
        name: "backup",
        plural: "backups",
        title: t`${plural(argument("count"), { one: "backup", other: "backups" })}`,
        icon: "database-backup",
        restore: "none",
        scope: space,
        fields: {
            /** The title a person gave it, absent for none. */
            title: field
                .string()
                .optional()
                .labeled(t.context("label")`title`),
            /** Why it was made. */
            reason: field
                .enum(BACKUP_REASONS)
                .default("person")
                .labeled(t.context("label")`reason`),
            /** When it is deleted, absent for one retained until a person deletes it. */
            expiresAt: field
                .time()
                .optional()
                .labeled(t.context("label")`expires`),

            /** The moment it has the space at, absent until copied. */
            copiedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`date`),
            /** The uploaded file of an import, absent once read. */
            file: field
                .file({ accept: ["application/octet-stream"] })
                .optional()
                .hidden(),
            /** What it lacks: the files missing at the copy, or what an uploaded file lacked. */
            omitted: field.json(schema.array(BackupOmission)).default([]).hidden(),
            /** The digest of the space's snapshot, absent until copied. */
            snapshot: field.string(Digest).optional().guard({ read: "control" }).hidden(),
            /** The order among the backups of the space, absent until copied. */
            sequence: field.integer().optional().guard({ read: "control" }).hidden(),

            /** The backup whose restore it undoes, absent for one a person made. */
            undoes: field
                .reference((): ObjectOf<{ identity: "backup" }> => backup, { delete: "keep" })
                .local()
                .optional()
                .labeled(t.context("label")`made before restoring`),

            /** The snapshot of the backup that it undoes, absent for one a person made. */
            undoesSnapshot: field.string(Digest).optional().guard({ read: "control" }).hidden(),

            /** The request of that restore, absent for one a person made. */
            requestId: field.string(RequestId.schema).optional().hidden(),

            /** How many objects of each type it has, absent until copied. */
            contents: field
                .json(schema.array(TypeCount))
                .optional()
                .labeled(t.context("label")`contents`),
            /** The bytes of its objects and files, or of an imported file, absent until copied. */
            size: field
                .integer()
                .optional()
                .formatted(BYTES)
                .labeled(t.context("label")`size`),
            /** What changed since the backup before it, absent for a space's first one. */
            changes: field
                .json(schema.array(TypeDifference))
                .optional()
                .labeled(t.context("label")`changes`),
            /** The restore of it under way, absent for none. */
            restore: field.json(BackupRestore).optional().hidden(),
            /** Until when the restore waits for apps that deploy, absent for none. */
            waitsUntil: field.time().optional().hidden(),
        },
        // expire the backups before the second edition, whose blobs are not listed
        convert: { 2: { expiresAt: Expression.column("createdAt") } },
        constraints: {
            sequence: { kind: "index", on: ["scope", "sequence"] },
        },
        access: {
            permissions: {
                read: through("scope", "manage"),
                create: through("scope", "manage"),
                control: through("scope", "serve"),
                delete: through("scope", "manage"),
                export: through("scope", "manage"),
                restore: through("scope", "manage"),
                revert: none(),
            },
            elevated: { delete: sudo, export: sudo, restore: sudo },
        },
        traits: [
            controlled({
                conditions: {
                    [READY_CONDITION]: {
                        controller: CREATE_CONTROLLER,
                        title: t.context("label")`Backup`,
                        reasons: {
                            DISK_EXHAUSTED: t`The disk is full.`,
                            FILE_INVALID: t`The file is incomplete or damaged. Choose another one.`,
                            REGISTRY_UNAVAILABLE: t`The registry cannot be reached. Check the network.`,
                            BACKUP_BLOCKED: t`An app in the file did not start. Import the file again.`,
                            [BACKUP_INCOMPLETE]: t`Restore the backup made before to undo it.`,
                        },
                    },
                },
            }),
            tracked({
                by: "revert",
                entries: { title: t.context("title")`Restores`, icon: "history" },
                except: [
                    "copiedAt",
                    "file",
                    "omitted",
                    "snapshot",
                    "sequence",
                    "contents",
                    "size",
                    "changes",
                    "undoes",
                    "undoesSnapshot",
                    "requestId",
                    "restore",
                    "waitsUntil",
                ],
            }),
            expiring([
                {
                    after: { milliseconds: 0 },
                    from: "expiresAt",
                    where: { restore: { isNull: true } },
                },
            ]),
            numbered({ identifier: "live" }),
            presentable({
                title: ["title", "createdAt"],
                time: "createdAt",
                icon: "database-backup",
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`Backups`,
                        icon: "database-backup",
                        orderBy: { createdAt: "desc" },
                        groupBy: [{ field: "createdAt", by: "day" }],
                        display: { kind: "list" },
                        fields: ["size", "createdAt"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({
        create: method.create({
            title: t.context("action")`Back up now`,
            fields: ["title", "reason", "expiresAt"],
            isPredicted: false,
        }),

        /** Create a backup for another reason than a person's wish. */
        record: method.create({
            visibility: "package",
            permission: "control",
            fields: ["reason", "expiresAt"],
            isPredicted: false,
        }),
        /** Create a backup from a file, of this space or of another one. */
        import: method.create({
            title: t.context("action")`Import`,
            icon: "upload",
            permission: "create",
            fields: ["title", "file", "reason"],
            filled: ["reason"],
            isPredicted: false,
        }),
        delete: method.delete({ isUndoable: false }),

        /** Allow and record a file of the backup, which the export mount answers. */
        export: method.query({
            title: t.context("action")`Export`,
            isHidden: true,
            permission: "export",
            isAudited: true,
            output: schema.null(),
        }),

        /** Count what a restore of the backup changes now. */
        compare: method.query({
            title: t.context("action")`Compare`,
            isHidden: true,
            permission: "read",
            input: schema.object({
                /** The objects to restore, absent for the whole space. */
                selection: SpaceSelection.exactOptional(),
            }),
            output: BackupComparison,
        }),

        /** Report whether the space has nothing besides its imports, so a no can delete it. */
        isNew: method.query({
            isHidden: true,
            permission: "read",
            target: "scope",
            output: schema.boolean(),
        }),

        /** Make the space, or the chosen objects, equal to the backup. */
        restore: method.mutation({
            title: t.context("action")`Restore`,
            icon: "history",
            permission: "restore",
            isHidden: true,
            input: schema.object({
                /** The objects to restore, absent for the whole space. */
                selection: SpaceSelection.exactOptional(),
            }),
            isDestructive: true,
            isPredicted: false,
            isUndoable: false,
        }),
    }),
);

/** The blobs of backups, a row for each range of backups in sequence that have one. */
export const backupBlob = defineTable(
    "backup_blob",
    {
        /** The space. */
        scope: text("scope").primaryKey(),
        /** The blob. */
        digest: blob("digest").primaryKey(),
        /** The sequence of the first backup of the range. */
        first: integer("first").primaryKey(),
        /** The sequence of the last backup, absent while the latest one has the blob. */
        last: integer("last"),
    },
    {
        restore: "none",
        log: {},
        constraints: (table) => [index("backup_blob_digest").on(table.digest)],
    },
);

/** A copy of a space's objects and files. */
export type Backup = SelectRecord<typeof backup.table>;

/** The backups of a space. */
export const Backup = {
    /** Read when a space was last restored or imported, absent without a copy from before it. */
    async restoredAt(reader: Pick<Snapshot, "read">, spaceId: string): Promise<number | undefined> {
        // read the latest copy
        const scope = schema.identifier("space").parse(spaceId);
        const copy = await reader.read(backup.table).findFirst({
            where: { scope, reason: "restore" },
            orderBy: { createdAt: "desc" },
        });

        return copy?.createdAt;
    },

    /** Read how far a backup or its restore is. */
    phase({
        copiedAt,
        restore,
        conditions,
    }: Pick<
        SelectRecord<typeof backup.table>,
        "copiedAt" | "restore" | "conditions"
    >): BackupPhase {
        // read the restore first, then the failure of either
        const condition = conditions[READY_CONDITION];
        const isFailed = condition?.status === "false";
        if (restore !== null) {
            return "restoring";
        } else if (copiedAt === null) {
            return isFailed ? "copyFailed" : "copying";
        } else if (isFailed) {
            return condition.reason === BACKUP_INCOMPLETE ? "partial" : "restoreFailed";
        } else {
            return "copied";
        }
    },

    /** Report whether a backup or its restore failed. */
    isFailed(
        row: Pick<SelectRecord<typeof backup.table>, "copiedAt" | "restore" | "conditions">,
    ): boolean {
        return ["copyFailed", "restoreFailed", "partial"].includes(Backup.phase(row));
    },

    /** Read what a person can do about the reason of a failure, absent for an unknown one. */
    remedy(reason: string | undefined): Message | undefined {
        return backup.controlled.conditions[READY_CONDITION]?.reasons?.[reason ?? ""];
    },

    /** List the counts of the objects that people know, without the apps and the roles. */
    counts({ contents }: Pick<SelectRecord<typeof backup.table>, "contents">): TypeCount[] {
        const others = [installation, installationRevision, role];

        return (contents ?? []).filter(
            (each) => each.count > 0 && !others.some((other) => isSame(each, other)),
        );
    },
};
