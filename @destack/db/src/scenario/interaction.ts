import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A step of a database world: writes and reads of notes, log transactions and blobs. */
export const DatabaseStep = schema.union([
    schema.object({
        /** Insert notes in one database transaction: how many. */
        insert: schema.object({ rows: schema.number().int().positive() }),
    }),
    schema.object({
        /** Read the next note in turn, a page of notes, a point-in-time snapshot, or the log. */
        read: schema.object({
            limit: schema.number().int().positive().exactOptional(),
            source: schema.enum(["table", "snapshot", "log"]).exactOptional(),
        }),
    }),
    schema.object({
        /** Update the note inserted last by its key. */
        update: schema.object({}),
    }),
    schema.object({
        /** Insert a note in one optimistic transaction over the log. */
        transact: schema.object({}),
    }),
    schema.object({
        /** Store one blob or a batch of blobs of some bytes. */
        store: schema.object({
            bytes: schema.number().int().positive(),
            count: schema.number().int().positive().exactOptional(),
        }),
    }),
    schema.object({
        /** Fetch the next stored blob in turn. */
        fetch: schema.object({}),
    }),
]);
/** A step of a database world. */
export type DatabaseStep = schema.Infer<typeof DatabaseStep>;

/** An observation of a database world: how many notes it keeps or blobs it stores. */
export const DatabaseObservation = schema.object({
    /** Count the notes or the stored blobs. */
    count: schema.enum(["notes", "blobs"]),
});
/** An observation of a database world. */
export type DatabaseObservation = schema.Infer<typeof DatabaseObservation>;

/** The interaction of database worlds, which the database's driver plays. */
export const databaseInteraction = defineInteraction<
    DatabaseStep,
    DatabaseObservation,
    Record<string, never>
>({
    name: "database",
    step: DatabaseStep,
    observation: DatabaseObservation,
    globals: schema.object({}),
    runtime: "any",
});
