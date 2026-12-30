import type { Deriver } from "@destack/identity";
import { schema } from "@destack/schema";

/** The label of a space's S3 secret, distinct from every other key its root secret derives. */
const LABEL = { label: "@destack/bucket/s3-secret", context: "" } as const;

/** An S3 access key, its secret, and an optional temporary session token. */
const s3Credentials = schema.object({
    /** The public access key identifier. */
    accessKeyId: schema.string().min(1),
    /** The secret signing key. */
    secretAccessKey: schema.string().min(1),
    /** Optional STS / IMDSv2 session token for temporary credentials. */
    sessionToken: schema.string().min(1).exactOptional(),
});

/** An S3 access key and its secret. */
export const S3Credentials = Object.assign(s3Credentials, {
    /** Derive a space's credentials from its root secret. */
    async derive(root: Pick<Deriver, "derive">, space: string): Promise<S3Credentials> {
        return { accessKeyId: space, secretAccessKey: (await root.derive(LABEL)).toHex() };
    },
});

/** An S3 access key and its secret. */
export type S3Credentials = schema.Infer<typeof s3Credentials>;
