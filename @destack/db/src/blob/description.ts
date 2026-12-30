import { schema } from "@destack/schema";
import { Condition } from "../query/condition.ts";

/** What a blob column's row does as its blob is deleted, as SQL's ON DELETE. */
export const BlobDescription = schema.union([
    schema.object({
        /** Delete the row with its blob. */
        onDelete: schema.literal("cascade"),
    }),
    schema.object({
        /** Refuse to delete a blob that a row has, the default. */
        onDelete: schema.literal("restrict").exactOptional(),
        /** The condition on the row's fields, such as being unexpired, absent for always. */
        while: Condition.schema.exactOptional(),
        /** The dotted path to the digests in a JSON object, whose blobs undo can restore. */
        path: schema.string().min(1).exactOptional(),
    }),
]);
/** What a blob column's row does as its blob is deleted, as SQL's ON DELETE. */
export type BlobDescription = schema.Infer<typeof BlobDescription>;
