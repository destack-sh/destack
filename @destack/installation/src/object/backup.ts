import { none, role, through } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { space } from "@destack/account/object";
import { Condition, type SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { argument, BYTES, type Message, plural, t } from "@destack/locale";
import {
    AccessPresentation,
    controlled,
    defineObject,
    expiring,
    field,
    Layout,
    numbered,
    type ObjectOf,
    type ObjectType,
    presentable,
    tracked,
} from "@destack/object";
import { ChangeCount, ResourceId } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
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

/** How far a backup or its restore is: its title, and what a person can do about a failure. */
export const BACKUP_PHASES = {
    copying: { title: t.context("label")`Backing up` },
    copied: { title: t.context("label")`Backed up` },
    failed: {
        title: t.context("label")`Backup failed`,
        description: t`The backup could not be written. Try again.`,
    },
    restoring: { title: t.context("label")`Restoring` },
    unrestored: {
        title: t.context("label")`Restore failed`,
        description: t`Nothing changed in the space. Try again.`,
    },
    partial: {
        title: t.context("label")`Restored in part`,
        description: t`Restore the backup made before to undo it.`,
    },
} as const satisfies Record<string, { readonly title: Message; readonly description?: Message }>;

/** How far a backup or its restore is. */
export type BackupPhase = keyof typeof BACKUP_PHASES;

/** A failure whose reason a person can change: its title, and what to do. */
const BACKUP_FAILURES: Readonly<
    Record<string, { readonly title: Message; readonly description: Message }>
> = {
    DISK_EXHAUSTED: {
        title: t.context("label")`Disk full`,
        description: t`The disk is full. Free some space, then try again.`,
    },
    FILE_INVALID: {
        title: t.context("label")`File damaged`,
        description: t`The file is incomplete or damaged. Choose another one.`,
    },
    REGISTRY_UNAVAILABLE: {
        title: t.context("label")`Registry not reachable`,
        description: t`The registry cannot be reached. Try again later.`,
    },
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

/** What a file can lack. */
export const BACKUP_OMISSION_KINDS = [
    "secret",
    "connection",
    "member",
    "share",
    "installation",
    "release",
    "event",
] as const;

/** What a file can lack by its kind: its title, its count, and why it is missing. */
export const BACKUP_OMISSIONS: Readonly<
    Record<
        (typeof BACKUP_OMISSION_KINDS)[number],
        { readonly title: Message; readonly amount: Message<"count">; readonly reason: Message }
    >
> = {
    secret: {
        title: t.context("label")`passwords`,
        amount: t`${plural(argument("count"), { one: "# password", other: "# passwords" })}`,
        reason: t`Passwords are not in files. Enter them again.`,
    },
    connection: {
        title: t.context("label")`connections`,
        amount: t`${plural(argument("count"), { one: "# connection", other: "# connections" })}`,
        reason: t`Sign-ins are not in files. Connect again.`,
    },
    member: {
        title: t.context("label")`members`,
        amount: t`${plural(argument("count"), { one: "# member", other: "# members" })}`,
        reason: t`Access stays in the other space. Share again.`,
    },
    share: {
        title: t.context("label")`shares`,
        amount: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
        reason: t`Access stays in the other space. Share again.`,
    },
    installation: {
        title: t.context("label")`missing apps`,
        amount: t`${plural(argument("count"), { one: "# app", other: "# apps" })}`,
        reason: t`The app cannot run here, so its objects are left out.`,
    },
    release: {
        title: t.context("label")`apps of another version`,
        amount: t`${plural(argument("count"), { one: "# app", other: "# apps" })}`,
        reason: t`The version here cannot read its objects, so they are left out.`,
    },
    event: {
        title: t.context("label")`events`,
        amount: t`${plural(argument("count"), { one: "# event", other: "# events" })}`,
        reason: t`No app here can read them.`,
    },
};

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

/** What it means for a person that a space does not trust an app. */
export const ISOLATED = t`Isolated from other apps, as its publisher is not verified`;

/** The title of the apps, which people do not know as installations. */
const APPS = t.context("label")`apps`;

/** The title of the content of every repository. */
const CODE = t.context("label")`code`;

/** The title of what belongs to no app and is attached to no object. */
export const BACKUP_OTHER = t.context("label")`settings and other data`;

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
    /** Whether it counts what people do not know. */
    readonly isOther: boolean;
    /** The counts. */
    readonly count: ChangeCount;
}

/** What a restore of a backup changes now. */
const backupComparison = schema.object({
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
            /** The apps that it leaves out, as they cannot run here or read their objects. */
            omitted: schema.array(BackupOmission),
        })
        .nullable(),
});
/** What a restore of a backup changes now. */
export type BackupComparison = schema.Infer<typeof backupComparison>;

/** What a restore of a backup changes now. */
export const BackupComparison = Object.assign(backupComparison, {
    /** List the changes by the kinds that people know, the others last in one. */
    changes(
        { changes, other, resources, file }: BackupComparison,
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

        // count the types, but for the versions of apps, and for the apps of a file
        const rest = [other];
        for (const { added, changed, trashed, deleted, ...type } of changes) {
            const count = { added, changed, deleted: trashed + deleted };
            const isApp = isSame(type, installation);
            const title = isApp ? APPS : titleOf(type);
            if (isSame(type, installationRevision) || (isApp && file !== null)) {
                continue;
            } else if (title === undefined) {
                rest.push(count);
            } else {
                add(ObjectTypeReference.key(type), { title, type, isOther: false, count });
            }
        }

        // count the content of the resources, all code in one
        for (const { type, name, added, changed, deleted } of resources) {
            const isCode = type === gitStorage.name;
            const source = RESOURCES[type] ?? t`${argument("name")}`;
            const title = isCode ? CODE : { ...source, values: { name } };
            const count = { added, changed, deleted };
            add(isCode ? type : `${type} ${name}`, { title, isOther: false, count });
        }

        // count what people do not know
        for (const count of rest.filter((each) => each.added + each.changed + each.deleted > 0)) {
            add("other", { title: BACKUP_OTHER, isOther: true, count });
        }

        return [...listed.values()];
    },
});

/** Report whether a reference is of a type. */
function isSame(type: ObjectTypeReference, object: Pick<ObjectType, "typeReference">): boolean {
    return ObjectTypeReference.key(type) === ObjectTypeReference.key(object.typeReference);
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
            question: t`Restore ${argument("objects")}?`,
            description: t`A backup of now is made first, so you can undo this. The space is closed to everyone until it is done.`,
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
            return isFailed ? "failed" : "copying";
        } else if (isFailed) {
            return condition.reason === BACKUP_INCOMPLETE ? "partial" : "unrestored";
        } else {
            return "copied";
        }
    },

    /** Read why a backup or its restore failed in a few words, absent for another reason. */
    failure(row: Pick<SelectRecord<typeof backup.table>, "conditions">): Message | undefined {
        const condition = row.conditions[READY_CONDITION];

        return condition?.status === "false" ? BACKUP_FAILURES[condition.reason]?.title : undefined;
    },

    /** Read what a person can do about a failure, absent without one. */
    remedy(
        row: Pick<SelectRecord<typeof backup.table>, "copiedAt" | "restore" | "conditions">,
    ): Message | undefined {
        // read the reason that a person can change, unless part of a restore stays
        const phase = BACKUP_PHASES[Backup.phase(row)];
        const reason = row.conditions[READY_CONDITION]?.reason ?? "";
        if (!("description" in phase)) {
            return undefined;
        }

        return phase === BACKUP_PHASES.partial
            ? phase.description
            : (BACKUP_FAILURES[reason] ?? phase).description;
    },

    /** List the counts of the objects that people know, without the apps and the roles. */
    counts({ contents }: Pick<SelectRecord<typeof backup.table>, "contents">): TypeCount[] {
        const others = [installation, installationRevision, role];

        return (contents ?? []).filter(
            (each) => each.count > 0 && !others.some((other) => isSame(each, other)),
        );
    },
};
