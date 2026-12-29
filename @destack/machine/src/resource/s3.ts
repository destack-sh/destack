import { and, eq } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { schema } from "@destack/schema";
import type { CatalogueBucketHost } from "@destack/bucket/catalogue";
import { bucket } from "@destack/installation/object";
import { S3Server } from "@destack/bucket/s3";
import type { Environment } from "@destack/environment";

/** Serve a machine's buckets over S3. */
export function serveS3(
    host: CatalogueBucketHost,
    database: DatabaseConnection,
    environment: Pick<Environment, "clock" | "crypto" | "random" | "telemetry">,
): S3Server {
    return new S3Server({
        region: host.region,
        environment,
        // read the credentials of the space an access key identifies
        credentials: async (accessKeyId) => {
            const space = schema.identifier("space").safeParse(accessKeyId);

            return space.success ? host.credentials(space.data) : undefined;
        },
        open: async (name, accessKeyId) => {
            // refuse a name no bucket takes and a key no space signs with
            const bucketId = schema.identifier("bucket").safeParse(name);
            const space = schema.identifier("space").safeParse(accessKeyId);
            if (!bucketId.success || !space.success) {
                return undefined;
            }

            // open a bucket of the signing space, refusing another space's
            const [found] = await database
                .select({ id: bucket.table.id })
                .from(bucket.table)
                .where(and(eq(bucket.table.id, bucketId.data), eq(bucket.table.scope, space.data)));

            return found === undefined ? undefined : host.named(name);
        },
    });
}
