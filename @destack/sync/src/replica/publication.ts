import {
    and,
    defineTable,
    eq,
    integer,
    isNull,
    json,
    lt,
    ne,
    or,
    type Select,
    sql,
    text,
    LogPosition,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { canonicalize, Duration, type JsonObject, JsonValue, schema } from "@destack/schema";
import { SyncError } from "../error/index.ts";
import { Subject } from "../call/subject.ts";
import type { Page } from "../query/index.ts";
import type { Replica } from "./replica.ts";

/** A publication's parameters in JSON form. */
const PARAMETERS = schema.jsonObject();

/** A follower's subscription to a publication over a scope, from the position it arrived at. */
const subscriptionSchema = schema.object({
    /** The replica's name, shared with a relaying source's replica. */
    name: schema.string().min(1),
    /** The publication the replica follows. */
    publication: schema.string().min(1),
    /** The replicated scope. */
    scope: schema.string().min(1),
    /** The scope the replica is for, whose principal the source decides the rows for. */
    target: schema.string().min(1),
    /** The principal the source decides the rows for on the follower's behalf. */
    subject: Subject.exactOptional(),
    /** The publication's parameters, which its declaration parses. */
    parameters: PARAMETERS,
    /** The follower's log position when it chose the parameters, the latest of a log kept. */
    revision: LogPosition,
    /** The log position the replica arrived at, absent before its first snapshot. */
    after: LogPosition.exactOptional(),
    /** The parameters the replica reflects at its position, if other than the subscribed. */
    previous: PARAMETERS.exactOptional(),
    /** The digest of the access the replica's rows were decided by, which a resume must match. */
    access: schema.string().min(1).exactOptional(),
    /** How often merged pages arrive, absent for one page per change. */
    refresh: schema.object({ every: Duration }).exactOptional(),
    /** The follower's log as a replication origin, which the source never publishes back to. */
    origin: schema.string().min(1).exactOptional(),
    /** The position of the source's log the follower waits for. */
    waiting: LogPosition.exactOptional(),
    /** The follower's queued mutation ids, checked against a snapshot's start position. */
    pending: schema.array(schema.string().min(1)).exactOptional(),
});
/** A follower's subscription to a publication over one scope, from the position it arrived at. */
export type Subscription = schema.Infer<typeof subscriptionSchema>;

/** A subscription as a listing decides it and a replica records it, without resumption. */
export const SubscriptionRecord = subscriptionSchema.omit({
    revision: true,
    after: true,
    previous: true,
    access: true,
    refresh: true,
    origin: true,
    waiting: true,
    pending: true,
});
/** A subscription as a listing decides it and a replica records it. */
export type SubscriptionRecord = schema.Infer<typeof SubscriptionRecord>;

/** The subscriptions a source's followers request. */
export const subscriptionTable = defineTable(
    "subscription",
    {
        /** The replica's name. */
        name: text("name").primaryKey(),
        /** The replicated scope. */
        scope: text("scope").primaryKey(),
        /** The scope the replica is for. */
        target: text("target").primaryKey(),
        /** The publication's parameters the follower requests. */
        parameters: json("parameters", schema.jsonObject()).notNull(),
        /** The follower's log when it chose the parameters. */
        revisionLog: text("revision_log").notNull(),
        /** The follower's log epoch when it chose the parameters. */
        revisionEpoch: text("revision_epoch").notNull(),
        /** The follower's log sequence when it chose the parameters. */
        revisionSequence: integer("revision_sequence").notNull(),
        /** The key of the principal requesting the subscription. */
        caller: text("caller").primaryKey(),
        /** The source's log the follower last waited for, absent before any wait. */
        waitingLog: text("waiting_log"),
        /** The source's log epoch the follower last waited for. */
        waitingEpoch: text("waiting_epoch"),
        /** The source's log sequence the follower last waited for. */
        waitingSequence: integer("waiting_sequence"),
    },
    { snapshot: "none" },
);

/** A follower's request as its source records it. */
export type SubscriptionRequest = Select<typeof subscriptionTable>;

/** A follower's subscription and the requests it records at its source. */
export const Subscription = Object.assign(subscriptionSchema, {
    /** Build a replica's name: its publication, then the follower it is for, if it has one. */
    replicaName(publication: string, follower?: string): string {
        return follower === undefined ? publication : `${publication}/${follower}`;
    },

    /** Record a caller's request unless its source has it or a later one, reporting a write. */
    async request(
        database: DatabaseConnection,
        subscription: Subscription,
        caller: string,
    ): Promise<boolean> {
        // take the request at its revision, a follower's other log or epoch replacing what it recorded
        const { name, scope, target, revision } = subscription;
        const parameters = Subscription.canonical(subscription.parameters);
        const revised = {
            revisionLog: revision.log,
            revisionEpoch: revision.epoch,
            revisionSequence: revision.sequence,
        };
        const row = { name, scope, target, caller, parameters, ...revised };
        const written = await database
            .insert(subscriptionTable)
            .values(row)
            .onConflictDoUpdate({
                target: [
                    subscriptionTable.name,
                    subscriptionTable.scope,
                    subscriptionTable.target,
                    subscriptionTable.caller,
                ],
                set: { parameters, ...revised },
                setWhere: or(
                    ne(subscriptionTable.revisionLog, revision.log),
                    ne(subscriptionTable.revisionEpoch, revision.epoch),
                    lt(subscriptionTable.revisionSequence, revision.sequence),
                    and(
                        eq(subscriptionTable.revisionSequence, revision.sequence),
                        ne(subscriptionTable.parameters, parameters),
                    ),
                ),
            })
            .returning({ name: subscriptionTable.name });

        // record a later position the follower waits for, which its streams publish at once
        const { waiting } = subscription;
        const waited =
            waiting === undefined
                ? []
                : await database
                      .update(subscriptionTable)
                      .set({
                          waitingLog: waiting.log,
                          waitingEpoch: waiting.epoch,
                          waitingSequence: waiting.sequence,
                      })
                      .where(
                          and(
                              eq(subscriptionTable.name, name),
                              eq(subscriptionTable.scope, scope),
                              eq(subscriptionTable.target, target),
                              eq(subscriptionTable.caller, caller),
                              or(
                                  isNull(subscriptionTable.waitingSequence),
                                  ne(subscriptionTable.waitingLog, waiting.log),
                                  ne(subscriptionTable.waitingEpoch, waiting.epoch),
                                  lt(subscriptionTable.waitingSequence, waiting.sequence),
                              ),
                          ),
                      )
                      .returning({ name: subscriptionTable.name });

        return written.length > 0 || waited.length > 0;
    },

    /** Read parameters with their keys in canonical order, so equal ones store as equal text. */
    canonical(parameters: JsonObject): JsonObject {
        return JsonValue.object(JSON.parse(canonicalize(parameters)));
    },

    /** Read the recorded requests of some keys in one statement. */
    async requests(
        database: DatabaseConnection,
        keys: readonly RequestKey[],
    ): Promise<SubscriptionRequest[]> {
        const matching = keys.map((key) =>
            and(
                eq(subscriptionTable.name, key.name),
                eq(subscriptionTable.scope, key.scope),
                eq(subscriptionTable.target, key.target),
                eq(subscriptionTable.caller, key.caller),
            ),
        );

        return await database
            .select()
            .from(subscriptionTable)
            .where(or(sql`FALSE`, ...matching));
    },

    /** Name a request by its key, canonically. */
    key(key: RequestKey): string {
        return canonicalize([key.name, key.scope, key.target, key.caller]);
    },
});

/** A request's key: the replica, the scope it replicates, the scope it is for and its caller. */
export type RequestKey = Pick<SubscriptionRequest, "name" | "scope" | "target" | "caller">;

/** Where a replica resumes its subscription, and the origin it follows as. */
export type Resumption = Pick<Subscription, "after" | "previous" | "access" | "origin" | "pending">;

/** Who a publication's replica is for, which authorizes its followers and decides its rows. */
export const PublicationAudience = schema.enum(["contained", "reader", "caller"]);
/** Who a publication's replica is for, which authorizes its followers and decides its rows. */
export type PublicationAudience = schema.Infer<typeof PublicationAudience>;

/** A publication a server streams and follows: its audience and the replicas it builds. */
export interface Publication {
    /** The publication's name, as subscriptions give it. */
    readonly name: string;
    /** Whose access decides the rows. */
    readonly audience: PublicationAudience;
    /** Build the replica a subscription follows. */
    readonly replica: (subscription: SubscriptionRecord) => Replica;
    /** Read a subscription's parameters by the publication's schema, refusing invalid ones. */
    readonly read: <Requested extends SubscriptionRecord>(subscription: Requested) => Requested;
}

/** A declared publication, with the typed subscriptions of its parameters. */
export interface PublicationOf<Parameters> extends Publication {
    /** Build a subscription to the publication for typed parameters. */
    subscription(
        subscription: Omit<SubscriptionRecord, "publication" | "parameters"> & {
            readonly parameters: Parameters;
        },
    ): SubscriptionRecord;
}

/** Declare a publication: its name, parameter schema, audience and the replica they build. */
export function definePublication<Parameters extends object>(definition: {
    /** The publication's name. */
    readonly name: string;
    /** The schema of its parameters. */
    readonly parameters: schema.Schema<Parameters>;
    /** Whose access decides the rows. */
    readonly audience: PublicationAudience;
    /** Build the replica of a scope for parsed parameters. */
    readonly replica: (request: {
        readonly name: string;
        readonly scope: string;
        readonly target: string;
        readonly parameters: Parameters;
    }) => Replica;
}): PublicationOf<Parameters> {
    // read a subscription's parameters into their canonical form, refusing invalid ones
    const read = <Requested extends SubscriptionRecord>(subscription: Requested): Requested => ({
        ...subscription,
        parameters: PARAMETERS.parse(parseParameters(definition, subscription.parameters)),
    });

    return {
        name: definition.name,
        audience: definition.audience,
        replica: (request) =>
            definition.replica({
                name: request.name,
                scope: request.scope,
                target: request.target,
                parameters: parseParameters(definition, request.parameters),
            }),
        subscription: (subscription) => read({ ...subscription, publication: definition.name }),
        read,
    };
}

/** Parse a subscription's parameters by its publication, refusing invalid ones as the caller's. */
function parseParameters<Parameters>(
    definition: { readonly name: string; readonly parameters: schema.Schema<Parameters> },
    parameters: unknown,
): Parameters {
    const parsed = definition.parameters.safeParse(parameters);
    if (!parsed.success) {
        throw SyncError.of(
            "PARAMETERS_INVALID",
            `publication '${definition.name}' is invalid: its parameters do not match: '${schema.describeIssues(parsed.error.issues)}'`,
        );
    }

    return parsed.data;
}

/** Serves a replica's subscriptions one step closer to its rows' home. */
export interface Publisher {
    /** Wait until a dormant source is ready to stream a resumed subscription. */
    readonly wait?: (subscription: Subscription, signal: AbortSignal) => Promise<void>;
    /** Stream a subscription's pages from its position, or a snapshot without one. */
    readonly stream: (subscription: Subscription, signal: AbortSignal) => AsyncIterable<Page>;
    /** Record a subscription's request at its source: its parameters and its ask. */
    readonly request: (subscription: Subscription) => Promise<void>;
}
