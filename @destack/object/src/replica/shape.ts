import { ReplicaSet, Subject, type SubscriptionRecord } from "@destack/sync";
import type { RecordImage, Table, TableCondition } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { canonicalize, present, schema } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import {
    EPHEMERAL_PUBLICATION,
    EphemeralParameters,
    EXTERNAL_PUBLICATION,
    QUERIES_PUBLICATION,
    QueriesParameters,
    type ObjectQueryInput,
} from "./replica.ts";

/** How long a live query stays followed once no follower asks: five minutes, Zero's default. */
export const QUERY_TTL = { minutes: 5 } as const;

/** The 64-bit FNV-1a offset basis. */
const FNV_OFFSET = 0xcbf29ce484222325n;

/** The 64-bit FNV-1a prime. */
const FNV_PRIME = 0x100000001b3n;

/** The name the replicas of a store's shapes start with. */
const FOLLOW_REPLICA = "follow";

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
    /** The condition on its rows, every row when absent. */
    readonly where?: TableCondition<From["table"]>;
    /** The other tables its shape reads, whose changes read the shapes again. */
    readonly reads?: readonly Table[];
    /** Read the shape a row follows, absent for a row following none. */
    readonly shape: (
        row: RecordImage<From["table"]>,
        view: Snapshot,
        space: string | undefined,
    ) => Promise<Shape | undefined>;
}

/** The verbs of shapes. */
export const Shape = {
    /** Follow one shape per row of the store's own type, none for some rows. */
    per<From extends ObjectType>(
        from: From,
        options: Pick<RowShape<From>, "where" | "reads" | "shape">,
    ): RowShape {
        return { ...options, from };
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

    /** Read the publication a type's rows replicate through, by its storage. */
    publicationOf(type: ObjectType): string {
        // replicate ephemeral and external rows through their own publications, the rest as queries
        if (type.storage === "ephemeral") {
            return EPHEMERAL_PUBLICATION;
        } else if (type.storage === "external") {
            return EXTERNAL_PUBLICATION;
        }

        return QUERIES_PUBLICATION;
    },

    /** Name the replica of a publication's queries at a scope for a principal. */
    replicaName(publication: string, scope: string, subject?: Subject): string {
        return [
            FOLLOW_REPLICA,
            ...(publication === QUERIES_PUBLICATION ? [] : [publication]),
            scope,
            ...(subject === undefined ? [] : [Subject.key(subject)]),
        ].join(":");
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
                Shape.replicaName(
                    Shape.publicationOf(Shape.typeOf(query, types)),
                    shape.scope,
                    shape.subject,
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
        const publication = Shape.publicationOf(Shape.typeOf(first.query, types));

        // name each query, naming the writer of ephemeral rows
        const named = Object.fromEntries(
            queries.map(({ query }) => [Shape.named(query), query] as const),
        );
        const isEphemeral = publication === EPHEMERAL_PUBLICATION;
        const { target, writerId } = follower;

        return {
            name: Shape.replicaName(publication, scope, subject),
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

    /** Report whether a database's synced replicas follow each query of a shape. */
    async isSynced(
        database: DatabaseConnection,
        shape: Shape,
        types: readonly ObjectType[],
    ): Promise<boolean> {
        // group the queries by the publication they follow through
        const publications = Map.groupBy(shape.queries, (query) =>
            Shape.publicationOf(Shape.typeOf(query, types)),
        );
        const synced = await Promise.all(
            [...publications].map(async ([publication, queries]) => {
                // require a synced replica of the scope
                const name = Shape.replicaName(publication, shape.scope, shape.subject);
                const replicas = new ReplicaSet(database);
                const recorded = await replicas.subscription(name, shape.scope);
                if (recorded === undefined || !(await replicas.isSynced(name, shape.scope))) {
                    return false;
                }

                // require each query among the recorded ones
                const parameters =
                    publication === EPHEMERAL_PUBLICATION ? EphemeralParameters : QueriesParameters;
                const has = parameters.parse(recorded.parameters).queries ?? {};

                return queries.every((query) => {
                    const recordedQuery = has[Shape.named(query)];

                    return (
                        recordedQuery !== undefined &&
                        canonicalize(recordedQuery) === canonicalize(query)
                    );
                });
            }),
        );

        return synced.every((isSynced) => isSynced);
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
