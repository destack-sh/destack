import { through } from "@destack/access";
import { sudo } from "@destack/account/authentication";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    expiring,
    field,
    InstallationName,
    InstallationSource,
} from "@destack/object";
import { PackageId } from "@destack/package";
import { Digest, schema } from "@destack/schema";

/** What a backup waits for or how it ended: its snapshot, its file, its restore or a failure. */
export const BACKUP_STATUSES = [
    "pending",
    "ready",
    "exporting",
    "installing",
    "checking",
    "restoring",
    "restored",
    "failed",
] as const;

/** The installations of a space as another space adds them again. */
export const BackupInstallations = schema.array(
    schema.object({
        /** The installation. */
        id: schema.identifier("installation"),
        /** Its name, unique in the space. */
        name: InstallationName,
        /** The installed package. */
        packageId: PackageId,
        /** Where its code comes from. */
        source: InstallationSource,
        /** Whether a person added it, or another installation requires it. */
        kind: schema.enum(["manual", "automatic"]),
    }),
);

/** A copy of a space's objects and files, taken here or read from a file. */
export const backup = defineObject(
    {
        name: "backup",
        plural: "backups",
        title: t`${plural(argument("count"), { one: "backup", other: "backups" })}`,
        snapshot: "none",
        scope: space,
        fields: {
            /** The title a person gave it, absent for none. */
            title: field.string().optional(),
            /** When it is deleted, absent for one retained until a person deletes it. */
            expiresAt: field.time().optional(),

            /** The file it was read from or written to, absent without one. */
            file: field.file().optional().guard({ read: "export" }),
            /** When its file is deleted, a day after an export, absent without one. */
            fileExpiresAt: field.time().optional(),

            /** The digest of the space's snapshot, absent until taken or read. */
            snapshot: field.string(Digest).optional(),
            /** The blobs of the snapshot, which stay stored with the backup. */
            blobs: field.blobs().default([]).hidden(),
            /** The space's installations, which a restore adds to a space without them. */
            installations: field.json(BackupInstallations).default([]),

            /** What it waits for, or how its last step ended. */
            status: field.enum(BACKUP_STATUSES).default("pending"),
            /** Why its last step failed, absent unless it did. */
            failure: field.json(Failure).optional(),
        },
        access: {
            permissions: {
                read: through("scope", "manage"),
                create: through("scope", "manage"),
                write: through("scope", "serve"),
                delete: through("scope", "manage"),
                export: through("scope", "manage"),
                restore: through("scope", "manage"),
            },
            elevated: { delete: sudo, export: sudo, restore: sudo },
        },
        traits: [expiring([{ after: { milliseconds: 0 }, from: "expiresAt" }])],
    },
    (method) => ({
        create: method.create({ fields: ["title", "expiresAt", "file"], isPredicted: false }),
        update: method.update({
            visibility: "package",
            fields: [
                "file",
                "fileExpiresAt",
                "snapshot",
                "blobs",
                "installations",
                "status",
                "failure",
            ],
        }),
        delete: method.delete({ isUndoable: false }),

        /** Write the backup into its file. */
        export: method.mutation({
            title: t.context("action")`Export`,
            icon: "download",
            permission: "export",
            success: t`Export of ${argument("objects")} started`,
            failure: t`Could not export ${argument("objects")}`,
            isPredicted: false,
            isUndoable: false,
        }),

        /** Restore the backup into its empty space. */
        restore: method.mutation({
            title: t.context("action")`Restore`,
            icon: "history",
            permission: "restore",
            question: t`Restore ${argument("objects")}?`,
            success: t`Restore of ${argument("objects")} started`,
            failure: t`Could not restore ${argument("objects")}`,
            isPredicted: false,
            isUndoable: false,
        }),
    }),
);

/** A copy of a space's objects and files. */
export type Backup = SelectRecord<typeof backup.table>;
