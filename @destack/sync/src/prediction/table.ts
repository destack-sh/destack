import { defineTable, integer, json, text, textEnum } from "@destack/db";
import { schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { Call } from "../call/index.ts";

/** The states a mutation passes through in the outbox, in order. */
export const MUTATION_STATES = ["queued", "sent", "executed", "rejected"] as const;

/** A row an executed mutation's prediction wrote, by table and key. */
export const MutationRow = schema.object({
    /** The row's table, by SQL name. */
    table: schema.string().min(1),
    /** The row's key, as replicas key the rows they include. */
    key: schema.string().min(1),
    /** Whether the prediction removed the row. */
    isRemoved: schema.boolean(),
});
/** A row an executed mutation's prediction wrote, by table and key. */
export type MutationRow = schema.Infer<typeof MutationRow>;

/** A mutation its home refused, which stays in the outbox until its person dismisses it. */
export const Refusal = schema.object({
    /** The mutation's identifier, which also gives when it was made. */
    id: schema.uuidv7(),
    /** The calls the home refused. */
    calls: schema.array(Call),
    /** The failure the home recorded. */
    error: Failure,
});
/** A mutation its home refused, which stays in the outbox until its person dismisses it. */
export type Refusal = schema.Infer<typeof Refusal>;

/** The mutations of a client's outbox, in order. */
export const mutation = defineTable("mutation", {
    /** The request identifier. */
    id: text("id").primaryKey().validate(schema.uuidv7()),
    /** The party that queued the mutation, such as a browser tab. */
    origin: text("origin").notNull(),
    /** The mutation's place in the outbox. */
    position: integer("position").notNull().unique(),
    /** The calls. */
    calls: json("calls", schema.array(Call)).notNull(),
    /** The identifier of the branch the calls are pushed to, absent on the main line. */
    branch: text("branch"),
    /** The mutation's state; its calls change only while queued. */
    state: textEnum("state", MUTATION_STATES).notNull().default("queued"),
    /** The server log of the executed mutation. */
    log: text("log"),
    /** The server log's epoch of the executed mutation. */
    epoch: text("epoch"),
    /** The server log sequence of the mutation's changes. */
    sequence: integer("sequence"),
    /** The rows the prediction wrote, recorded once the server executed the mutation. */
    rows: json("rows", schema.array(MutationRow)),
    /** The failure the server recorded. */
    error: json("error", Failure),
});

/** The predictions applied over a client's replica, one row per layer in the order applied. */
export const layer = defineTable("layer", {
    /** The layer: a queued mutation's identifier, or the checked-out branch's. */
    key: text("key").primaryKey(),
    /** The layer's place in the order applied. */
    position: integer("position").notNull().unique(),
    /** The predicted changes, as JSON text. */
    changes: text("changes").notNull(),
    /** The tables the prediction reads or writes, as a JSON array of SQL names. */
    tables: text("tables").notNull(),
});

/** The branch a client's replica shows over the main line. */
export const checkout = defineTable("checkout", {
    /** The one row's key. */
    id: integer("id").primaryKey(),
    /** The identifier of the checked-out branch. */
    branch: text("branch").notNull(),
});

/** The tables of a client's queue and predictions. */
export const predictionTables = [mutation, layer, checkout] as const;
