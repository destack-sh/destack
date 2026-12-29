import type { SelectRecord } from "@destack/db";
import { schema } from "@destack/schema";
import { defineObject } from "@destack/object";
import { BucketKind } from "@destack/bucket";
import { space } from "@destack/account/object";
import { Lease } from "@destack/resource";
import { FileInput, FileMetadata, FilePage } from "./file.ts";
import { provisioned } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A space's bucket of files: a resource of the bucket kind. */
export const bucket = defineObject(
    {
        name: "bucket",
        plural: "buckets",
        title: t`${plural(argument("count"), { one: "bucket", other: "buckets" })}`,
        restore: "missing",
        scope: space,
        fields: {},
        access: {
            suspended: ["read"],
        },
        traits: [provisioned({ kind: BucketKind })],
    },
    (method) => ({
        // read files, and presign their transfers
        files: method.query({
            title: t.context("action")`List files`,
            isHidden: true,
            permission: "read",
            input: FileInput.files,
            output: FilePage,
        }),
        file: method.query({
            title: t.context("action")`Read file`,
            isHidden: true,
            permission: "read",
            input: FileInput.file,
            output: FileMetadata.nullable(),
        }),
        open: method.query({
            title: t.context("action")`Open`,
            isHidden: true,
            permission: "read",
            input: FileInput.open,
            output: Lease,
        }),
        uploadPart: method.query({
            title: t.context("action")`Upload part`,
            isHidden: true,
            permission: "write",
            isWriting: true,
            input: FileInput.uploadPart,
            output: Lease,
        }),

        // change files, directly or in parts
        remove: method.mutation({
            title: t.context("action")`Remove`,
            icon: "trash",
            permission: "write",
            question: t`Remove the files from ${argument("objects")}?`,
            success: t`Files removed from ${argument("objects")}`,
            failure: t`Could not remove the files from ${argument("objects")}`,
            input: FileInput.remove,
            output: schema.object({}),
            isDestructive: true,
        }),
        createUpload: method.mutation({
            permission: "write",
            input: FileInput.createUpload,
            output: schema.object({ uploadId: schema.string(), key: schema.string() }),
        }),
        completeUpload: method.mutation({
            permission: "write",
            input: FileInput.completeUpload,
            output: FileMetadata,
        }),
        abortUpload: method.mutation({
            permission: "write",
            input: FileInput.abortUpload,
            output: schema.object({}),
        }),
    }),
);

/** A space's bucket of files. */
export type Bucket = SelectRecord<typeof bucket.table>;
