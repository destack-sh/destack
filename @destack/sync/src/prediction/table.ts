import { defineTable, integer, json, text, textEnum } from "@destack/db";
import { schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { Call } from "../call/index.ts";
import { Subject } from "../call/subject.ts";

/** The states a mutation passes through in the outbox. */
export const MUTATION_STATES = ["queued", "rejected"] as const;

/** A mutation its home refused, which stays in the outbox until its person dismisses it. */
export const Refusal = schema.object({
    /** The mutation's identifier, which also gives when it was made. */
    id: schema.uuidv7(),
    /** The calls the home refused. */
    calls: schema.array(Call),
    /** The installation that acted for the person, absent for the outbox's own. */
    actor: Subject.exactOptional(),
    /** The failure the home recorded. */
    error: Failure,
});
/** A mutation its home refused, which stays in the outbox until its person dismisses it. */
export type Refusal = schema.Infer<typeof Refusal>;

/** The mutations of a client's outbox, in order, with each applied prediction's diff. */
export const mutation = defineTable("mutation", {
    /** The request identifier. */
    id: text("id").primaryKey().validate(schema.uuidv7()),
    /** The party that queued the mutation, such as a browser tab. */
    origin: text("origin").notNull(),
    /** The installation acting for the party, absent for the outbox's own. */
    actor: json("actor", Subject),
    /** The mutation's place in the outbox. */
    position: integer("position").notNull().unique(),
    /** The calls. */
    calls: json("calls", schema.array(Call)).notNull(),
    /** The identifier of the branch the calls are pushed to, absent on the main line. */
    branch: text("branch"),
    /** The mutation's state; its calls change only while queued. */
    state: textEnum("state", MUTATION_STATES).notNull().default("queued"),
    /** The failure the server recorded. */
    error: json("error", Failure),
    /** The predicted changes while applied over the replica, as JSON text, absent when reverted. */
    changes: text("changes"),
    /** The tables the prediction reads or writes while applied, as a JSON array of SQL names. */
    tables: text("tables"),
});

/** The branch a client's replica shows over the main line, with its applied diff. */
export const checkout = defineTable("checkout", {
    /** The one row's key. */
    id: integer("id").primaryKey(),
    /** The identifier of the checked-out branch. */
    branch: text("branch").notNull(),
    /** The branch's applied changes over the replica, as JSON text, absent when reverted. */
    changes: text("changes"),
    /** The tables the branch reads or writes while applied, as a JSON array of SQL names. */
    tables: text("tables"),
});

/** The tables of a client's queue and predictions. */
export const predictionTables = [mutation, checkout] as const;
