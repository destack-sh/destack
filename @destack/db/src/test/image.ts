import { schema } from "@destack/schema";

/** What a test database wrote into a world's image: a SQLite file, or PostgreSQL COPY files. */
export const DatabaseImage = schema.discriminatedUnion("dialect", [
    schema.object({
        /** The dialect. */
        dialect: schema.literal("sqlite"),
        /** The file with the rows. */
        file: schema.string(),
    }),
    schema.object({
        /** The dialect. */
        dialect: schema.literal("postgresql"),
        /** The directory with one COPY file of each table's rows. */
        directory: schema.string(),
        /** The stored columns of each copied table, quoted and listed in declared order. */
        columns: schema.record(schema.string(), schema.string()),
        /** Each sequence's position. */
        sequences: schema.record(
            schema.string(),
            schema.object({
                /** The last value, as text, as PostgreSQL's bigint exceeds a number. */
                value: schema.string(),
                /** Whether the last value was taken, so the next call advances past it. */
                isCalled: schema.boolean(),
            }),
        ),
        /** The log's identity: its log, epoch and scope. */
        log: schema.object({
            /** The log's id. */
            log: schema.string(),
            /** The log's epoch. */
            epoch: schema.string(),
            /** The scope of the log's owner. */
            scope: schema.string(),
        }),
    }),
]);
/** What a test database wrote of itself into a world's image. */
export type DatabaseImage = schema.Infer<typeof DatabaseImage>;
