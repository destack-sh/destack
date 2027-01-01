import { file } from "@destack/object";
import { canonicalize, type DigestCrypto, Identifier, schema, type Uuid } from "@destack/schema";

/** The namespace of the identifiers of files. */
const FILE_NAMESPACE: Uuid = "be46fee6-d015-4e4f-918d-afa429b812c8";

/** A file of a record, at the provider or still to send. */
export const RecordFile = Object.assign(
    schema.object({
        /** The key in the record. */
        key: schema.string().min(1),
        /** The name. */
        name: schema.string().min(1),
        /** The media type. */
        type: schema.string().min(1),
        /** The size in bytes. */
        size: schema.number().int().nonnegative(),
        /** The Content-ID by which the HTML shows the file, absent for none. */
        contentId: schema.string().min(1).exactOptional(),
    }),
    {
        /** Derive the identifier of the file that `record.load` stores. */
        async identifier(
            recordId: string,
            key: string,
            crypto: DigestCrypto,
        ): Promise<ReturnType<typeof file.identifier>> {
            const parts = canonicalize([recordId, key]);

            return file.identifier(
                await Identifier.hash(file.identity, FILE_NAMESPACE, parts, crypto),
            );
        },
    },
);
/** A file of a record, at the provider or still to send. */
export type RecordFile = schema.Infer<typeof RecordFile>;
