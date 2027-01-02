import type { PackageVersion } from "@destack/package";
import { Failure } from "@destack/error";
import { TaskGroup, waitAborted } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/error.ts";
import { QUERY_TTL, Shape } from "../replica/shape.ts";
import {
    AccessContext,
    Caller,
    CONTAINED,
    Credential,
    principal,
    CHAIN_PUBLICATION,
    decisionTables,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Relationship,
    Grant,
    GrantPermission,
} from "@destack/access";
import { type AccessSchema, ChainParameters } from "@destack/access/authorizer";
import { Scope, ObjectReference, RequestId, Subject, SyncError } from "@destack/sync";
import {
    Uuid,
    type JsonObject,
    JsonValue,
    canonicalize,
    Duration,
    present,
    schema,
} from "@destack/schema";
import { type Condition, DatabaseError, TABLE, type Table, LogPosition } from "@destack/db";
import { ReadSet, type Snapshot, Transaction } from "@destack/db/database";

import { CallError } from "../error/call.ts";
import type { RequestContext } from "./context.ts";
import { Compilation, RelationGraph } from "../query/query.ts";
import * as sync from "@destack/sync";
import * as dataflow from "@destack/sync/dataflow";
import {
    ACCESS_PUBLICATION,
    EPHEMERAL_PUBLICATION,
    EXTERNAL_PUBLICATION,
    EphemeralParameters,
    DURABLE_PUBLICATION,
    DurableParameters,
    type ObjectQueryInput,
} from "../replica/replica.ts";
import { FOLLOW, ObjectType, REPLICATE, type ObjectStorage } from "../object/object.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import { ConnectionClosure } from "./connection.ts";
import { ExternalStorage } from "./external.ts";
import { Authorization } from "./authorization.ts";
import { AccessDigest } from "./digest.ts";
import { EphemeralStorage } from "./ephemeral.ts";
import { Follower } from "./follower.ts";
import { ObjectStore } from "./store.ts";

/** How long a caller's session authorizes a stream: an hour, as Firebase's ID tokens last. */
const SESSION_MILLISECONDS = 60 * 60_000;

/** The largest broadcast event, in bytes: 16 KiB, far above the tens of bytes a cursor takes. */
const BROADCAST_BYTES = 16 * 1024;

/** An event an object sends, with the object it is about. */
const SENT_EVENT = ObjectReference.extend({ event: schema.json() });

/** The parameters of any publication, whose queries narrow the types it copies. */
const QueriedParameters = schema.looseObject({ queries: DurableParameters.shape.queries });

/** The events sent to a followed scope's objects, waiting for the follow to yield them. */
interface ScopeEvents {
    /** The events received and not yet yielded. */
    readonly received: JsonValue[];
    /** Settles once an event arrives, renewed as the follow takes them. */
    arrival: PromiseWithResolvers<void>;
}

/** The replicas a store streams: client feeds of scope queries, and databases below. */
export class ObjectSource {
    /** The store whose objects the replicas copy. */
    readonly store: ObjectStore;
    /** The spans of the store's publications. */
    readonly #instruments: TelemetryScope;
    /** Principal standings cached by table SQL name, invalidated on table commits. */
    readonly #standings = new Map<
        string,
        {
            readonly version: number;
            readonly byTarget: Map<
                string,
                | {
                      readonly object: ObjectType;
                      readonly reference: ObjectReference;
                      readonly subject: Subject;
                      readonly parent: string | undefined;
                  }
                | undefined
            >;
        }
    >();

    /** The publication of a scope's durable objects: named queries, or every type it replicates. */
    readonly durablePublication = sync.definePublication({
        name: DURABLE_PUBLICATION,
        parameters: DurableParameters,
        audience: "caller",
        replica: ({ name, scope, parameters }) => {
            // follow every table of the publication the store serves for a follower without queries
            const named = parameters.queries;
            if (named === undefined) {
                return new dataflow.Replica({
                    name,
                    scope,
                    tables: this.store.objects
                        .filter((object) => object.publication === DURABLE_PUBLICATION)
                        .map((object) => object.table),
                });
            }

            // compile the queries that the followed types do not refuse
            const { queries } = this.store.followed.queries(named, [scope]);
            const compiled = Object.values(queries);

            // follow each queried table's rows under its queries' conditions
            const tables = [...new Set(compiled.map((query) => query.table))];
            const where = new Map<Table, readonly Condition[]>();
            for (const table of tables) {
                const conditions = compiled
                    .filter((query) => query.table === table)
                    .map((query) => query.where);
                if (conditions.every((condition) => condition !== undefined)) {
                    // remove duplicate conditions
                    const distinct = new Map(
                        conditions.map((condition) => [canonicalize(condition), condition]),
                    );
                    where.set(table, [...distinct.values()]);
                }
            }
            const everywhere = compiled.filter((query) => query.scopes === "every");

            // include each queried table's related rows, merged across its queries
            const includes = new Map<Table, NonNullable<sync.QuerySelection["with"]>>();
            for (const query of compiled) {
                if (query.with !== undefined) {
                    includes.set(query.table, { ...includes.get(query.table), ...query.with });
                }
            }

            return new dataflow.Replica({
                name,
                scope,
                tables,
                where,
                everywhere: new Set(everywhere.map((query) => query.table)),
                includes,
                relations: this.store.followed.relations,
            });
        },
    });

    /** The publication of a scope's ephemeral objects a client follows, writing its rows. */
    readonly ephemeralPublication = sync.definePublication({
        name: EPHEMERAL_PUBLICATION,
        parameters: EphemeralParameters,
        audience: "caller",
        replica: ({ name, scope, parameters }) =>
            new dataflow.Replica({
                name,
                scope,
                tables:
                    parameters.queries === undefined
                        ? this.store.requireEphemeral().objects.map((object) => object.table)
                        : this.#queriedTables(parameters.queries),
            }),
    });

    /** The publication of a scope's external objects from their files' database: named queries. */
    readonly externalPublication = sync.definePublication({
        name: EXTERNAL_PUBLICATION,
        parameters: DurableParameters,
        audience: "caller",
        replica: ({ name, scope, parameters }) =>
            new dataflow.Replica({
                name,
                scope,
                tables:
                    parameters.queries === undefined
                        ? this.store.external.flatMap((storage) =>
                              storage.objects.map((object) => object.table),
                          )
                        : this.#queriedTables(parameters.queries),
            }),
    });

    /** The publication of a scope's access and propagated rows, for scopes inside or outside. */
    readonly chainPublication = sync.definePublication({
        name: CHAIN_PUBLICATION,
        parameters: ChainParameters,
        audience: "contained",
        replica: ({ name, scope, target, parameters }) =>
            this.store.authorizer.chain.replicateChain({ name, scope, target }, parameters),
    });

    /** The publication of the access rows of the caller's checks in a scope's chain. */
    readonly accessPublication = sync.definePublication({
        name: ACCESS_PUBLICATION,
        parameters: schema.object({}),
        audience: "caller",
        replica: ({ name, scope }) => new dataflow.Replica({ name, scope, tables: decisionTables }),
    });

    /** Stream the replicas of a store's objects. */
    constructor(store: ObjectStore) {
        this.store = store;
        this.#instruments = TelemetryScope.of(
            import.meta.destack.package,
            store.environment.telemetry,
        );
    }

    /** List the tables of the store's served or replicated types some named queries read. */
    #queriedTables(named: Readonly<Record<string, ObjectQueryInput>>): Table[] {
        const known = [...this.store.objects, ...this.store.followed.objects];

        return [
            ...new Set(
                Object.values(named).map(
                    (query) =>
                        present(
                            known.find(
                                (object) =>
                                    object.name === query.object &&
                                    object.package.id === query.package,
                            ),
                            `object type '${query.object}'`,
                        ).table,
                ),
            ),
        ];
    }

    /** List the packages whose types a subscription reads. */
    packages(request: sync.Subscription): PackageVersion[] {
        // read each queried type, with those of refused queries
        const known = [...this.store.objects, ...this.store.followed.objects];
        const { queries } = QueriedParameters.parse(request.parameters);
        const queried = known.filter((object) =>
            queries === undefined
                ? this.replicaOf(request, object) !== undefined
                : Object.values(queries).some(
                      (query) =>
                          query.object === object.name && query.package === object.package.id,
                  ),
        );

        return ObjectType.packages(queried);
    }

    /** Stream a publication's replica to the caller its audience allows. */
    async *relay(request: sync.Subscription, context: RequestContext): AsyncGenerator<sync.Page> {
        // refuse follows during a drain
        context.drain.throwIfAborted();

        // read the subscription and allow its caller
        const publication = this.publication(request);
        const subscription = publication.read(request);
        this.store.requireProtocolSubscription(context, request);

        // log the follow and who asks for it, before deciding it
        const asking = context.authentication?.caller;
        this.#instruments.log.debug("destack.replica.open", {
            "destack.replica.name": request.name,
            "destack.replica.publication": request.publication,
            "destack.replica.scope": request.scope,
            "destack.replica.target": request.target,
            "destack.replica.caller": asking === undefined ? "" : Subject.key(asking.subject),
            "destack.replica.actors": (asking?.actors ?? []).map((actor) => Subject.key(actor)),
            "destack.replica.subject":
                request.subject === undefined ? "" : Subject.key(request.subject),
        });

        // authorize the follower, timing each step
        const attributes = {
            "destack.replica.name": request.name,
            "destack.replica.scope": request.scope,
        };
        const follower = await this.#instruments.span("destack.replica.authorize", attributes, () =>
            this.#authorizeFollower(publication, subscription, context),
        );

        // refuse a session whose credential lapsed already, for the follower to resume with a fresh one
        const credential = context.authentication?.credential;
        if (credential !== undefined && credential.expiresAt <= this.store.clock.now()) {
            throw SyncError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: the caller's credential lapsed",
            );
        }

        // record the caller's request for its session, and keep the caller's live link open while it streams
        const caller = ObjectSource.#caller(context, subscription);
        const requested =
            caller === undefined
                ? undefined
                : await this.#instruments.span("destack.replica.record", attributes, () =>
                      this.#record(
                          subscription,
                          caller,
                          this.store.clock.now() + SESSION_MILLISECONDS,
                      ),
                  );
        const subject = context.authentication?.caller.subject;
        const leave =
            subject === undefined
                ? undefined
                : await this.#instruments.span("destack.replica.connect", attributes, async () =>
                      this.store.connect?.(subject),
                  );
        let isPaged = false;
        let snapshot = 0;
        let isLogged = false;
        try {
            for await (const page of this.#stream(
                publication,
                subscription,
                follower,
                context,
                requested,
            )) {
                // log the first complete snapshot
                snapshot += page.changes.length;
                if (page.complete && !isLogged) {
                    isLogged = true;
                    this.#instruments.log.debug("destack.replica.relayed", {
                        "destack.replica.name": subscription.name,
                        "destack.replica.scope": subscription.scope,
                        ...(subject === undefined
                            ? {}
                            : { "destack.replica.caller": Subject.key(subject) }),
                        "destack.replica.grants": context.authentication?.caller.grants.length ?? 0,
                        "destack.replica.subjects": (page.subjects ?? []).map((each) =>
                            Subject.key(each),
                        ),
                        "destack.replica.rows": snapshot,
                    });
                }

                isPaged = true;
                yield page;
            }
        } catch (error) {
            // end a stream its caller's session lapsed after pages, refusing one before any for the follower to resume anew
            if (!isPaged || !SyncError.is(error, "CREDENTIAL_UNAUTHENTICATED")) {
                throw error;
            }
        } finally {
            await leave?.();
        }
    }

    /** Stream an authorized follower's replica by its publication. */
    async *#stream(
        publication: sync.Publication,
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        context: RequestContext,
        requested: Recorded | undefined,
    ): AsyncGenerator<sync.Page> {
        // follow a scope's durable objects
        if (publication === this.durablePublication) {
            yield* this.#ruled(subscription, StreamLifetime.of(context), (lifetime) =>
                this.#durable(subscription, follower, lifetime, requested),
            );
        }
        // follow a scope's ephemeral objects
        else if (publication === this.ephemeralPublication) {
            yield* this.#ruled(subscription, StreamLifetime.of(context), (lifetime) =>
                this.#ephemeral(subscription, follower, lifetime, requested),
            );
        }
        // follow a scope's external objects
        else if (publication === this.externalPublication) {
            yield* this.#ruled(subscription, StreamLifetime.of(context), (lifetime) =>
                this.#external(subscription, follower, lifetime, requested),
            );
        }
        // follow the access rows of a scope's chain
        else if (publication === this.accessPublication) {
            yield* this.#access(subscription, follower, StreamLifetime.of(context), requested);
        }
        // relay any other replica to the follower it is for
        else {
            const { after, ...request } = subscription;
            yield* this.#replicate(request, after, follower, context.request.signal, {
                requested,
                drain: context.drain,
            });
        }
    }

    /** Allow a caller to a publication's replica for its target scope, returning who it is for. */
    async #authorizeFollower(
        publication: sync.Publication,
        subscription: sync.Subscription,
        context: RequestContext,
    ): Promise<ReplicaFollower> {
        // follow on behalf of the caller's own principal as the caller itself
        const { subject: given, after: _after, ...rest } = subscription;
        const isSelf = given !== undefined && Subject.same(ObjectSource.#principal(context), given);
        const subject = isSelf ? undefined : given;
        const request: Omit<sync.Subscription, "after"> =
            subject === undefined ? rest : { ...rest, subject };

        // decide by the publication's audience
        switch (publication.audience) {
            case "caller": {
                // decide for the caller, or for the principal it may follow on behalf of
                await this.store.enter(context, request.scope, false);
                if (subject === undefined) {
                    return { context };
                }
                this.#requireSubject(subject, context);

                return { subject };
            }
            case "contained":
            case "reader": {
                return this.#follower(request, context);
            }
        }
    }

    /** Read a chain request's parameters, absent for other publications. */
    static #chainParameters(
        request: Pick<sync.Subscription, "publication" | "parameters">,
    ): ChainParameters | undefined {
        return request.publication === CHAIN_PUBLICATION
            ? ChainParameters.parse(request.parameters)
            : undefined;
    }

    /** Decide who a relayed replica is for: a served object's principal, or the caller. */
    async #follower(
        request: Omit<sync.Subscription, "after">,
        context: FollowContext,
    ): Promise<ReplicaFollower> {
        // find the served object standing for the scope
        const standing = await this.#standing(request.target);

        // decide for the requested subject
        if (request.subject !== undefined) {
            this.#requireSubject(request.subject, context);

            return { subject: request.subject };
        }

        // decide for the principal a served object stands for when it follows itself
        const caller = ObjectSource.#principal(context);
        if (standing !== undefined && Subject.same(caller, standing.subject)) {
            const { subject, parent } = standing;

            return { subject, ...(parent === undefined ? {} : { parent }) };
        }

        // decide a via replica on its via scopes, in its audience
        const via = ObjectSource.#chainParameters(request)?.via ?? [];
        if (via.length > 0) {
            return { context };
        }

        // decide for the scope's principal or a caller living in it
        const following = context.access(request.target);
        const resident = [following.subject, ...following.groups].filter(
            (subject) => subject.id === request.target || subject.scope === request.target,
        );

        // let an outsider the target's replicate permission allows follow it, such as the machine a move targets
        if (resident.length === 0 && (await this.#mayReplicate(request.target, context))) {
            return { context };
        }
        // refuse any other outsider
        else if (resident.length === 0) {
            throw ObjectError.of(
                "FOLLOWER_OUTSIDE_TARGET_DENIED",
                `replica of '${request.target}' is forbidden: only it and its contents can follow its replicas`,
            );
        }

        // decide a replica on its scope
        if (this.publication(request).audience === "contained") {
            const isResident = resident.some((subject) => subject.scope === request.target);
            const decided = standing === undefined || isResident ? request.target : request.scope;
            await this.#requireReplicate(decided, resident, context);
        }

        return { context };
    }

    /** Read the principal following, refusing an anonymous follower as unauthenticated. */
    static #principal(context: FollowContext): Subject {
        const caller = context.caller();
        if (Caller.isAnonymous(caller)) {
            throw ObjectError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller credential is missing",
            );
        }

        return Caller.principal(caller);
    }

    /** Require the caller to follow as a subject. */
    #requireSubject(subject: Subject, context: FollowContext): void {
        // read the caller and its grants
        const caller = context.access();
        const permissions = Grant.permissions(caller);
        const follow = () => this.store.authorizer.schema.policy(subject).permission(FOLLOW);

        // allow the subject, or its delegate with a follow grant
        const object = { ...subject, matches: () => false };
        const isGranted =
            permissions === undefined ||
            GrantPermission.allows(
                follow(),
                object,
                this.store.authorizer.schema.resolve(permissions),
            );
        if (Subject.same(caller.subject, subject) && isGranted) {
            return;
        }

        // refuse any other caller
        throw ObjectError.of(
            "FOLLOWER_DENIED",
            `follower as '${subject.id}' is forbidden: '${Caller.principal(caller).id}' lacks a grant to follow as '${subject.id}'`,
        );
    }

    /** Decide whether a caller outside a scope has `replicate` on it, as a relation grants it. */
    async #mayReplicate(target: string, context: FollowContext): Promise<boolean> {
        // decide the scope's permission, none for a scope type without replicas of its chain
        const scope = await Scope.object(this.store.database.snapshot(), target);
        const policy = this.store.authorizer.schema.policy(scope);
        if (!Object.hasOwn(policy.definition.permissions, REPLICATE)) {
            return false;
        }
        const authorization = await this.store.authorize(
            Transaction.reading(this.store.database),
            target,
            context.access(target),
        );
        const decision = await authorization.check(policy.permission(REPLICATE), scope);

        return decision.isAllowed;
    }

    /** Require `replicate` on a caller's object, or else on a scope. */
    async #requireReplicate(
        target: string,
        resident: readonly Subject[],
        context: FollowContext,
    ): Promise<void> {
        // list the permissions on the caller's objects, at the rows standing for them here
        const authorization = await this.store.authorize(
            Transaction.reading(this.store.database),
            target,
            context.access(target),
        );
        const standings = await Promise.all(resident.map((subject) => this.#standing(subject.id)));
        const personal = standings.flatMap((standing) =>
            standing === undefined || !standing.object.permissions.includes(REPLICATE)
                ? []
                : [
                      {
                          permission: standing.object.permission(REPLICATE),
                          target: standing.reference,
                      },
                  ],
        );

        // add the scope's permission, and require the first one
        const scope = await Scope.object(this.store.database.snapshot(), target);
        const policy = this.store.authorizer.schema.policy(scope);
        const granting = [...personal];
        if (Object.hasOwn(policy.definition.permissions, REPLICATE)) {
            granting.push({ permission: policy.permission(REPLICATE), target: scope });
        }
        const [first] = granting;
        if (first === undefined) {
            throw ObjectError.of(
                "CHAIN_REPLICAS_DENIED",
                `chain replica of a ${scope.type} is forbidden: unsupported for ${scope.type}s`,
            );
        }
        await authorization.require(first.permission, first.target);
    }

    /** List the scopes above a principal or an installation's space. */
    async within(subject: Subject | undefined, view: Snapshot): Promise<readonly Subject[]> {
        // take the principal standing for itself, or the space an installation lives in
        if (subject === undefined) {
            return [];
        }
        const standingFor = principal.installation.is(subject) ? subject.scope : subject.id;

        // read the stored chain above it
        const standing = await this.#standing(standingFor, view);
        if (standing?.parent === undefined) {
            return [];
        }
        const chains = await Scope.chains(view, [standing.parent]);
        const links = chains.get(standing.parent) ?? [];

        return links.flatMap((link) =>
            link.object.id === Scope.universe.id ? [] : [{ ...link.object, relation: CONTAINED }],
        );
    }

    /** Follow a principal's row from the universe where it is missing. */
    async followPrincipal(subject: Subject | undefined, signal: AbortSignal): Promise<void> {
        // take the principal, or an installation's space
        if (subject === undefined) {
            return;
        }
        const id = principal.installation.is(subject) ? subject.scope : subject.id;

        // skip the universe's home and rows already here
        const object = this.#representing(id);
        const view = this.store.database.snapshot();
        if (
            object === undefined ||
            (await this.store.authorizer.chain.isHome(view, Scope.universe.id)) ||
            (await this.#standing(id)) !== undefined
        ) {
            return;
        }

        // follow the row from the universe
        const query = object.query({ scope: EVERY_SCOPE, where: { id } });
        await this.store.acquire({ scope: Scope.universe.id, queries: [query] }, QUERY_TTL, signal);
    }

    /** Find the one decided type representing the principal kind of an identifier. */
    #representing(target: string): ObjectType | undefined {
        const representing = this.store.decided.filter(
            (type) =>
                type.represents !== undefined &&
                type.table[TABLE].column("id").definition.schema.safeParse(target).success,
        );
        if (representing.length > 1) {
            throw new TypeError(
                `types '${representing.map((type) => type.name).join(", ")}' all represent '${target}'`,
            );
        }

        return representing[0];
    }

    /** Find a principal's row in the decided type representing its kind, with its scope. */
    async #standing(
        target: string,
        view: Snapshot = this.store.database.snapshot(),
    ): Promise<
        | {
              readonly object: ObjectType;
              readonly reference: ObjectReference;
              readonly subject: Subject;
              readonly parent: string | undefined;
          }
        | undefined
    > {
        // find the one decided type representing the principal kind of the identifier
        const object = this.#representing(target);
        const kind = object?.represents;
        if (object === undefined || kind === undefined) {
            return undefined;
        }

        // reuse a cached standing for current reads while the representing table stays unchanged
        const table = object.table[TABLE].sqlName;
        const { database } = this.store;
        const isCacheable = view.isCurrent && database.state.commits.isComplete;
        const version = isCacheable ? database.cacheVersions([table])?.[0] : undefined;
        if (version !== undefined) {
            const cached = this.#standings.get(table);
            if (cached?.version === version && cached.byTarget.has(target)) {
                return cached.byTarget.get(target);
            }
        }

        // read the principal's row, recording only that it is in its scope
        const [row] = await view.recording(new ReadSet()).select(object.table, ["id"], [[target]]);
        const place = row === undefined ? {} : { scope: ObjectType.scopeOf(row) };
        view.reads?.exists(object.table, { id: target, ...place });

        // stand for the principal inside the scope of the row
        const standing =
            row === undefined
                ? undefined
                : (() => {
                      const scope = ObjectType.scopeOf(row);
                      const subject = {
                          packageId: kind.definition.packageId,
                          type: kind.name,
                          scope: kind.definition.isGlobal === true ? Scope.universe.id : scope,
                          id: target,
                      };

                      return {
                          object,
                          reference: object.reference(scope, target),
                          subject,
                          parent: scope === Scope.universe.id ? undefined : scope,
                      };
                  })();

        // cache the standing while the table's version has not advanced during the read
        if (version !== undefined && database.cacheVersions([table])?.[0] === version) {
            const existing = this.#standings.get(table);
            const entry =
                existing?.version === version
                    ? existing
                    : { version, byTarget: new Map<string, typeof standing>() };
            entry.byTarget.set(target, standing);
            this.#standings.set(table, entry);
        }

        return standing;
    }

    /** Take a request's queries of known types, refusing others outside a scope homed here. */
    #queries(named: DurableParameters["queries"], isHome: boolean): DurableParameters["queries"] {
        // split the queries of types the store serves or replicates from the others
        const known = this.store.followed.objects;
        const entries = Object.entries(named ?? {});
        const isKnown = (query: ObjectQueryInput) =>
            known.some(
                (object) => object.name === query.object && object.package.id === query.package,
            );
        const unknown = entries.find(([, query]) => !isKnown(query));

        // skip unknown types in a scope homed here, refusing them while an installation starts
        if (unknown === undefined || isHome) {
            for (const [name, query] of entries.filter(([, each]) => !isKnown(each))) {
                this.store.requireServer({ packageId: query.package, type: query.object });
                this.store.instruments.log.warn("destack.object.query.skip", {
                    "destack.query.name": name,
                    "destack.object.package": query.package,
                    "destack.object.type": query.object,
                    "destack.object.store.package": this.store.origin.package.id,
                });
            }

            return named === undefined
                ? undefined
                : Object.fromEntries(entries.filter(([, query]) => isKnown(query)));
        }
        // refuse them elsewhere, as the rows live at a home this store neither is nor replicates
        else {
            const [, query] = unknown;
            throw ObjectError.of(
                "HOME_OR_REPLICA_NOT_FOUND",
                `home or replica of '${query.object}' rows of '${query.package}' here not found`,
            );
        }
    }

    /** List the queries whose rows the store follows at their home. */
    async #elsewhere(scope: string, parameters: JsonObject): Promise<ObjectQueryInput[]> {
        // skip a scope homed here
        const { authorizer, database } = this.store;
        const view = database.snapshot();
        if (this.store.isOwn(scope) || (await authorizer.chain.isHome(view, scope))) {
            return [];
        }

        // keep queries of replicated types the chain does not bring
        const queries = Object.values(DurableParameters.parse(parameters).queries ?? {});

        return queries.filter((query) => {
            const type = this.store.typeOf({
                type: { packageId: query.package, type: query.object },
            });
            const isChained =
                type !== undefined &&
                authorizer.schema.mapping(type.typeReference) !== undefined &&
                authorizer.chain.propagates(type.typeReference, scope);

            return (
                type !== undefined &&
                type.storage !== "local" &&
                database.replicates(type.table) &&
                !isChained
            );
        });
    }

    /** Follow while the rules decide as they did for the replica, then to a completed page. */
    async *#ruled(
        subscription: Pick<sync.Subscription, "access">,
        lifetime: StreamLifetime,
        follow: (lifetime: StreamLifetime) => AsyncGenerator<sync.Page>,
    ): AsyncGenerator<sync.Page> {
        // start from the rules the replica recorded, or from today's where it starts over
        const { crypto } = this.store.environment;
        const rules = await this.store.authorizer.schema.rules(crypto);
        const recorded =
            subscription.access === undefined ? {} : AccessDigest.parse(subscription.access).rules;
        const base = AccessDigest.agree(recorded, rules) ? recorded : rules;

        // compare them with the rules of each catalog the store serves
        const revised = new AbortController();
        const comparing = new TaskGroup(lifetime.signal);
        comparing.run((signal) => this.#compareRules(base, revised, signal));

        // drain the stream once they differ, ending the comparison with it
        try {
            const drain = AbortSignal.any([lifetime.drain, revised.signal]);
            yield* follow({ signal: lifetime.signal, drain });
        } finally {
            await comparing.close();
        }
    }

    /** Abort once the store serves a type by another rule than the recorded one. */
    async #compareRules(
        base: Readonly<Record<string, string>>,
        revised: AbortController,
        signal: AbortSignal,
    ): Promise<void> {
        // add the rules of each new type, as a type may leave and return with another one
        const decided: Record<string, string> = { ...base };
        while (!signal.aborted) {
            const { serving } = this.store;
            const rules = await this.store.authorizer.schema.rules(this.store.environment.crypto);
            if (!AccessDigest.agree(decided, rules)) {
                revised.abort();
                break;
            }
            for (const [type, rule] of Object.entries(rules)) {
                decided[type] ??= rule;
            }

            // wait until the store serves others
            const changed = AbortSignal.any([serving, signal]);
            await waitAborted(changed);
        }
    }

    /** Follow a scope's durable objects for a follower. */
    async *#durable(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        lifetime: StreamLifetime,
        requested: Recorded | undefined,
    ): AsyncGenerator<sync.Page> {
        // open the audience, watching for access changes from before it was decided
        const { scope, after, previous } = subscription;
        const reader = this.#reader(follower, scope);
        const { generation } = this.store.database.state.commits;
        const audience = await Follower.of(this.store, scope, reader, {
            signal: lifetime.signal,
        });
        const isHome = await this.store.authorizer.chain.isHome(
            this.store.database.snapshot(),
            scope,
        );

        // resume only under the access that decided the replica's rows, else start over
        const { access, isResumed } = await this.#resume(audience, subscription);

        // compile a request's queries over the scope's chain, recording the types it has and lacks
        const known = new Set<string>();
        const missing = new Set<string>();
        const compile = (parameters: JsonObject): Compilation => {
            // take the queries of types the store has here
            const request = DurableParameters.parse(parameters).queries;
            const queries = this.#queries(request, isHome);

            // record each query's type
            for (const [name, { package: packageId, object: type }] of Object.entries(
                request ?? {},
            )) {
                const types = queries?.[name] === undefined ? missing : known;
                types.add(sync.ObjectTypeReference.key({ packageId, type }));
            }

            // leave out each query the types refuse and each ungranted listing, with its refusal
            const compiled = this.store.followed.queries(queries, audience.chain);
            const refusals: Record<string, Failure> = { ...compiled.refusals };
            const granted: Record<string, sync.Query> = {};
            for (const [name, query] of Object.entries(compiled.queries)) {
                const refusal = audience.refusal(query.table);
                if (refusal === undefined) {
                    granted[name] = query;
                } else {
                    refusals[name] = Failure.of(refusal);
                }
            }

            return new Compilation(granted, refusals);
        };

        // end the stream once a missing type arrives or a known one is gone
        const recompile = new AbortController();
        let serving = this.store.serving;
        const onServing = () => {
            const followed = new Set(
                this.store.followed.objects.map((object) =>
                    sync.ObjectTypeReference.key(object.typeReference),
                ),
            );
            if (!missing.isDisjointFrom(followed) || !known.isSubsetOf(followed)) {
                recompile.abort();
            } else {
                serving = this.store.serving;
                serving.addEventListener("abort", onServing, { once: true });
            }
        };
        serving.addEventListener("abort", onServing, { once: true });

        // follow the requested queries of rows homed elsewhere upstream for as long as the stream lasts
        const demand = this.#followQueries(
            scope,
            AbortSignal.any([lifetime.signal, lifetime.drain]),
        );
        const follow = (feed: dataflow.Feed) =>
            this.#replicating(feed, {
                subscription,
                subject: reader.subject,
                audience,
                generation,
                compile,
                reshaped: demand.take,
                after: isResumed ? after : undefined,
                previous: isResumed ? previous : undefined,
                requested,
                drain: AbortSignal.any([lifetime.drain, recompile.signal]),
                signal: lifetime.signal,
            });

        // audit watching each audited object type
        const tables = new Set(
            Object.values(compile(subscription.parameters).queries).flatMap((query) =>
                sync.Node.tables(query),
            ),
        );
        const audited = this.store.objects.filter(
            (object) =>
                (object.isReadAudited || this.store.isAccessAudited) && tables.has(object.table),
        );
        const pages = audited.reduce(
            (source, object) => () => {
                const { action, values } = object.auditCall("watch", {}, scope);

                return this.store
                    .audit(scope, reader, {
                        package: object.package,
                        ...("context" in follower ? { requestId: follower.context.requestId } : {}),
                    })
                    .stream(action, values, source);
            },
            () => follow(this.store.feed),
        );
        // take the asked queries before the first page, letting go of them however the stream ends
        try {
            await demand.take(subscription.parameters);
            yield* this.#decidedBy(pages(), access);
        } finally {
            serving.removeEventListener("abort", onServing);
            await demand.end();
        }
    }

    /** Follow a scope's access rows at its home while a stream asks for them. */
    #followAccess(scope: string): StreamFollow | undefined {
        // follow nothing at a store deciding access from its own rows
        if (this.store.outbox === undefined) {
            return undefined;
        }

        // follow the scope's access rows as the stream, once, through a shape of no queries
        const stream = RequestId.create(this.store.environment);
        const access = { scope, queries: [] };
        let isFollowed = false;

        return {
            take: async () => {
                if (!isFollowed) {
                    isFollowed = true;
                    await this.store.follow(stream, [access]);
                }
            },
            end: () => this.store.unfollow(stream, [access], QUERY_TTL),
        };
    }

    /** Follow a stream's queries of rows homed elsewhere while it asks for them, until it ends. */
    #followQueries(scope: string, signal: AbortSignal): StreamFollow {
        // follow the queries as the stream
        const stream = RequestId.create(this.store.environment);
        let followed = new Map<string, ObjectQueryInput>();
        const unfollow = (queries: Iterable<ObjectQueryInput>) =>
            this.store.unfollow(
                stream,
                [...queries].map((query) => ({ scope, queries: [query] })),
                QUERY_TTL,
            );

        return {
            take: async (parameters) => {
                // follow the newly asked queries, and unfollow the dropped ones
                const queries = await this.#elsewhere(scope, parameters);
                const next = new Map(queries.map((query) => [canonicalize(query), query]));
                const added = [...next].filter(([key]) => !followed.has(key));
                const shapes = added.map(([, query]) => ({ scope, queries: [query] }));
                await this.store.follow(stream, shapes);

                // answer the added queries only once the store's replica has their rows
                await Promise.all(shapes.map((shape) => this.store.waitSynced(shape, signal)));
                await unfollow(
                    [...followed].filter(([key]) => !next.has(key)).map(([, query]) => query),
                );
                followed = next;
            },
            end: () => unfollow(followed.values()),
        };
    }

    /** Follow queries over their scope's chain and the subject's replicas below it. */
    async *#replicating(
        feed: dataflow.Feed,
        followed: {
            readonly subscription: sync.Subscription;
            readonly subject: Subject | undefined;
            readonly audience: Follower;
            readonly generation: number;
            readonly compile: (parameters: JsonObject) => Compilation;
            /** Follow a reshaped stream's queries at their homes, absent at their home. */
            readonly reshaped?: (parameters: JsonObject) => Promise<void>;
            readonly after: LogPosition | undefined;
            readonly previous: JsonObject | undefined;
            readonly requested: Recorded | undefined;
            readonly drain: AbortSignal;
            readonly signal: AbortSignal;
        },
    ): AsyncGenerator<sync.Page> {
        // read the reader's replicas and compile over them
        const { subscription, subject, audience, generation, compile, signal } = followed;
        const { database } = this.store;
        const { scope } = subscription;
        let replicas = await new sync.ReplicaSet(database).tables(scope, subject);
        let parameters = subscription.parameters;
        let refusals: Compilation["refusals"] = {};
        const widened = (requested: JsonObject) => {
            const compiled = compile(requested);

            return {
                refusals: compiled.refusals,
                queries: Object.fromEntries(
                    Object.entries(compiled.queries).map(([name, query]) => [
                        name,
                        sync.Node.widen(query, replicas),
                    ]),
                ),
            };
        };
        const queries = (requested: JsonObject) => {
            const compiled = widened(requested);
            refusals = compiled.refusals;

            return compiled.queries;
        };

        // reshape the stream when the reader's replicas or the scope's chain change
        let stream: dataflow.Stream | undefined;
        const replicaTables = [sync.replica, sync.replicaScope, sync.replicaSubscription] as const;
        const names = new Set(replicaTables.map((table) => table[TABLE].sqlName));
        const scopes = Scope.table[TABLE].sqlName;
        const watching = new AbortController();
        const failed = new AbortController();
        const watched = database.log
            .waitUntil(
                async (tables) => {
                    // reshape over the reader's replicas anew
                    const current = canonicalize(replicas);
                    const chain = canonicalize(audience.chain);
                    if ([...tables].some((table) => names.has(table))) {
                        replicas = await new sync.ReplicaSet(database).tables(scope, subject);
                    }
                    if (tables.has(scopes)) {
                        await audience.refresh();
                    }
                    const isChanged =
                        canonicalize(replicas) !== current ||
                        canonicalize(audience.chain) !== chain;
                    if (isChanged) {
                        stream?.reshape(queries(parameters));
                    }

                    return false;
                },
                AbortSignal.any([signal, watching.signal]),
                { generation, tables: [...replicaTables, Scope.table] },
            )
            .catch((error: unknown) => {
                if (!watching.signal.aborted && !signal.aborted) {
                    failed.abort(error);
                }
            });

        // follow the queries, moving to a request's changed parameters in place, until the watch fails
        const { previous } = followed;
        const request: dataflow.StreamRequest | undefined =
            followed.requested === undefined
                ? undefined
                : {
                      ...followed.requested,
                      feed: this.store.feed,
                      parameters,
                      queries: async (requested) => {
                          // acquire what the parameters ask for
                          parameters = requested;
                          await followed.reshaped?.(requested);

                          // compile them under the access now
                          await audience.refresh();

                          return queries(requested);
                      },
                  };
        const previousQueries = ObjectSource.#previous(previous, (asked) => {
            const compiled = widened(asked);

            return Object.keys(compiled.refusals).length > 0 ? null : compiled.queries;
        });
        const streaming = AbortSignal.any([signal, failed.signal]);
        const subscribed = feed.subscribe(queries(parameters), followed.after, streaming, {
            audience,
            scopes: [...new Set([...audience.chain, ...replicas.map((each) => each.scope)])],
            ...(subscription.pending === undefined ? {} : { pending: subscription.pending }),
            drain: followed.drain,
            ...(request === undefined ? {} : { request }),
            ...(previousQueries === undefined ? {} : { previous: previousQueries }),
            ...(subscription.refresh === undefined
                ? {}
                : { every: Duration.milliseconds(subscription.refresh.every) }),
            opened: (opened) => {
                stream = opened;
            },
        });
        try {
            for await (const page of ObjectSource.#reflecting(
                subscribed,
                parameters,
                () => refusals,
            )) {
                // stamp the chain and the replicas on each page
                // NOTE #Performance: send the replicas only on change once the list grows
                yield { ...page, scopes: audience.chain, replicas: [...replicas] };
            }
        } finally {
            watching.abort();
            await watched;
        }

        // end the stream with the watch's failure
        failed.signal.throwIfAborted();
    }

    /** Follow a scope's ephemeral objects for a writer. */
    async *#ephemeral(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        lifetime: StreamLifetime,
        requested: Recorded | undefined,
    ): AsyncGenerator<sync.Page> {
        // track the writer's rows
        const { scope } = subscription;
        const { writerId } = EphemeralParameters.parse(subscription.parameters);
        const store = this.store.requireEphemeral();
        await store.ready();
        const writer = EphemeralStorage.writerKey(this.#reader(follower, scope), writerId);
        const release = store.track(writer);
        const graph = new RelationGraph(store.objects);
        const compile = (parameters: JsonObject) =>
            graph.queries(EphemeralParameters.parse(parameters).queries, [scope]);

        // collect the scope's events for the whole follow, kept across its restarts
        const events: ScopeEvents = { received: [], arrival: Promise.withResolvers<void>() };
        const stop = store.tracker.listen(ObjectSource.#eventTopic(scope), ({ event }) => {
            events.received.push(event);
            events.arrival.resolve();
        });
        try {
            // follow until access changes, or to a completed page once the caller lapses
            yield* this.#decided(
                subscription,
                follower,
                lifetime,
                "ephemeral",
                (audience, signal, isResumed) => {
                    const pages = this.#querying(store.feed, compile, {
                        subscription,
                        audience,
                        lifetime,
                        requested,
                        signal,
                        isResumed,
                    });

                    return this.#interleave(pages, events, audience, signal);
                },
            );
        } finally {
            stop();
            release();

            // end the rows of a client that left, before the linger of a lost one
            const reason: unknown = lifetime.signal.reason;
            if (reason instanceof ConnectionClosure && reason.isGone) {
                store.leave(writer);
            }
        }
    }

    /** Follow a stream's queries in one feed, reflecting the refusal of each other query. */
    #querying(
        feed: dataflow.Feed,
        compile: (parameters: JsonObject) => Compilation,
        followed: {
            readonly subscription: sync.Subscription;
            readonly audience: Follower;
            readonly lifetime: StreamLifetime;
            readonly requested: Recorded | undefined;
            readonly signal: AbortSignal;
            readonly isResumed: boolean;
        },
    ): AsyncGenerator<sync.Page> {
        // compile the queries, again as the request changes them
        const { subscription, audience, lifetime, requested, signal, isResumed } = followed;
        const { parameters, after, previous } = subscription;
        let refusals: Compilation["refusals"] = {};
        const accept = (asked: JsonObject) => {
            const compiled = compile(asked);
            refusals = compiled.refusals;

            return compiled.queries;
        };

        // compile the previous queries
        const previousQueries = ObjectSource.#previous(previous, (asked) => {
            const compiled = compile(asked);

            return Object.keys(compiled.refusals).length > 0 ? null : compiled.queries;
        });

        // follow them
        const options = this.#feedOptions(subscription, audience, audience.chain, lifetime, {
            requested,
            compile: accept,
            ...(previousQueries === undefined ? {} : { previous: previousQueries }),
        });
        const pages = feed.subscribe(
            accept(parameters),
            isResumed ? after : undefined,
            signal,
            options,
        );

        return ObjectSource.#reflecting(pages, parameters, () => refusals);
    }

    /** Follow a scope's external objects for the caller, decided in memory until access changes. */
    async *#external(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        lifetime: StreamLifetime,
        requested: Recorded | undefined,
    ): AsyncGenerator<sync.Page> {
        // open the scope's files
        const { scope } = subscription;
        const { queries } = DurableParameters.parse(subscription.parameters);
        const external = ExternalStorage.of(
            this.store.external,
            Object.values(queries ?? {}).map((query) => query.object),
        );
        const feed = new dataflow.Feed(
            await external.open(scope),
            external.objects.map((object) => object.table),
            {},
        );
        const graph = new RelationGraph(external.objects);
        const compile = (parameters: JsonObject) =>
            graph.queries(DurableParameters.parse(parameters).queries, [scope]);

        // follow until access changes, or to a completed page once the caller lapses
        yield* this.#decided(
            subscription,
            follower,
            lifetime,
            "external",
            (audience, signal, isResumed) =>
                this.#querying(feed, compile, {
                    subscription,
                    audience,
                    lifetime,
                    requested,
                    signal,
                    isResumed,
                }),
        );
    }

    /** Follow the access rows the caller's checks read in a scope's chain. */
    async *#access(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        lifetime: StreamLifetime,
        requested: Recorded | undefined,
    ): AsyncGenerator<sync.Page> {
        // follow until access changes
        const { after } = subscription;
        yield* this.#decided(
            subscription,
            follower,
            lifetime,
            "durable",
            (audience, signal, isResumed) => {
                // replicate the chain's scopes, the universe's and the caller's roles, and the
                //  relationships of the caller's subjects
                const { chain } = audience;
                const { authority, bindings } = audience.authorization.access;
                const { subjects } = authority;
                const bound = { in: [...new Set(bindings.map(({ roleId }) => roleId))] };
                const queries: Record<string, sync.Query> = {
                    scopes: { table: Scope.table, scopes: chain },
                    roles: {
                        table: accessRole,
                        scopes: chain,
                        where: { OR: [{ scope: Scope.universe.id }, { id: bound }] },
                    },
                    permissions: {
                        table: accessRolePermission,
                        scopes: chain,
                        where: { OR: [{ scope: Scope.universe.id }, { roleId: bound }] },
                    },
                    relationships: {
                        table: accessRelationship,
                        scopes: chain,
                        where: Relationship.to(subjects),
                    },
                };
                const options = this.#feedOptions(subscription, dataflow.EVERYONE, [], lifetime, {
                    requested,
                    compile: () => queries,
                });
                const pages = this.store.feed.subscribe(
                    queries,
                    isResumed ? after : undefined,
                    signal,
                    options,
                );

                return ObjectSource.#marking(pages, {
                    scopes: [...chain],
                    subjects: [...subjects],
                });
            },
        );
    }

    /** Follow pages decided for a follower, restarting from a snapshot on access changes. */
    async *#decided(
        subscription: Pick<sync.Subscription, "scope" | "access">,
        follower: ReplicaFollower,
        lifetime: StreamLifetime,
        storage: ObjectStorage,
        follow: (
            audience: Follower,
            signal: AbortSignal,
            isResumed: boolean,
        ) => AsyncGenerator<sync.Page>,
    ): AsyncGenerator<sync.Page> {
        const { scope } = subscription;
        let isFirst = true;
        while (!lifetime.drain.aborted) {
            // open the audience and watch access rows until the request closes or access changes
            const revised = new AbortController();
            const signal = AbortSignal.any([lifetime.signal, revised.signal]);
            const since = (await this.store.database.log.position()).sequence;
            const audience = await Follower.of(this.store, scope, this.#reader(follower, scope), {
                storage,
                signal,
            });
            const watching = new TaskGroup(signal);
            watching.run((watched) => this.#watchAccess(audience, since, revised, watched));

            // resume only under the access that decided the replica's rows, marking the first page with it
            const { access, isResumed } = await this.#resume(audience, isFirst ? subscription : {});

            // follow until access changes, and from a snapshot after, ending the watch however the follow ends
            try {
                yield* this.#decidedBy(follow(audience, signal, isResumed), access);
            } catch (error) {
                // follow again under the revised access
                if (error !== revised.signal.reason) {
                    throw error;
                }
            } finally {
                // end the access watch
                revised.abort();
                await watching.close();
            }
            isFirst = false;
        }
    }

    /** Read the caller deciding a follower's rows in a scope: its principal, or the caller. */
    #reader(follower: ReplicaFollower, scope: string): AccessContext {
        return "subject" in follower
            ? AccessContext.of(Caller.of(follower.subject), this.store.clock.now())
            : follower.context.access(scope);
    }

    /** Abort a follower's stream at the first access change deciding its audience's rows. */
    async #watchAccess(
        audience: Follower,
        since: number,
        revised: AbortController,
        signal: AbortSignal,
    ): Promise<void> {
        const { chain } = audience;
        const tables = this.store.authorizer.chain.watch(chain).map((watch) => watch.table);
        try {
            // abort the stream on the first page with a change the audience decides by
            const pages = this.store.database.log.follow(
                { tables, scopes: chain, after: since },
                signal,
            );
            for await (const page of pages) {
                // read what the changes invalidate
                const { access, all, rows } = await audience.invalidates(page.changes);

                // abort on a changed access or changed decisions
                if (access.length > 0 || all.length > 0 || rows !== undefined) {
                    revised.abort();
                    break;
                }
            }
        } catch (error) {
            // abort the stream and fail with the log
            revised.abort();
            throw error instanceof Error
                ? error
                : new Error("following the log failed", { cause: error });
        }
    }

    /** Send an unstored event to an object's readers, as a caller who may list the object. */
    async broadcast(
        scope: string,
        target: Omit<ObjectReference, "scope">,
        event: JsonValue,
        caller: AccessContext,
    ): Promise<void> {
        // require a small event and a reader
        const store = this.store.requireEphemeral();
        if (new TextEncoder().encode(JSON.stringify(event)).length > BROADCAST_BYTES) {
            throw ObjectError.of(
                "BROADCAST_INVALID",
                `broadcast is invalid: must take at most ${BROADCAST_BYTES} bytes`,
            );
        }
        const reference = { ...target, scope };
        const authorization = await this.store.authorizeHere(
            Transaction.reading(this.store.database),
            scope,
            caller,
        );
        if (!(await this.#lists(authorization, reference))) {
            throw CallError.missing(target.type, target.id);
        }

        // send it to the scope's streams
        store.tracker.broadcast(ObjectSource.#eventTopic(scope), { ...reference, event });
    }

    /** The publications this store serves and follows, by name. */
    get publications(): ReadonlyMap<string, sync.Publication> {
        return new Map(
            [
                this.chainPublication,
                this.durablePublication,
                this.ephemeralPublication,
                this.externalPublication,
                this.accessPublication,
                ...this.store.publications,
            ].map((publication) => [publication.name, publication]),
        );
    }

    /** Build the replica a request of a served publication asks for. */
    buildReplica(request: sync.SubscriptionRecord): dataflow.Replica {
        return this.publication(request).replica(request);
    }

    /** Build the replica of one type, reusing an active built replica when given. */
    replicaOf(
        request: sync.SubscriptionRecord,
        object: ObjectType,
        built?: dataflow.Replica,
    ): dataflow.Replica | undefined {
        // narrow the queries to the type, as each copies its own and others may be undeclared yet
        const { queries } = QueriedParameters.parse(request.parameters);
        const named =
            queries === undefined
                ? undefined
                : Object.fromEntries(
                      Object.entries(queries).filter(
                          ([, query]) =>
                              query.object === object.name && query.package === object.package.id,
                      ),
                  );
        if (named !== undefined && Object.keys(named).length === 0) {
            return undefined;
        }

        // reuse the active replica when given, else build one, and take it where it copies the type
        const parameters =
            named === undefined
                ? request.parameters
                : { ...request.parameters, queries: JsonValue.of(named) };
        const replica = built ?? this.buildReplica({ ...request, parameters });

        return replica.tables.includes(object.table) ? replica : undefined;
    }

    /** Find the served publication a request asks for, refusing any other. */
    publication(request: Pick<sync.Subscription, "publication">): sync.Publication {
        const publication = this.publications.get(request.publication);
        if (publication === undefined) {
            throw ObjectError.of(
                "PUBLICATION_NOT_FOUND",
                `publication '${request.publication}' not found`,
            );
        }

        return publication;
    }

    /** Open a publisher for a follower below in this process, such as a home of a space. */
    publisher(follower: Subject): sync.Publisher {
        return {
            stream: (subscription, signal) =>
                this.replicate(subscription, subscription.after, { subject: follower }, signal),
            request: async (subscription) => await this.request(subscription),
        };
    }

    /** Record a caller's request here, which the stream serving it follows on any instance. */
    async request(
        subscription: sync.Subscription,
        caller = this.#inProcessOf(subscription),
    ): Promise<void> {
        await sync.Subscription.request(this.store.database, subscription, caller);
    }

    /** Record an authenticated caller's request of its own stream. */
    async requestFrom(subscription: sync.Subscription, context: RequestContext): Promise<void> {
        // read the subscription by its publication, authorize the follower, and require an authenticated caller
        const publication = this.publication(subscription);
        const read = publication.read(subscription);
        this.store.requireProtocolSubscription(context, subscription);
        await this.#authorizeFollower(publication, read, context);
        const caller = ObjectSource.#caller(context, subscription);
        if (caller === undefined) {
            throw ObjectError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller credential is missing",
            );
        }
        await this.request(read, caller);
    }

    /** Key an authenticated caller by subject, credential and log, absent for an anonymous one. */
    static #caller(
        context: RequestContext,
        subscription: Pick<sync.Subscription, "revision">,
    ): string | undefined {
        // tell apart one subject's followers by credential and by the database each replicates into
        const { authentication } = context;
        if (authentication === undefined) {
            return undefined;
        }
        const subject = Subject.key(authentication.caller.subject);
        const credential = Credential.key(authentication.credential);

        return `${subject} ${credential} ${subscription.revision.log}`;
    }

    /** Stream a replica's pages to a database in this process, never back to their source. */
    async *publish(
        subscription: sync.Subscription,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        // refuse a subscriber whose rows the replica would send back
        const replica = this.buildReplica(subscription);
        const { origin } = subscription;
        if (origin !== undefined) {
            await replica.requireAcyclic(this.store.database, origin);
        }

        // follow a scope's ephemeral or external objects as the follow's principal
        const publication = this.publication(subscription);
        if (publication === this.ephemeralPublication || publication === this.externalPublication) {
            yield* this.#followSeparate(publication, subscription, signal);
            return;
        }

        // read the caller the stream is for, absent for the store itself
        const { after, ...request } = subscription;
        const subject =
            request.subject === undefined || Subject.same(request.subject, this.store.principal)
                ? undefined
                : request.subject;

        // follow the stream's remote rows at their homes, except for a caller's own follow
        const isCallerFollow = subject !== undefined && publication === this.durablePublication;
        const demand =
            publication === this.durablePublication && !isCallerFollow
                ? this.#followQueries(subscription.scope, signal)
                : publication === this.accessPublication
                  ? this.#followAccess(subscription.scope)
                  : undefined;
        await demand?.take(subscription.parameters);

        // trace whether the store relays the follow
        const attributes = {
            "destack.replica.name": subscription.name,
            "destack.replica.scope": subscription.scope,
            "destack.replica.queries": Object.keys(replica.queries),
            "destack.replica.after": JSON.stringify(subscription.after ?? null),
            "destack.replica.previous": subscription.previous !== undefined,
        };
        const isRelayed = await this.#instruments.span(
            "destack.replica.publish",
            attributes,
            async (span) => {
                const relayed = await this.#isRelayed(subscription, publication, signal);
                span.setAttribute("destack.replica.relayed", relayed);

                return relayed;
            },
        );

        // read whom the rows are for
        const follower =
            subject === undefined
                ? { subject: this.store.principal }
                : await this.#followerOf(publication, request, subject);

        // pick the caller's access or follow, a relay, or the store's own rows
        const resumed = { ...request, ...(after === undefined ? {} : { after }) };
        const isAccess = subject !== undefined && publication === this.accessPublication;
        const pages = isAccess
            ? this.#callerAccess(resumed, follower, signal)
            : isCallerFollow
              ? this.#callerQueries(resumed, follower, signal)
              : subject !== undefined || isRelayed
                ? this.replicate(request, after, follower, signal, demand?.take)
                : this.#own(subscription, replica, signal, demand?.take);

        // relay events, mutation outcomes and confirmations
        const arrivals: sync.Broadcast[] = [];
        const outcomes: sync.MutationOutcome[] = [];
        const confirmations: string[] = [];
        let arrived = Promise.withResolvers<void>();
        const stop = this.store.relay((broadcasts) => {
            arrivals.push(...broadcasts);
            arrived.resolve();
        });
        const stopOutcomes =
            origin === undefined
                ? undefined
                : this.store.outbox?.listen(origin, (ended) => {
                      outcomes.push(...ended);
                      arrived.resolve();
                  });
        const stopConfirmations =
            origin === undefined
                ? undefined
                : this.store.outbox?.listenConfirmations(origin, (confirmed) => {
                      // buffer relayed confirmations to ride on the next data page with their rows
                      confirmations.push(...confirmed);
                  });
        const iterator = pages[Symbol.asyncIterator]();
        let next = Promise.allSettled([iterator.next()]);
        let last: sync.Page | undefined;
        let scopes: Pick<sync.Page, "scopes"> | undefined;
        try {
            while (true) {
                // mark each page with the scopes the store's own replica of the scope reads, read again at a reset, and the events arrived so far
                const won = await Promise.race([
                    next.then((reads) => ObjectSource.#take(reads)),
                    arrived.promise.then(() => undefined),
                ]);
                if (won !== undefined && won.done === true) {
                    return;
                } else if (won !== undefined) {
                    last = won.value;
                    next = Promise.allSettled([iterator.next()]);
                    scopes =
                        scopes === undefined || won.value.reset
                            ? await this.#readScopes(subscription)
                            : scopes;
                    const broadcasts = [...(won.value.broadcasts ?? []), ...arrivals.splice(0)];
                    const ended = outcomes.splice(0);
                    const mutations = [
                        ...new Set([...(won.value.mutations ?? []), ...confirmations.splice(0)]),
                    ];
                    yield {
                        ...won.value,
                        ...scopes,
                        ...(broadcasts.length === 0 ? {} : { broadcasts }),
                        ...(ended.length === 0 ? {} : { outcomes: ended }),
                        ...(mutations.length === 0 ? {} : { mutations }),
                    };
                }
                // send the arrived events once the follower has a position
                else {
                    arrived = Promise.withResolvers<void>();
                    if (last !== undefined) {
                        const broadcasts = arrivals.splice(0);
                        const ended = outcomes.splice(0);
                        yield {
                            ...last,
                            reset: false,
                            complete: true,
                            changes: [],
                            ...(broadcasts.length === 0 ? {} : { broadcasts }),
                            ...(ended.length === 0 ? {} : { outcomes: ended }),
                        };
                    }
                }
            }
        } finally {
            stopOutcomes?.(outcomes.splice(0));
            stopConfirmations?.(confirmations.splice(0));
            stop();

            // settle the page read ahead
            await next.then(([read]) => {
                if (read.status === "rejected" && read.reason !== signal.reason) {
                    throw read.reason;
                }
            });
            await iterator.return?.(undefined);
            await demand?.end();
        }
    }

    /** Report whether the store relays a scope's replica, waiting for its position. */
    async #isRelayed(
        subscription: sync.Subscription,
        publication: sync.Publication,
        signal: AbortSignal,
    ): Promise<boolean> {
        // relay a copied scope, else stream the store's own rows
        const { name, scope } = subscription;
        const { database, outbox } = this.store;
        const isAccess = publication === this.accessPublication && outbox !== undefined;
        const isElsewhere = outbox !== undefined && !this.store.isOwn(scope);
        const has = async () =>
            (await new sync.ReplicaSet(database).origin(name, scope)) !== undefined;
        if (!isAccess && !isElsewhere && !(await has())) {
            return false;
        }

        // wait until the replica has a position to relay
        await database.log.waitUntil(has, signal);

        return true;
    }

    /** Decide who an in-process caller's follow is for, as over a connection. */
    async #followerOf(
        publication: sync.Publication,
        request: Omit<sync.Subscription, "after">,
        subject: Subject,
    ): Promise<ReplicaFollower> {
        // decide as the caller at the store's time, which carries no credential, as a request of its own
        const { clock, environment } = this.store;
        const context: FollowContext = {
            caller: () => Caller.of(subject),
            access: () => AccessContext.of(Caller.of(subject), clock.now()),
            requestId: Uuid.v4(environment.random),
        };

        return publication.audience === "caller"
            ? { context }
            : await this.#follower(request, context);
    }

    /** Follow the access rows a caller's checks read in a scope's chain, recording its request. */
    async *#callerAccess(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        const requested = await this.#record(subscription, this.#inProcessOf(subscription));
        yield* this.#access(subscription, follower, { signal, drain: signal }, requested);
    }

    /** Follow a caller's queries in a scope, recording its request, as a connection does. */
    async *#callerQueries(
        subscription: sync.Subscription,
        follower: ReplicaFollower,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        const requested = await this.#record(subscription, this.#inProcessOf(subscription));
        yield* this.#ruled(subscription, { signal, drain: signal }, (lifetime) =>
            this.#durable(subscription, follower, lifetime, requested),
        );
    }

    /** Follow a scope's ephemeral or external objects in this process, as its signing principal. */
    async *#followSeparate(
        publication: sync.Publication,
        subscription: sync.Subscription,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        // decide the rows for the signing principal, recording its request as the store's own
        const follower = { subject: subscription.subject ?? this.store.principal };
        const requested = await this.#record(subscription, this.#inProcessOf(subscription));

        // follow the publication's storage
        yield* this.#ruled(subscription, { signal, drain: signal }, (lifetime) =>
            publication === this.ephemeralPublication
                ? this.#ephemeral(subscription, follower, lifetime, requested)
                : this.#external(subscription, follower, lifetime, requested),
        );
    }

    /** Stream the store's own rows to an in-process follower, following its request. */
    async *#own(
        subscription: sync.Subscription,
        replica: dataflow.Replica,
        signal: AbortSignal,
        reshaped: ((parameters: JsonObject) => Promise<void>) | undefined,
    ): AsyncGenerator<sync.Page> {
        // key the follower's request by its log beside the principal
        const requested = await this.#record(subscription, this.#inProcessOf(subscription));
        const request = this.#streamRequest(
            requested,
            subscription.parameters,
            (parameters) => this.buildReplica({ ...subscription, parameters }).queries,
            reshaped,
        );

        // compile the previous queries
        const previousQueries = ObjectSource.#previous(
            subscription.previous,
            (asked) => this.buildReplica({ ...subscription, parameters: asked }).queries,
        );

        // stream from the follower's position
        yield* this.store.feed.subscribe(replica.queries, subscription.after, signal, {
            ...(request === undefined ? {} : { request }),
            ...(previousQueries === undefined ? {} : { previous: previousQueries }),
        });
    }

    /** Read the scopes the store's replica of a scope reads, none for an unfollowed scope. */
    async #readScopes(
        subscription: Pick<sync.Subscription, "scope">,
    ): Promise<Pick<sync.Page, "scopes">> {
        // read the chain of the store's replica of the scope, if it follows one
        const name = Shape.replicaName(DURABLE_PUBLICATION);
        const { database } = this.store;
        const followed = await new sync.ReplicaSet(database).subscription(name, subscription.scope);
        if (followed === undefined) {
            return {};
        }
        const replica = new dataflow.Replica({ name, scope: subscription.scope, tables: [] });

        return { scopes: [...(await replica.chain(database))] };
    }

    /** Stream the store's own pages after a position as its principal, recording no request. */
    async *pages(
        subscription: sync.Subscription,
        after: LogPosition | undefined,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        const follower = { subject: this.store.principal };
        yield* this.#replicate(subscription, after, follower, signal, { requested: undefined });
    }

    /** Stream a replica's pages to a database below in this process. */
    async *replicate(
        request: sync.Subscription,
        after: LogPosition | undefined,
        follower: ReplicaFollower,
        signal: AbortSignal,
        reshaped?: (parameters: JsonObject) => Promise<void>,
    ): AsyncGenerator<sync.Page> {
        const requested = await this.#record(request, this.#inProcessOf(request));
        yield* this.#replicate(request, after, follower, signal, {
            requested,
            ...(reshaped === undefined ? {} : { reshaped }),
        });
    }

    /** Stream a replica's pages to a database below, serving its follower's request. */
    async *#replicate(
        request: sync.Subscription,
        after: LogPosition | undefined,
        follower: ReplicaFollower,
        signal: AbortSignal,
        serving: {
            readonly requested: Recorded | undefined;
            readonly drain?: AbortSignal;
            /** Follow a reshaped request's queries at their homes first, absent at their home. */
            readonly reshaped?: (parameters: JsonObject) => Promise<void>;
        },
    ): AsyncGenerator<sync.Page> {
        // require the replicated scope to contain the follower's for a chain
        const publication = this.publication(request);
        if (publication.audience === "contained") {
            await this.#requireContaining(request, follower);
        }

        // allow the follower to a chain by containment and to the universe's rows as their reader
        const audience = await this.#replicaAudience(publication, request, follower, signal);

        // relay a replicated scope once its replica has a position, to followers other than its source
        const replica = publication.replica(request);
        const { previous, origin } = request;
        await new sync.ReplicaSet(this.store.database).requireRelayable(
            request.name,
            request.scope,
        );
        if (origin !== undefined) {
            await replica.requireAcyclic(this.store.database, origin);
        }

        // stream the replica from the parameters it reflects, publishing past commits in its follower's chain
        const streamRequest = this.#streamRequest(
            serving.requested,
            request.parameters,
            (parameters) => publication.replica({ ...request, parameters }).queries,
            serving.reshaped,
        );
        let stream: dataflow.Stream | undefined;
        const targeted = await this.#containing(request, follower);
        const previousQueries = ObjectSource.#previous(
            previous,
            (asked) => publication.replica({ ...request, parameters: asked }).queries,
        );
        const pages = this.store.feed.subscribe(replica.queries, after, signal, {
            audience,
            scopes: [...new Set([replica.scope, ...replica.reads, ...targeted])],
            ...(request.pending === undefined ? {} : { pending: request.pending }),
            ...(serving.drain === undefined ? {} : { drain: serving.drain }),
            ...(streamRequest === undefined ? {} : { request: streamRequest }),
            ...(previousQueries === undefined ? {} : { previous: previousQueries }),
            opened: (opened) => {
                stream = opened;
            },
        });

        // send a relayed replica's home position with each completed page at this database's head
        const isRelayed =
            (await new sync.ReplicaSet(this.store.database).origin(request.name, request.scope)) !==
            undefined;
        yield* isRelayed ? this.#originating(pages, request, () => stream?.beat()) : pages;
    }

    /** Send a relayed replica's home position with each completed page and each move of it. */
    async *#originating(
        pages: AsyncIterable<sync.Page>,
        request: Pick<sync.Subscription, "name" | "scope">,
        beat: () => void,
    ): AsyncGenerator<sync.Page> {
        // read the pages one at a time, closing them once the follower stops
        const { database } = this.store;
        const { lag } = this.store.authorizer.schema;
        const iterator = pages[Symbol.asyncIterator]();
        let next: Promise<IteratorResult<sync.Page>> | undefined;
        let caught: sync.Page | undefined;
        try {
            for (;;) {
                // wait for the pending page or a move of the relayed replica's mark
                const moved = Promise.withResolvers<undefined>();
                const unwatch = new sync.ReplicaSet(database).watchMarked(request, () =>
                    moved.resolve(undefined),
                );
                next ??= iterator.next();
                const result = await Promise.race([next, moved.promise]).finally(unwatch);
                next = result === undefined ? next : undefined;
                const isLive = new sync.ReplicaSet(database).isLive(
                    request.name,
                    request.scope,
                    lag,
                );

                // forward a moved home position, or beat a stream behind this log's head
                if (result === undefined) {
                    const forwarded = await this.#forwarded(request, caught, isLive, beat);
                    caught = forwarded ?? caught;
                    if (forwarded !== undefined) {
                        yield forwarded;
                    }
                }
                // end with the stream
                else if (result.done === true) {
                    return;
                }
                // forward a bare page while live, which keeps the follower live
                else if (ObjectSource.#isBare(result.value)) {
                    if (isLive) {
                        const origin = await this.#originOf(request, result.value.position);
                        caught = origin === undefined ? result.value : { ...result.value, origin };
                        yield caught;
                    }
                }
                // attach the home position to a completed page a follower records
                else {
                    const page = result.value;
                    const origin = page.complete
                        ? await new sync.ReplicaSet(database).originAt(request, page.position)
                        : undefined;
                    const sent = origin === undefined ? page : { ...page, origin };
                    caught = page.complete ? sent : undefined;
                    yield sent;
                }
            }
        } finally {
            // close the pages behind any pending read, which the stream's signal ends
            void iterator.return?.().catch(() => {});
        }
    }

    /** Answer the bare page forwarding a relayed replica's moved mark, or beat a stream behind. */
    async #forwarded(
        request: Pick<sync.Subscription, "name" | "scope">,
        caught: sync.Page | undefined,
        isLive: boolean,
        beat: () => void,
    ): Promise<sync.Page | undefined> {
        // forward nothing before a completed page, while stale, or for a mark that did not move
        const { database } = this.store;
        const marked = sync.ReplicaSet.position(
            new sync.ReplicaSet(database).marked(request.name, request.scope),
        );
        const origin = caught?.origin;
        const isMoved =
            marked !== undefined &&
            (origin === undefined ||
                origin.log !== marked.log ||
                LogPosition.isAfter(marked, origin));
        if (caught === undefined || marked === undefined || !isLive || !isMoved) {
            return undefined;
        }

        // beat a stream behind this log's head, which then publishes the mark itself
        const head = await database.log.position();
        if (LogPosition.isAfter(head, caught.position)) {
            beat();

            return undefined;
        }

        return {
            reset: false,
            complete: true,
            changes: [],
            position: caught.position,
            origin: marked,
        };
    }

    /** Decide whether a page only moves a position: no rows, results, reset or reshape. */
    static #isBare(page: sync.Page): boolean {
        return (
            page.complete &&
            !page.reset &&
            page.changes.length === 0 &&
            (page.results ?? []).length === 0 &&
            page.parameters === undefined &&
            page.scopes === undefined &&
            page.subjects === undefined
        );
    }

    /** Read the home position a relayed replica's rows reflect at a position of this log. */
    async #originOf(
        request: Pick<sync.Subscription, "name" | "scope">,
        position: LogPosition,
    ): Promise<LogPosition | undefined> {
        // take the mark once the log has nothing past the position, else what the rows recorded
        const { database } = this.store;
        const head = await database.log.position();
        const marked = sync.ReplicaSet.position(
            new sync.ReplicaSet(database).marked(request.name, request.scope),
        );
        const isCaughtUp = !LogPosition.isAfter(head, position);

        return marked !== undefined && isCaughtUp
            ? marked
            : await new sync.ReplicaSet(database).originAt(request, position);
    }

    /** Require a chain replica's scope and claimed chain to contain the follower's scope. */
    async #requireContaining(request: sync.Subscription, follower: ReplicaFollower): Promise<void> {
        // require the replicated scope among the follower's scopes
        const chain = ObjectSource.#chainParameters(request);
        const scopes = await this.#containing(request, follower);
        if (!scopes.has(request.scope)) {
            throw ObjectError.of(
                "SCOPE_NOT_FOUND",
                `'${request.target}' in '${request.scope}' not found`,
            );
        }

        // require a chain's scopes and the scopes it replicates to be the follower's scopes
        const claimed = [
            ...(chain?.scopes ?? []),
            ...(chain?.replicated ?? []).map((replicated) => replicated.scope),
        ];
        const foreign = claimed.find((scope) => !scopes.has(scope));
        if (foreign !== undefined) {
            throw ObjectError.of(
                "SCOPE_NOT_FOUND",
                `'${request.target}' in '${foreign}' not found`,
            );
        }
    }

    /** Read a follower's scope and the scopes containing it. */
    async #containing(request: sync.Subscription, follower: ReplicaFollower): Promise<Set<string>> {
        // read an outside follower's scopes via its relays, without trusting an unvalidated target
        const chain = ObjectSource.#chainParameters(request);
        const via = chain?.via ?? [];
        if (via.length > 0) {
            return await this.#viaScopes(request.scope, via, chain?.between ?? []);
        }

        // read the chain above the follower's parent, else above the target
        const parent = "subject" in follower ? follower.parent : undefined;
        const links = await Scope.chain(this.store.database.snapshot(), parent ?? request.target);

        return new Set([request.target, ...links.map((link) => link.object.id)]);
    }

    /** Read the via scopes' chains, each with the replicated scope and those between. */
    async #viaScopes(
        scope: string,
        via: readonly string[],
        between: readonly string[],
    ): Promise<Set<string>> {
        // require each replicated scope's chain to contain the replicated scope
        const chains = await Scope.chains(this.store.database.snapshot(), via);
        const scopes = new Set<string>();
        for (const relay of via) {
            const ids = chains.get(relay)?.map((link) => link.object.id) ?? [];
            if (!ids.includes(scope)) {
                throw ObjectError.of("SCOPE_NOT_FOUND", `'${relay}' in '${scope}' not found`);
            }
            for (const id of ids) {
                scopes.add(id);
            }
        }

        // require each scope between to contain a replicated scope
        const outside = between.find((id) => !scopes.has(id));
        if (outside !== undefined) {
            throw ObjectError.of("SCOPE_NOT_FOUND", `replicated scopes in '${outside}' not found`);
        }

        return new Set([...scopes, Scope.universe.id]);
    }

    /** Require a reader to have `replicate` on the scope it replicates a chain via. */
    async requireReplicateVia(
        via: string,
        reader: AccessContext,
        within?: readonly ObjectReference[],
    ): Promise<void> {
        // require a scope type with replicas of its chain
        const { database } = this.store;
        const scope = await Scope.object(database.snapshot(), via);
        const policy = this.store.authorizer.schema.policy(scope);
        if (!Object.hasOwn(policy.definition.permissions, REPLICATE)) {
            throw ObjectError.of(
                "CHAIN_REPLICAS_DENIED",
                `chain replica of a ${scope.type} is forbidden: unsupported for ${scope.type}s`,
            );
        }

        // authorize the follower where it is placed
        const authorization = await this.store.authorize(
            Transaction.reading(database),
            via,
            reader,
            within === undefined ? {} : { within },
        );
        await authorization.require(policy.permission(REPLICATE), scope);
    }

    /** Open the audience a relayed replica is decided for. */
    async #replicaAudience(
        publication: sync.Publication,
        request: sync.Subscription,
        follower: ReplicaFollower,
        signal: AbortSignal,
    ): Promise<dataflow.Audience> {
        // relay a chain's access rows to the store's principal whole, as their source published them to it
        const isPrincipal =
            "subject" in follower && Subject.same(follower.subject, this.store.principal);
        if (publication === this.accessPublication && isPrincipal) {
            return dataflow.EVERYONE;
        }

        // read the scopes a follower outside the chains replicas them via
        const isContained = publication.audience === "contained";
        const via = isContained ? (ObjectSource.#chainParameters(request)?.via ?? []) : [];
        const replicating = via.length === 0 ? {} : { via };

        // decide a principal's chain by containment in the universe as a principal inside its parent's chain
        if ("subject" in follower && isContained) {
            return Follower.of(
                this.store,
                Scope.universe.id,
                AccessContext.of(Caller.of(follower.subject), this.store.clock.now()),
                {
                    isContained,
                    within: await this.#within(follower.parent ?? request.target),
                    ...replicating,
                    signal,
                },
            );
        }
        // decide a principal's other rows in the replicated scope
        else if ("subject" in follower) {
            const { parent } = follower;
            const within = parent === undefined ? [] : await this.#within(parent);

            return Follower.of(
                this.store,
                request.scope,
                AccessContext.of(Caller.of(follower.subject), this.store.clock.now()),
                { within, signal },
            );
        }
        // decide by containment
        else if (isContained) {
            const decided = via.length === 0 ? request.target : request.scope;

            return Follower.of(this.store, decided, follower.context.access(decided), {
                isContained,
                ...replicating,
                signal,
            });
        }
        // decide a caller in a relayed replica's scope here, else in the replicated scope at its home
        else {
            const { database } = this.store;
            const { tables } = publication.replica(request);
            const replicated = await Promise.all(
                tables.map((table) =>
                    sync.ReplicaSet.isReplicated(database.snapshot(), request.scope, table),
                ),
            );
            const scope = replicated.every(Boolean) ? request.target : request.scope;

            return Follower.of(this.store, scope, follower.context.access(scope), { signal });
        }
    }

    /** List a principal's scopes: a scope and its enclosing scopes below the universe. */
    async #within(
        scope: string,
        view: Snapshot = this.store.database.snapshot(),
    ): Promise<ObjectReference[]> {
        const links = await Scope.chain(view, scope);

        return links.flatMap((link) => (link.object.id === Scope.universe.id ? [] : [link.object]));
    }

    /** Decide whether a caller may list a served durable object. */
    async #lists(authorization: Authorization, reference: ObjectReference): Promise<boolean> {
        const object = this.store.objects.find(
            (entry) =>
                entry.storage === "durable" &&
                entry.name === reference.type &&
                entry.policy.definition.packageId === reference.packageId,
        );
        const permission = object?.listing;

        return (
            permission !== undefined && (await authorization.check(permission, reference)).isAllowed
        );
    }

    /** Take a settled read's value, rethrowing its failure. */
    static #take<Value>([read]: [PromiseSettledResult<Value>]): Value {
        if (read.status === "rejected") {
            throw read.reason;
        }

        return read.value;
    }

    /** Interleave a stream's pages with the readable objects' events, once it yielded a page. */
    async *#interleave(
        pages: AsyncGenerator<sync.Page>,
        events: ScopeEvents,
        audience: Pick<Follower, "authorization">,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        // decide each object's events once per access the audience has
        const readable = new Map<string, boolean>();
        let decider = audience.authorization;
        let last: sync.Page | undefined;
        let next = Promise.allSettled([pages.next()]);
        try {
            while (!signal.aborted) {
                // wait for the next page, or for events once a page gave their position
                const arrived =
                    last !== undefined && events.received.length > 0
                        ? { kind: "events" as const }
                        : await Promise.race([
                              next.then((reads) => ({
                                  kind: "page" as const,
                                  page: ObjectSource.#take(reads),
                              })),
                              ...(last === undefined
                                  ? []
                                  : [
                                        events.arrival.promise.then(() => ({
                                            kind: "events" as const,
                                        })),
                                    ]),
                          ]);

                // yield the next page
                if (arrived.kind === "page") {
                    if (arrived.page.done === true) {
                        return;
                    }
                    last = arrived.page.value;
                    next = Promise.allSettled([pages.next()]);
                    yield arrived.page.value;
                    continue;
                }
                events.arrival = Promise.withResolvers<void>();

                // yield the events readable under the audience's current access, deciding again once it changed
                const { authorization } = audience;
                if (authorization !== decider) {
                    readable.clear();
                    decider = authorization;
                }
                const broadcasts = await this.#readable(
                    events.received.splice(0),
                    readable,
                    authorization,
                );
                if (broadcasts.length > 0 && last !== undefined) {
                    yield {
                        reset: false,
                        complete: true,
                        changes: [],
                        position: last.position,
                        broadcasts,
                    };
                }
            }
        } finally {
            // settle the page read ahead
            await next.then(([read]) => {
                if (read.status === "rejected" && read.reason !== signal.reason) {
                    throw read.reason;
                }
            });
            await pages.return(undefined);
        }
    }

    /** Filter the events of objects the caller may list, remembering each object's decision. */
    async #readable(
        sent: readonly JsonValue[],
        readable: Map<string, boolean>,
        authorization: Authorization,
    ): Promise<sync.Broadcast[]> {
        const broadcasts: sync.Broadcast[] = [];
        for (const entry of sent) {
            // decide each object once
            const { event, ...reference } = SENT_EVENT.parse(entry);
            const topic = ObjectReference.key(reference);
            let isRead = readable.get(topic);
            if (isRead === undefined) {
                isRead = await this.#lists(authorization, reference);
                readable.set(topic, isRead);
            }

            // take a readable object's event
            if (isRead) {
                broadcasts.push({ topic, event });
            }
        }

        return broadcasts;
    }

    /** Build a caller's replica feed options, following its request across its chain. */
    #feedOptions(
        subscription: sync.Subscription,
        audience: dataflow.Audience,
        scopes: readonly string[],
        lifetime: StreamLifetime,
        serving: {
            readonly requested: Recorded | undefined;
            readonly compile: (parameters: JsonObject) => Record<string, sync.Query>;
            readonly previous?: Readonly<Record<string, sync.Query>> | null;
        },
    ): dataflow.FeedOptions {
        // follow the request, draining with the request's close
        const { refresh } = subscription;
        const { requested, compile, previous } = serving;
        const request = this.#streamRequest(requested, subscription.parameters, compile);

        return {
            audience,
            scopes,
            drain: lifetime.drain,
            ...(request === undefined ? {} : { request }),
            ...(previous === undefined ? {} : { previous }),
            ...(refresh === undefined ? {} : { every: Duration.milliseconds(refresh.every) }),
        };
    }

    /** Compile the previous queries, `null` for parameters that no longer compile. */
    static #previous(
        previous: JsonObject | undefined,
        compile: (parameters: JsonObject) => Readonly<Record<string, sync.Query>> | null,
    ): Readonly<Record<string, sync.Query>> | null | undefined {
        if (previous === undefined) {
            return undefined;
        }
        try {
            return compile(previous);
        } catch (error: unknown) {
            if (
                error instanceof schema.Error ||
                ObjectError.is(error, "OBJECT_NOT_FOUND") ||
                DatabaseError.is(error, "QUERY_INVALID")
            ) {
                return null;
            }
            throw error;
        }
    }

    /** Build the request a stream follows, absent without one. */
    #streamRequest(
        requested: Recorded | undefined,
        parameters: JsonObject,
        compile: (parameters: JsonObject) => Record<string, sync.Query>,
        reshaped?: (parameters: JsonObject) => Promise<void>,
    ): dataflow.StreamRequest | undefined {
        return requested === undefined
            ? undefined
            : {
                  ...requested,
                  feed: this.store.feed,
                  parameters,
                  queries: async (asked) => {
                      await reshaped?.(asked);

                      return compile(asked);
                  },
              };
    }

    /** Record a caller's request here, with when its session lapses. */
    async #record(
        subscription: sync.Subscription,
        caller: string,
        lapsesAt?: number,
    ): Promise<Recorded> {
        // record the request, keyed by the caller
        await sync.Subscription.request(this.store.database, subscription, caller);
        const { name, scope, target } = subscription;
        const key = { name, scope, target, caller };

        return lapsesAt === undefined ? { key } : { key, lapsesAt };
    }

    /** Key an in-process follower's requests by the store's principal and the follower's log. */
    #inProcessOf(subscription: Pick<sync.Subscription, "origin">): string {
        const owner = Subject.key(this.store.principal);

        return subscription.origin === undefined ? owner : `${owner} ${subscription.origin}`;
    }

    /** Mark each page with its scopes and subjects, and each completed one with its event. */
    static async *#marking(
        pages: AsyncIterable<sync.Page>,
        marks: Pick<sync.Page, "scopes" | "subjects">,
    ): AsyncGenerator<sync.Page> {
        for await (const page of pages) {
            yield { ...page, ...marks };
        }
    }

    /** Read the access deciding a stream's rows, and whether it decided a replica's rows. */
    async #resume(
        audience: Follower,
        subscription: Pick<sync.Subscription, "access">,
    ): Promise<{ readonly access: AccessDigest; readonly isResumed: boolean }> {
        // read the access now, and the one the replica recorded
        const access = await audience.access();
        const recorded =
            subscription.access === undefined ? undefined : AccessDigest.parse(subscription.access);

        return recorded?.same(access) === true
            ? { access: recorded.extend(access.rules), isResumed: true }
            : { access, isResumed: false };
    }

    /** Mark a completed page with the access that decided its rows, once for each access. */
    async *#decidedBy(
        pages: AsyncIterable<sync.Page>,
        access: AccessDigest,
    ): AsyncGenerator<sync.Page> {
        // mark completed pages alone, as a replica records its access with them
        let marked: AccessSchema | undefined;
        let decided = access;
        let { caller } = access;
        for await (const { access: deciding = caller, ...page } of pages) {
            caller = deciding;
            const { schema: declared } = this.store.authorizer;
            const isChanged = declared !== marked || caller !== decided.caller;
            if (page.complete && isChanged) {
                marked = declared;
                const rules = await declared.rules(this.store.environment.crypto);
                decided = new AccessDigest(caller, decided.rules).extend(rules);
                yield { ...page, access: decided.toString() };
            } else {
                yield page;
            }
        }
    }

    /** Read the tracker topic of a scope's object events. */
    static #eventTopic(scope: string): string {
        return `event/${scope}`;
    }

    /** Reflect the refusals of a stream's queries in its pages once they change. */
    static async *#reflecting(
        pages: AsyncIterable<sync.Page>,
        parameters: JsonObject,
        refusals: () => Compilation["refusals"],
    ): AsyncGenerator<sync.Page> {
        let asked = parameters;
        let sent: Compilation["refusals"] = {};
        for await (const page of pages) {
            // reflect them with the parameters the page answers
            asked = page.parameters ?? asked;
            const current = refusals();
            const isChanged = canonicalize(current) !== canonicalize(sent);
            sent = current;
            yield page.parameters === undefined && !isChanged
                ? page
                : { ...page, parameters: ObjectSource.#reflect(asked, current) };
        }
    }

    /** Reflect a stream's parameters with the refusals of its queries. */
    static #reflect(parameters: JsonObject, refusals: Compilation["refusals"]): JsonObject {
        const asked = Object.fromEntries(
            Object.entries(parameters).filter(([key]) => key !== "refusals"),
        );

        return Object.keys(refusals).length === 0 ? asked : { ...asked, refusals };
    }
}

/** A follower's request as this source records it. */
type Recorded = Pick<dataflow.StreamRequest, "key" | "lapsesAt">;

/** Who a relayed replica is decided for: a principal where its rows live, or the caller. */
export type ReplicaFollower =
    | {
          /** The principal the replica is decided for. */
          readonly subject: Subject;
          /** The scope containing the follower's scope, when this database has no replica of it. */
          readonly parent?: string;
      }
    | { readonly context: FollowContext };

/** What deciding a follower reads of its request: the caller, its access, and its identifier. */
type FollowContext = Pick<RequestContext, "caller" | "access" | "requestId">;

/** How long a stream follows: until its signal aborts, draining once its caller closes. */
interface StreamLifetime {
    /** The signal ending the stream at once. */
    readonly signal: AbortSignal;
    /** The signal ending the stream at its next completed page. */
    readonly drain: AbortSignal;
}

/** How long a stream follows. */
const StreamLifetime = {
    /** Follow for as long as a request lasts. */
    of(context: RequestContext): StreamLifetime {
        return { signal: context.request.signal, drain: context.drain };
    },
};

/** A stream's follow of rows homed elsewhere, as long as the stream lasts. */
interface StreamFollow {
    /** Follow what the stream's parameters ask for, and let go of what they dropped. */
    readonly take: (parameters: JsonObject) => Promise<void>;
    /** Let go of everything the stream followed. */
    readonly end: () => Promise<void>;
}
