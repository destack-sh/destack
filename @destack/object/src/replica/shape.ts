import { Failure } from "@destack/error";
import {
    replicaPosition,
    ReplicaSet,
    replicaSubscription,
    Subject,
    Subscription,
    type SubscriptionRecord,
} from "@destack/sync";
import type { RecordImage, Table, TableCondition } from "@destack/db";
import type { DatabaseConnection, Snapshot, Watch } from "@destack/db/database";
import { canonicalize, present, schema } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import {
    EPHEMERAL_PUBLICATION,
    EphemeralParameters,
    DurableParameters,
    type ObjectQueryInput,
} from "./replica.ts";

/** How long a live query stays followed once no follower asks: five minutes, Zero's default. */
export const QUERY_TTL = { minutes: 5 } as const;

/** The 64-bit FNV-1a offset basis. */
const FNV_OFFSET = 0xcbf29ce484222325n;

/** The 64-bit FNV-1a prime. */
const FNV_PRIME = 0x100000001b3n;

/** Some queries at one scope. */
export interface Shape {
    /** The scope the rows live in. */
    readonly scope: string;
    /** The queries. */
    readonly queries: readonly ObjectQueryInput[];
    /** The principal the rows are read as, the store's own when absent. */
    readonly subject?: Subject;
}

/** The shapes the rows of one of the store's own types follow, one per row. */
export interface RowShape<From extends ObjectType = ObjectType> {
    /** The store's own type. */
    readonly from: From;
    /** The other tables its shape reads, whose changes read the shapes again. */
    readonly reads?: readonly Table[];
    /** Read one listing's parameters once, binding the condition and the shape to them. */
    readonly bind: (view: Snapshot, space: string | undefined) => Promise<RowBinding<From>>;
}

/** A row shape bound to the parameters of one listing. */
export interface RowBinding<From extends ObjectType = ObjectType> {
    /** The condition on the rows, every row when absent. */
    readonly where: TableCondition<From["table"]> | undefined;
    /** Read the shape a row follows, absent for a row following none. */
    readonly shape: (row: RecordImage<From["table"]>, view: Snapshot) => Promise<Shape | undefined>;
}

/** How a row shape reads its rows and their shapes with one listing's parameters. */
export interface RowShapeOptions<From extends ObjectType, Parameters> {
    /** The other tables its shape reads, whose changes read the shapes again. */
    readonly reads?: readonly Table[];
    /** Read the values one listing's conditions and shapes share, read once per listing. */
    readonly parameters: (view: Snapshot, space: string | undefined) => Promise<Parameters>;
    /** Read the condition on its rows from the listing's parameters, every row when absent. */
    readonly where?: (parameters: Parameters) => TableCondition<From["table"]> | undefined;
    /** Read the shape a row follows, absent for a row following none. */
    readonly shape: (
        row: RecordImage<From["table"]>,
        parameters: Parameters,
        view: Snapshot,
    ) => Promise<Shape | undefined>;
}

/** The verbs of shapes. */
export const Shape = {
    /** Follow one shape per row of the store's own type, none for some rows. */
    per<From extends ObjectType, Parameters>(
        from: From,
        options: RowShapeOptions<From, Parameters>,
    ): RowShape {
        // read the listing's parameters once, then bind the condition and the shape to them
        const { parameters, where, shape } = options;
        const bind = async (
            view: Snapshot,
            space: string | undefined,
        ): Promise<RowBinding<From>> => {
            const read = await parameters(view, space);

            return {
                where: where?.(read),
                shape: (row, rowView) => shape(row, read, rowView),
            };
        };

        return { from, ...(options.reads === undefined ? {} : { reads: options.reads }), bind };
    },

    /** Find a query's type among some types, refusing a type they lack. */
    typeOf(query: ObjectQueryInput, types: readonly ObjectType[]): ObjectType {
        const found = types.find(
            (type) => type.name === query.object && type.package.id === query.package,
        );
        if (found === undefined) {
            throw new TypeError(
                `query of '${query.object}' is invalid: the store does not follow its type`,
            );
        }

        return found;
    },

    /** Build the replica name of a publication's queries for a principal, else the store's own. */
    replicaName(publication: string, subject?: Subject): string {
        return Subscription.replicaName(
            publication,
            subject === undefined ? undefined : Subject.key(subject),
        );
    },

    /** Name a query by its digest and type. */
    named(query: ObjectQueryInput): string {
        return `${digest(canonicalize(query))}:${query.object}`;
    },

    /** Subscribe a follower to some shapes of one replica: one scope, principal and publication. */
    subscription(
        shapes: readonly Shape[],
        types: readonly ObjectType[],
        follower: {
            readonly target: string;
            /** The follower's writer of ephemeral rows, for ephemeral queries. */
            readonly writerId?: string;
        },
    ): SubscriptionRecord {
        // take the one replica the shapes' queries follow through, refusing several
        const queries = shapes.flatMap((shape) => shape.queries.map((query) => ({ shape, query })));
        const replicas = new Set(
            queries.map(({ shape, query }) =>
                ReplicaSet.owner(
                    Shape.replicaName(Shape.typeOf(query, types).publication, shape.subject),
                    shape.scope,
                ),
            ),
        );
        const [first] = queries;
        if (first === undefined || replicas.size > 1) {
            throw new TypeError(
                `subscription of ${replicas.size} replicas is invalid: its shapes must follow one`,
            );
        }
        const { scope, subject } = first.shape;
        const publication = Shape.typeOf(first.query, types).publication;

        // name each query, naming the writer of ephemeral rows
        const named = Object.fromEntries(
            queries.map(({ query }) => [Shape.named(query), query] as const),
        );
        const isEphemeral = publication === EPHEMERAL_PUBLICATION;
        const { target, writerId } = follower;

        return {
            name: Shape.replicaName(publication, subject),
            publication,
            scope,
            target,
            ...(subject === undefined ? {} : { subject }),
            parameters: {
                queries: schema.json().parse(named),
                ...(isEphemeral ? { writerId: present(writerId, "the ephemeral writer") } : {}),
            },
        };
    },

    /** Watch the records `isReady` reads of a publication's replicas, listing a job again. */
    watches(publication: string, subject?: Subject): readonly Watch[] {
        const where = { name: Shape.replicaName(publication, subject) };

        return [
            // watch the first position alone, as each later commit moves only the sequence
            { table: replicaPosition, where, fields: ["log", "epoch"], isListing: true },
            { table: replicaSubscription, where, fields: ["parameters"], isListing: true },
        ];
    },

    /** Report whether a database has every row of a shape, refusing a lasting failure. */
    async isReady(
        database: DatabaseConnection,
        shape: Shape,
        types: readonly ObjectType[],
    ): Promise<boolean> {
        // group the queries by the publication they follow through
        const publications = Map.groupBy(
            shape.queries,
            (query) => Shape.typeOf(query, types).publication,
        );
        const ready = await Promise.all(
            [...publications].map(async ([publication, queries]) => {
                // refuse a replica whose follow failed for good
                const name = Shape.replicaName(publication, shape.subject);
                const replicas = new ReplicaSet(database);
                const failure = replicas.failure(name, shape.scope);
                if (failure !== undefined && !Failure.isTransient(failure)) {
                    throw Failure.error(failure);
                }

                // require a synced replica of the scope
                const recorded = await replicas.subscription(name, shape.scope);
                const origin = await replicas.origin(name, shape.scope);
                if (recorded === undefined || origin === undefined) {
                    return false;
                }

                // refuse a query the source refused
                const parameters =
                    publication === EPHEMERAL_PUBLICATION ? EphemeralParameters : DurableParameters;
                const reflected = parameters.parse(recorded.parameters);
                const refusals = "refusals" in reflected ? (reflected.refusals ?? {}) : {};
                for (const query of queries) {
                    const refusal = refusals[Shape.named(query)];
                    if (refusal !== undefined) {
                        throw Failure.error(refusal);
                    }
                }

                // require each query among the recorded ones
                const has = reflected.queries ?? {};

                return queries.every((query) => {
                    const recordedQuery = has[Shape.named(query)];

                    return (
                        recordedQuery !== undefined &&
                        canonicalize(recordedQuery) === canonicalize(query)
                    );
                });
            }),
        );

        return ready.every(Boolean);
    },

    /** Wait until a database has every row of a shape, refusing a lasting failure. */
    async ready(
        database: DatabaseConnection,
        shape: Shape,
        types: readonly ObjectType[],
        signal: AbortSignal,
    ): Promise<void> {
        // end the wait on a lasting failure
        const replicas = new ReplicaSet(database);
        const failed = new AbortController();
        const publications = new Set(
            shape.queries.map((query) => Shape.typeOf(query, types).publication),
        );
        const { scope } = shape;
        const unwatch = [...publications].map((publication) => {
            // find the publication's replica
            const name = Shape.replicaName(publication, shape.subject);

            // fail on a lasting mark
            const fail = () => {
                const failure = replicas.failure(name, scope);
                if (failure !== undefined && !Failure.isTransient(failure)) {
                    failed.abort(Failure.error(failure));
                }
            };

            // watch the marks, as no commit announces them
            return replicas.watchMarked({ name, scope }, fail);
        });

        // check at each commit
        try {
            await database.log.waitUntil(
                () => Shape.isReady(database, shape, types),
                AbortSignal.any([signal, failed.signal]),
            );
        } finally {
            unwatch.forEach((stop) => stop());
        }
    },
};

/** Digest canonical JSON with 64-bit FNV-1a, as 16 hexadecimal digits. */
function digest(text: string): string {
    let hash = FNV_OFFSET;
    for (const byte of new TextEncoder().encode(text)) {
        hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * FNV_PRIME);
    }

    return hash.toString(16).padStart(16, "0");
}
