import { Message } from "@destack/locale";
import { canonicalize, Digest, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { Caller, Explanation, Manager } from "@destack/access";
import { DeclarationName, graph, PackageVersion, PackageId } from "@destack/package";
import { InstallationName } from "../installation/name.ts";
import { Location } from "../address/address.ts";
import { SearchRequest, SearchResult } from "../client/search.ts";
import { Expression, Condition, OrderBy, Scalar, FindOptions, LogPosition } from "@destack/db";
import { eventIterator, Procedure } from "../procedure/index.ts";
import {
    Watermark,
    Call,
    Mutation,
    ObjectReference,
    ObjectTypeReference,
    Page,
    Aggregate,
    MutationOutcome,
    Subscription,
    AccessName,
    Subject,
} from "@destack/sync";
import { ObjectPhase } from "../object/lifecycle.ts";
import type { ObjectType } from "../object/object.ts";

/** The package defining the store procedures. */
const DEFINING_PACKAGE = PackageVersion.of(import.meta.destack.package);

/** The identifier of a version of an object: a checkpoint, or what a revision left. */
export const VersionId = schema.union([
    schema.identifier("checkpoint"),
    schema.identifier("revision"),
]);
/** The identifier of a version of an object: a checkpoint, or what a revision left. */
export type VersionId = schema.Infer<typeof VersionId>;

/** A moment a read sees: a log position, a checkpoint, or what a revision left. */
export const ReadMoment = schema.union([LogPosition, VersionId]);
/** A moment a read sees: a log position, a checkpoint, or what a revision left. */
export type ReadMoment = schema.Infer<typeof ReadMoment>;

/** The view a read sees: a moment, a branch over the main line, or both. */
export const ViewFields = {
    /** The moment the read sees, the latest when absent. */
    at: ReadMoment.exactOptional(),
    /** The branch whose rows the read sees over the main line, absent for the main line. */
    branch: schema.string().min(1).exactOptional(),
};

/** A page a store streams, the first with the packages of its types. */
export const ObjectStorePage = Page.extend({
    packages: schema.array(PackageVersion).exactOptional(),
});
/** A page a store streams, the first with the packages of its types. */
export type ObjectStorePage = schema.Infer<typeof ObjectStorePage>;

/** The fields of a relation query as servers follow it, without client-selected columns. */
const RelationFields = {
    /** Values computed from each row's fields and relations, read like fields. */
    extras: schema.record(schema.string().min(1), Expression.schema).exactOptional(),
    /** The condition the rows meet, over their logged fields. */
    where: Condition.schema.exactOptional(),
    /** How the rows sort, completed by their identifier. */
    orderBy: OrderBy.schema.exactOptional(),
    /** The most rows selected, per selected row for an include. */
    limit: schema.number().int().positive().exactOptional(),
    /** The related rows each row includes, by relation. */
    with: schema
        .lazy(() =>
            schema.record(schema.string(), schema.union([schema.literal(true), RelationQuery])),
        )
        .exactOptional(),
};

/** The query of a relation's rows. */
const RelationQuery: schema.Schema<FindOptions> = schema.lazy(() => schema.object(RelationFields));

/** The fields of a query of one object type's rows, or of aggregates of them. */
export const QueryFields = {
    ...RelationFields,
    /** Which trashed rows of a trashable type to select, none by default. */
    deleted: schema.enum(["exclude", "include", "only"]).exactOptional(),
    /** Which archived rows of an archivable type to select, none by default. */
    archived: schema.enum(["exclude", "include", "only"]).exactOptional(),
    /** Which template rows of a templated type to select, none by default. */
    templates: schema.enum(["exclude", "include", "only"]).exactOptional(),
    /** The enums whose every value has the limit for its rows, one limit for all by default. */
    limitBy: schema.array(schema.string().min(1)).min(1).exactOptional(),
    /** Aggregates of the rows, replicated instead of the rows. */
    aggregate: Aggregate.exactOptional(),
    /** The permission the caller also has on each row, by its name on the type. */
    permission: schema.string().min(1).exactOptional(),
};

/** One aggregate group a list measures. */
const GroupSchema = schema.object({
    /** The group's values in their JSON form, by field. */
    group: schema.record(schema.string(), Scalar),
    /** The group's measures by name. */
    values: schema.record(schema.string(), Scalar),
});

/** What a list returns beside its rows. */
export const ListFields = {
    /** Each row's extras, by row identifier. */
    extras: schema.record(schema.string(), schema.record(schema.string(), Scalar)).exactOptional(),
    /** The records the rows' relations include, and each object's relations. */
    included: schema
        .object({
            /** The included records, each once, by identifier. */
            records: schema.record(schema.string(), schema.jsonObject()),
            /** Each object's relations: none, one or several identifiers. */
            relations: schema.record(
                schema.string(),
                schema.record(
                    schema.string(),
                    schema.union([schema.null(), schema.string(), schema.array(schema.string())]),
                ),
            ),
        })
        .exactOptional(),
    /** The groups of an aggregate query. */
    groups: schema.array(GroupSchema).exactOptional(),
};

/** The most mutations one push sends: at 1 to 5 ms each, about half a second. */
export const PUSH_MUTATIONS = 100;

/** The most bytes of one push in a request of its own: 8 MiB, as a part of a file has. */
export const PUSH_BYTES = 8 * 1024 * 1024;

/** The most object types one description request lists: every type of a large platform. */
export const DESCRIBED_TYPES = 1000;

/** The object types to describe, without those the asker knows. */
export const ObjectTypeRequest = schema.object({
    /** The object types to describe, every served one when absent. */
    types: schema.array(ObjectTypeReference).max(DESCRIBED_TYPES).exactOptional(),
    /** The keys of the types the asker knows, which the answer leaves out. */
    known: schema.array(schema.string()).max(DESCRIBED_TYPES).exactOptional(),
});

/** The object types to describe, without those the asker knows. */
export type ObjectTypeRequest = schema.Infer<typeof ObjectTypeRequest>;

/** A type's entry in a store's catalog: how a client routes to it, without its definition. */
export const ObjectTypeEntry = Object.assign(
    schema.object({
        /** The package defining the type. */
        packageId: PackageId,
        /** The type's name, its singular. */
        type: schema.string().min(1),
        /** The name of the package defining the type, such as @example/notes. */
        packageName: schema.string().min(1),
        /** The type's plural, which lists its objects. */
        plural: schema.string().min(1),
        /** The prefix of its objects' identifiers. */
        identity: schema.string().min(1),
        /** The names of the scope types its objects live in, none for objects in any scope. */
        levels: schema.array(schema.string().min(1)),
        /** Whether a key of its own addresses an object, beside its identifier. */
        isKeyed: schema.boolean(),
        /** Whether people see its objects by a title and an icon, as the types they work with. */
        isPresentable: schema.boolean(),
        /** Whether others find its objects by an address, omitted for no. */
        isAddressable: schema.literal(true).exactOptional(),
    }),
    {
        /** Describe a type's entry. */
        of(type: ObjectType): ObjectTypeEntry {
            const scopes = [type.scope].flat();

            return {
                ...type.typeReference,
                packageName: type.package.name,
                plural: type.plural,
                identity: type.identity,
                levels: scopes.map((scope) => (typeof scope === "string" ? scope : scope.name)),
                isKeyed: type.keyed !== undefined,
                isPresentable: type.declared.presentable !== undefined,
                ...(type.declared.addressable === undefined ? {} : { isAddressable: true }),
            };
        },
    },
);
/** A type's entry in a store's catalog. */
export type ObjectTypeEntry = schema.Infer<typeof ObjectTypeEntry>;

/** A package a store serves: as a builtin or at an installation, from a build. */
export const PackageImplementationDescription = schema.object({
    /** The package. */
    packageId: PackageId,
    /** The package's description, absent for one that declares none. */
    description: Message.exactOptional(),
    /** The scope serving it. */
    scope: schema.string(),
    /** The installation serving it, null for a builtin. */
    installation: schema
        .object({
            /** The installation. */
            id: schema.identifier("installation"),
            /** Its name in the space, its address there. */
            name: InstallationName,
        })
        .nullable(),
    /** The digest of its build, where clients read its declarations. */
    build: Digest,
    /** The object types it lists, its own and those of other packages it serves. */
    types: schema.array(ObjectTypeEntry),
    /** The object types it declares actions on, omitted only by legacy descriptions. */
    actions: schema.array(ObjectTypeReference).exactOptional(),
    /** The declaration kinds its build contains, omitted only by legacy descriptions. */
    kinds: schema
        .array(
            schema.object({
                kindPackageId: PackageId,
                kind: schema.string(),
            }),
        )
        .exactOptional(),
});
/** A package a store serves. */
export type PackageImplementationDescription = schema.Infer<
    typeof PackageImplementationDescription
>;

/** What a store serves: its packages with their builds, and the digest of the list. */
export const StoreDescription = schema.object({
    /** The digest of the packages, which changes when they change. */
    digest: Digest,
    /** The packages the store serves. */
    packages: schema.array(PackageImplementationDescription),
});
/** What a store serves. */
export type StoreDescription = schema.Infer<typeof StoreDescription>;

/** The identifier an object client generates for itself as the writer of its ephemeral objects. */
export const WriterId = schema.string().min(1).max(64);

/** A query of one object type's rows in the scope a replica follows, or in every scope. */
export interface ObjectQueryInput extends FindOptions {
    /** The object type, by name. */
    readonly object: string;
    /** The package declaring the type, telling apart packages' types that share a name. */
    readonly package: PackageId;
    /** The scope the query reads, `-` for every scope. */
    readonly scope?: string;
    /** Which trashed rows of a trashable type to select, none by default. */
    readonly deleted?: "exclude" | "include" | "only";
    /** Which archived rows of an archivable type to select, none by default. */
    readonly archived?: "exclude" | "include" | "only";
    /** Which template rows of a templated type to select, none by default. */
    readonly templates?: "exclude" | "include" | "only";
    /** The enums whose every value has the limit for its rows, one limit for all by default. */
    readonly limitBy?: readonly string[];
    /** Aggregates of the rows, replicated instead of the rows. */
    readonly aggregate?: Aggregate;
    /** The permission the caller also has on each row, by its name on the type. */
    readonly permission?: string;
}

/** A query of one object type's rows in the scope a replica follows, or in every scope. */
const objectQueryInput: schema.Schema<ObjectQueryInput> = schema.object({
    object: schema.string().min(1),
    package: PackageId,
    scope: schema.string().min(1).exactOptional(),
    ...QueryFields,
});

/** A query of one object type's rows in the scope a replica follows, or in every scope. */
export const ObjectQueryInput = Object.assign(objectQueryInput, {
    /** Report whether a followed query's rows include every row another query reads. */
    contains(followed: ObjectQueryInput, query: ObjectQueryInput): boolean {
        // compare what decides the rows besides the condition, relations, order, limit and aggregate
        const {
            where: _where,
            orderBy: _orderBy,
            limit: _limit,
            limitBy: _limitBy,
            with: _with,
            aggregate: _aggregate,
            ...kind
        } = query;
        const {
            where: _followedWhere,
            orderBy: _followedOrder,
            limit: _followedLimit,
            limitBy: _followedLimitBy,
            with: _followedWith,
            aggregate: followedAggregate,
            ...followedKind
        } = followed;
        const isAlike = canonicalize(kind) === canonicalize(followedKind);

        // require a followed query that contains the query
        return isAlike && followedAggregate === undefined && FindOptions.contains(followed, query);
    },
});

/** The publication of a scope's durable objects, events and local objects. */
export const DURABLE_PUBLICATION = "durable";

/** The publication of a scope's ephemeral objects a client follows. */
export const EPHEMERAL_PUBLICATION = "ephemeral";

/** The publication of a scope's external objects a caller follows. */
export const EXTERNAL_PUBLICATION = "external";

/** A publication object rows replicate through. */
export type ObjectPublication =
    | typeof DURABLE_PUBLICATION
    | typeof EPHEMERAL_PUBLICATION
    | typeof EXTERNAL_PUBLICATION;

/** The publication of the access rows a caller's checks read in a scope's chain. */
export const ACCESS_PUBLICATION = "access";

/** The parameters of the durable objects publication: named queries, else every listed type. */
export const DurableParameters = schema.object({
    /** The named queries, every durable table without them. */
    queries: schema.record(schema.string(), ObjectQueryInput).exactOptional(),
    /** The source's refusal of each named query it leaves out, in the parameters it sends back. */
    refusals: schema.record(schema.string(), Failure).exactOptional(),
});
/** The parameters of the durable objects publication. */
export type DurableParameters = schema.Infer<typeof DurableParameters>;

/** The parameters of the ephemeral objects publication: queries, and the rows' writer. */
export const EphemeralParameters = DurableParameters.extend({ writerId: WriterId });

/** The outcomes of a push and the watermark with their changes. */
export const PushResult = schema.object({
    /** The outcome of each mutation the receiver ran, in the order pushed. */
    outcomes: schema.array(MutationOutcome),
    /** The mutations a queueing receiver, such as a device, took to run later. */
    queued: schema.array(schema.string()),
    /** The receiver's log position with every ran or queued mutation's changes. */
    watermark: Watermark,
});
/** The outcomes of a push and the watermark with their changes. */
export type PushResult = schema.Infer<typeof PushResult>;

/** The position a target's replica reached once it applied pushed pages. */
export const ApplyResult = schema.object({
    /** The position the replica reflects, absent before its first page. */
    position: LogPosition.exactOptional(),
});
/** The position a target's replica reached once it applied pushed pages. */
export type ApplyResult = schema.Infer<typeof ApplyResult>;

/** An object to read permissions on, or a new one in the scope without an id. */
export const PermissionTarget = ObjectReference.extend({
    /** The object, null for a new one. */
    id: schema.string().min(1).nullable(),
});
/** An object to read permissions on, or a new one in the scope without an id. */
export type PermissionTarget = schema.Infer<typeof PermissionTarget>;

/** What a caller may do on one object. */
export const PermissionDecision = schema.object({
    /** The names of the permissions the caller has. */
    permissions: schema.array(schema.string().min(1)),
    /** The object's lifecycle phase, live for a new one. */
    phase: ObjectPhase,
    /** The columns of the object's manager, which decide methods and fields, null without one. */
    manager: schema
        .object({
            /** The installation whose code manages the object. */
            managerInstallationId: schema.identifier("installation"),
            /** The managing object, null for a declaration. */
            managerObject: Manager.schema.shape.object.nullable(),
            /** The declared fields the manager detached. */
            detachedFields: schema.array(schema.string()),
        })
        .nullable(),
});
/** What a caller may do on one object. */
export type PermissionDecision = schema.Infer<typeof PermissionDecision>;

/**
 * What an action requires: a permission, and what its object's phase and manager allow.
 *
 * With a child and without an id, whether they may add the child to any object of the type.
 */
export interface PermissionCheck extends PermissionTarget {
    /** The permission's name. */
    readonly permission: string;
    /** The type of the child it adds to the object. */
    readonly child?: ObjectTypeReference;
    /** The method it calls on the object, which what manages the object may decide in its place. */
    readonly method?: string;
    /** The one field it sets, absent for the method's own. */
    readonly field?: string;
}

/** A check of one permission on one object, with why it holds or fails. */
export const CheckRequest = schema.object({
    /** The scope with the object. */
    scope: schema.string().min(1),
    /** The object to check. */
    object: ObjectReference.omit({ scope: true }),
    /** The permission to check, reading by default. */
    permission: AccessName.exactOptional(),
    /** The subject to check, the caller by default. */
    subject: Subject.exactOptional(),
    /** The principal acting for the subject through its grant, such as an installation. */
    actor: Subject.exactOptional(),
});
/** A check of one permission on one object. */
export type CheckRequest = schema.Infer<typeof CheckRequest>;

/** The procedures a client replica or a database replicating the served one uses. */
export const objectStoreProcedures = {
    push: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The scope the mutations change. */
                scope: schema.string().min(1),
                /** The mutations, in the order the client committed them. */
                mutations: schema.array(Mutation).min(1).max(PUSH_MUTATIONS),
                /** The client instance writing ephemeral objects. */
                writerId: WriterId.exactOptional(),
                /** The pushing node's log, under which a queueing receiver publishes outcomes. */
                origin: schema.string().min(1).exactOptional(),
                /** Whether they waited in a queue, whose elevated calls the home refuses. */
                isQueued: schema.boolean(),
            }),
        )
        .output(PushResult),
    watermark: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The scope whose watermark to read. */
                scope: schema.string().min(1),
                /** The watermarks of enclosing scopes' homes the replica waits for. */
                homes: schema.array(Watermark),
            }),
        )
        .output(Watermark),
    call: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The scope the call reads. */
                scope: schema.string().min(1),
                /** The call of a reading method. */
                call: Call,
            }),
        )
        .output(schema.json()),
    watch: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The scope the call reads. */
                scope: schema.string().min(1),
                /** The call to stream: a streaming method, or a list. */
                call: Call,
            }),
        )
        .output(eventIterator(schema.json())),
    broadcast: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The scope with the object. */
                scope: schema.string().min(1),
                /** The object whose readers receive the event. */
                object: ObjectReference.omit({ scope: true }),
                /** The unstored event. */
                event: schema.json(),
            }),
        )
        .output(schema.object({})),
    stream: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(Subscription)
        .output(eventIterator(ObjectStorePage)),
    apply: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The subscription the pages answer, whose target receives them. */
                subscription: Subscription,
                /** The pages after the replica's position, none to read the position alone. */
                pages: schema.array(Page),
            }),
        )
        .output(ApplyResult),
    request: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The subscription the follower requests, with the watermark it waits for. */
                subscription: Subscription,
            }),
        )
        .output(schema.object({})),
    describe: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The digest of the description the caller has, absent for none. */
                digest: Digest.exactOptional(),
            }),
        )
        .output(
            schema.discriminatedUnion("kind", [
                schema.object({
                    /** The caller's description is current. */
                    kind: schema.literal("current"),
                }),
                schema.object({
                    /** The description changed, or the caller had none. */
                    kind: schema.literal("changed"),
                    /** The current description. */
                    description: StoreDescription,
                }),
            ]),
        ),
    caller: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(schema.object({}))
        .output(Caller.schema),
    types: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(ObjectTypeRequest)
        .output(
            schema.object({
                /** The descriptions, each type once, as `ObjectDescription` reads them. */
                objects: schema.array(schema.jsonObject()),
            }),
        ),
    declarations: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The digest of a build the store's description lists. */
                build: Digest,
                /** The declaration kind, such as `setting` or `view`. */
                kind: DeclarationName,
                /** The package defining the kind. */
                kindPackageId: PackageId,
            }),
        )
        .output(
            schema.object({
                /** The build's declarations of the kind, without the members they derive. */
                declarations: schema.array(graph.Declaration),
            }),
        ),
    resolve: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The space whose path to resolve. */
                scope: schema.string().min(1),
                /** The segments below the space, such as `["notes", "editor", "groceries"]`. */
                path: schema.array(schema.string().min(1)).min(1),
                /** The view's state, as the address's query writes it. */
                state: schema.record(schema.string(), schema.string()),
            }),
        )
        .output(Location),
    page: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The space showing the location. */
                scope: schema.string().min(1),
                /** The location: an installation, else an object in a view or its strongest. */
                location: Location,
            }),
        )
        .output(schema.string().startsWith("/")),
    address: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "identity",
        permission: "rows",
        audit: false,
    })
        .input(
            schema.object({
                /** The space holding the location. */
                scope: schema.string().min(1),
                /** The location: an installation, an object in a view, or an object alone. */
                location: Location,
            }),
        )
        .output(schema.array(schema.string().min(1)).min(1)),
    search: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(SearchRequest)
        .output(SearchResult),
    check: Procedure.of({
        package: DEFINING_PACKAGE,
        authentication: "public",
        permission: "rows",
        audit: false,
    })
        .input(CheckRequest)
        .output(Explanation),
};

/** The procedures a client replica or a database replicating the served one uses. */
export type ObjectStoreProcedures = typeof objectStoreProcedures;
