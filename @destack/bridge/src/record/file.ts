import { schema } from "@destack/schema";

/** A file of a record, at the provider or still to send. */
export const RecordFile = schema.object({
    /** The key in the record. */
    key: schema.string().min(1),
    /** The name. */
    name: schema.string().min(1),
    /** The media type. */
    type: schema.string().min(1),
    /** The size in bytes. */
    size: schema.number().int().nonnegative(),
});
/** A file of a record, at the provider or still to send. */
export type RecordFile = schema.Infer<typeof RecordFile>;
