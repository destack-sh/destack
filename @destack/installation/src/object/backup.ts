import { none, through } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { space } from "@destack/account/object";
import { Condition, type SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { argument, plural, t } from "@destack/locale";
import {
    AccessPresentation,
    controlled,
    defineObject,
    expiring,
    field,
    Layout,
    numbered,
    type ObjectOf,
    presentable,
    tracked,
} from "@destack/object";
import { ChangeCount, ResourceId } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { ObjectTypeReference, RequestId, Subject } from "@destack/sync";
import { READY_CONDITION } from "./installation.ts";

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

/** The reason of a backup whose failed restore could not be undone, so the space has part of it. */
export const BACKUP_INCOMPLETE = "Incomplete";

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

/** What a file can lack. */
export const BACKUP_OMISSION_KINDS = [
    "secret",
    "connection",
    "member",
    "share",
    "installation",
    "event",
] as const;

/** Something that a space's file or its import lacks. */
export const BackupOmission = schema.object({
    /** What it is. */
    kind: schema.enum(BACKUP_OMISSION_KINDS),
    /** The object, the space for its members, or the kind of the events. */
    id: schema.string(),
    /** Its title. */
    title: schema.string(),
    /** How many values, people and links with access, objects of an app, or events. */
    count: schema.number().int().nonnegative(),
});
/** Something that a space's file or its import lacks. */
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

/** An app that a restore of a file installs. */
export const BackupInstallation = ExportInstallation.extend({
    /** Whether the space trusts it. */
    trust: schema.enum(["trusted", "untrusted"]),
    /** What it may do from its first deploy on, empty for one that requests nothing. */
    access: schema.array(AccessPresentation),
});
/** An app that a restore of a file installs. */
export type BackupInstallation = schema.Infer<typeof BackupInstallation>;

/** How many objects give a person, a group, an agent or a contact access by a field. */
export const PersonCount = schema.object({
    /** The identifier. */
    id: schema.string(),
    /** The objects. */
    count: schema.number().int().min(1),
});
/** How many objects give a person, a group, an agent or a contact access by a field. */
export type PersonCount = schema.Infer<typeof PersonCount>;

/** What a restore of a backup changes now. */
export const BackupComparison = schema.object({
    /** The objects by type. */
    changes: schema.array(TypeDifference),
    /** What it changes that people do not see. */
    other: ChangeCount,
    /** Those whom objects give access by a field that does not name them now. */
    people: schema.array(PersonCount),
    /** The resources with other content, none for selected objects. */
    resources: schema.array(ResourceDifference),
    /** What comes with a file, null for a backup made here. */
    file: schema
        .object({
            /** The apps that the space lacks. */
            installations: schema.array(BackupInstallation),
            /** The apps that it leaves out, as they have no release here. */
            omitted: schema.array(BackupOmission),
        })
        .nullable(),
});
/** What a restore of a backup changes now. */
export type BackupComparison = schema.Infer<typeof BackupComparison>;

/** A copy of a space's objects and files. */
export const backup = defineObject(
    {
        name: "backup",
        plural: "backups",
        title: t`${plural(argument("count"), { one: "backup", other: "backups" })}`,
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
            /** What its file lacked, none for a backup made here. */
            omitted: field.json(schema.array(BackupOmission)).default([]).hidden(),
            /** The digest of the space's snapshot, absent until copied. */
            snapshot: field.string(Digest).optional().guard({ read: "control" }).hidden(),
            /** The blobs of the snapshot, which stay stored with the backup. */
            blobs: field.blobs().default([]).guard({ read: "control" }).hidden(),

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
            /** The bytes of its objects and files as stored, absent until copied. */
            size: field
                .integer()
                .optional()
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
                            REGISTRY_UNAVAILABLE: t`The registry cannot be reached.`,
                        },
                    },
                },
            }),
            tracked({
                by: "revert",
                except: [
                    "copiedAt",
                    "file",
                    "omitted",
                    "snapshot",
                    "blobs",
                    "contents",
                    "size",
                    "changes",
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
                title: "title",
                time: "createdAt",
                icon: "database-backup",
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`Backups`,
                        icon: "database-backup",
                        orderBy: { createdAt: "desc" },
                        display: { kind: "table" },
                        fields: ["title", "reason", "createdAt", "expiresAt"],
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
            permission: "restore",
            fields: ["title", "file", "reason", "expiresAt"],
            filled: ["reason", "expiresAt"],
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

        /** Make the space, or the chosen objects, equal to the backup. */
        restore: method.mutation({
            title: t.context("action")`Restore`,
            icon: "history",
            permission: "restore",
            question: t`Restore ${argument("objects")}?`,
            description: t`Your space closes until this is done. You can undo it with the backup made before.`,
            success: t`Restore of ${argument("objects")} started`,
            failure: t`Could not restore ${argument("objects")}`,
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
};
