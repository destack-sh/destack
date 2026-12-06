import {
    ObjectReference,
    Scope,
    Subject,
    SyncError,
    ObjectTypeReference,
    replica,
    replicaPosition,
} from "@destack/sync";
import { type Audience, Watch } from "@destack/sync/dataflow";
import {
    AccessContext,
    AccessError,
    PermissionReference,
    type Permission,
    throughRelations,
    decisionTables,
    accessRelationship,
    accessRole,
    accessRolePermission,
} from "@destack/access";
import { earliest } from "@destack/access/authorizer";
import { journal } from "../stack/db.ts";
import {
    DatabaseError,
    sql,
    Condition,
    type Row,
    type SQL,
    TABLE,
    type Table,
    Change,
    type LogPosition,
} from "@destack/db";
import { Transaction } from "@destack/db/database";
import { canonicalize, Digest, type DigestCrypto } from "@destack/schema";
import { type ObjectStorage, ObjectType } from "../object/object.ts";
import type { Authorization } from "./authorization.ts";
import type { ObjectStore } from "./store.ts";

/** The columns that store a row's parent. */
const PARENT_COLUMNS = ["parentPackageId", "parentType", "parentId"] as const;

/** What a guard conceals from a reader: whole rows from a replica, guarded fields from a call. */
type Concealment = "rows" | "fields";
/** A follower of a scope's stream: the rows and fields its access gives it. */
/** The audience access decides: a reader's rows of a scope's objects. */
export class Follower implements Audience {
    /** The store serving the objects. */
    readonly #store: ObjectStore;
    /** The scope the stream follows. */
    readonly #scope: string;
    /** The caller following the stream. */
    readonly #caller: AccessContext;
    /** The types whose personal values the stream showed, journaled once each. */
    readonly #revealed = new Set<ObjectType>();
    /** Authorize the follower again, as it resolves access once access changes. */
    readonly #reauthorize: () => Promise<Authorization>;
    /** The object types the store knows, by table. */
    readonly #objects: ObjectTypeIndex;
    /** The caller's access, resolved again once access changes. */
    #authorization: Authorization;
    /** The key of the caller's access inputs. */
    #key: string | undefined;
    /** The earliest time the caller's access changes by itself. */
    #until: number | undefined;
    /** Where the followed objects live. */
    readonly #storage: ObjectStorage;
    /** The durable log position access was decided at, for ephemeral and external objects. */
    #decided: LogPosition | undefined;
    /** Whether the follower has every row by containing the scope, deciding guarded fields. */
    readonly #isContained: boolean;
    /** What the guard conceals from the reader: whole rows, or guarded fields. */
    readonly #concealment: Concealment;
    /** The scopes below the followed one whose access decided rows. */
    readonly #below = new Set<string>();
    /** The scopes an outside follower replicates via, with the rows deciding its replication. */
    readonly #via: readonly Relay[];
    /** The deciding access rows of the chain and lower scopes, none for ephemeral or external. */
    watches: readonly Watch[];

    /** Serve a caller of a scope with resolved access. */
    private constructor(
        store: ObjectStore,
        scope: string,
        caller: AccessContext,
        reauthorize: () => Promise<Authorization>,
        authorization: Authorization,
        storage: ObjectStorage,
        decided: LogPosition | undefined,
        isContained: boolean,
        via: readonly Relay[],
        concealment: Concealment,
    ) {
        // set the inputs and watch access
        this.#store = store;
        this.#scope = scope;
        this.#caller = caller;
        this.#reauthorize = reauthorize;
        this.#objects = new ObjectTypeIndex(
            store.known.filter((known) => known instanceof ObjectType),
        );
        this.#authorization = authorization;
        this.#until = authorization.access.until;
        this.#storage = storage;
        this.#decided = decided;
        this.#isContained = isContained;
        this.#via = via;
        this.#concealment = concealment;
        this.watches = this.#watched();
    }

    /** Resolve a reader's access to a scope's objects: a remote caller or a replica's principal. */
    static async of(
        store: ObjectStore,
        scope: string,
        reader: AccessContext,
        options: {
            readonly storage?: ObjectStorage;
            readonly isContained?: boolean;
            readonly within?: readonly ObjectReference[];
            readonly via?: readonly string[];
        } = {},
    ): Promise<Follower> {
        // decide ephemeral and external objects at the durable position
        const storage = options.storage ?? "durable";
        const isContained = options.isContained ?? false;
        const decided = storage === "durable" ? undefined : await store.database.log.position();

        // read the scopes a follower replicates chains via
        const via =
            options.via === undefined ? [] : await Follower.#relays(store, options.via, reader);

        // authorize the reader now as a principal, a contained caller or a remote caller this store serves
        const reauthorize = async () => {
            // decide at the current time
            const current: AccessContext = { ...reader, now: store.clock.now() };
            const authorization = await (!AccessContext.isRemote(current)
                ? store.authorize(Transaction.reading(store.database), scope, current, {
                      within: options.within ?? [],
                  })
                : isContained
                  ? store.authorize(Transaction.reading(store.database), scope, current)
                  : store.authorizeHere(Transaction.reading(store.database), scope, current));

            // require the follower to replicate the scopes it replicates chains via
            await Promise.all(via.map((relay) => relay.require()));

            return authorization;
        };

        return new Follower(
            store,
            scope,
            reader,
            reauthorize,
            await reauthorize(),
            storage,
            decided,
            isContained,
            via,
            "rows",
        );
    }

    /** Decide rows by a fixed authorization, such as a call's over its own view. */
    static async bound(
        store: ObjectStore,
        scope: string,
        authorization: Authorization,
        storage: ObjectStorage,
    ): Promise<Follower> {
        // decide ephemeral and external objects at the durable position
        const decided = storage === "durable" ? undefined : await store.database.log.position();

        return new Follower(
            store,
            scope,
            authorization.context(),
            async () => authorization,
            authorization,
            storage,
            decided,
            false,
            [],
            "fields",
        );
    }

    /** Read the rows deciding whether a follower may replicate its via scopes. */
    static async #relays(
        store: ObjectStore,
        via: readonly string[],
        reader: AccessContext,
    ): Promise<Relay[]> {
        // read the scopes' chains at once
        const chains = await Scope.chains(store.database.snapshot(), via);

        return [...chains].map(([id, links]) => {
            // refuse an unknown scope
            const [{ object: scope }] = links;
            if (scope.id !== id) {
                throw SyncError.of("SCOPE_NOT_FOUND", `scope '${id}' not found`);
            }

            // watch the scope's row where this database maps its type, and the access rows of its chain
            const mapping = store.authorizer.schema.mapping(scope);
            const local: Watch[] =
                mapping === undefined
                    ? []
                    : [Watch.of(mapping.table, [scope.scope], { [mapping.id]: id })];
            const chain = links.map((link) => link.object.id);

            return {
                scope: id,
                watches: [...local, ...store.authorizer.chain.watch(chain)],
                require: () => store.source.requireReplicateVia(id, reader),
            };
        });
    }

    /** The scope's object, absent for a scope the database does not know. */
    get scope(): ObjectReference | undefined {
        return this.#authorization.access.scopes[0];
    }

    /** Match the rows of a table the caller may list, which `visible` decides unless exact. */
    async candidates(table: Table, permission?: string): Promise<SQL> {
        // leave the journal and the replicas' records to their queries, and match no rows of a table no type here lists
        const listed = this.#listed(table, permission);
        if (listed === "query") {
            return sql`true`;
        } else if (listed === "none") {
            return sql`false`;
        }
        // match every row at its home in another scope, or published here, each decided apart
        else if (this.#isElsewhere(listed.object) || this.#authorization.isTarget(listed.object)) {
            return sql`true`;
        }

        // match the candidates of the query's permission
        return await this.#authorization.candidates(listed.object, listed.listing, listed.required);
    }

    /** Refuse a query of a type whose `list` the caller's grants do not give. */
    requireListed(table: Table): void {
        // allow unlisted tables and grantable listings
        const listed = this.#listed(table);
        const access = this.#authorization.access;
        if (listed === "query" || listed === "none" || access.isGrantable(listed.listing)) {
            return;
        }

        // refuse the listing
        const target = {
            type: listed.object.name,
            plural: listed.object.plural,
            scope: this.#scope,
            state: "scope",
        } as const;
        const caller = access.context.subject;
        throw AccessError.of(
            "PERMISSION_DENIED",
            PermissionReference.forbidden(listed.listing, target, caller),
            { data: PermissionReference.denial(listed.listing, target, caller) },
        );
    }

    /** Report whether the candidates match exactly, as for the journal and unlisted tables. */
    isExact(table: Table, permission?: string): boolean {
        const listed = this.#listed(table, permission);

        return listed === "query" || listed === "none";
    }

    /** Match exactly the rows of a table the caller may list, for reads of related rows. */
    async readable(table: Table): Promise<SQL> {
        // leave the journal and the replicas' records to their queries, and match no rows of a table no type here lists
        const listed = this.#listed(table);
        if (listed === "query") {
            return sql`true`;
        } else if (listed === "none") {
            return sql`false`;
        }
        // refuse related rows at their home in other scopes, which each scope's chain decides apart
        else if (this.#isElsewhere(listed.object)) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `table '${table[TABLE].name}' is invalid: relations cannot read its rows, as their scopes decide them apart`,
            );
        }

        // match the rows the caller holds the query's permission on
        return this.#authorization.readable(listed.object, listed.listing, listed.required);
    }

    /** Report whether a type's rows live at their home in other scopes than the followed one. */
    #isElsewhere(object: ObjectType): boolean {
        return (
            object.storage === "durable" &&
            object.propagated === undefined &&
            !this.#store.database.replicates(object.table) &&
            !this.#authorization.isHomeOf(object)
        );
    }

    /** The name of the caller's access inputs and resolved access, apart from time. */
    get key(): string {
        const access = this.#authorization.access;
        this.#key ??= canonicalize({
            scope: this.#scope,
            context: { ...access.context, request: null, now: null },
            isContained: this.#isContained,
            via: this.#via.map((relay) => relay.scope),
            roles: access.grantedRoles,
            subjects: access.authority.subjects.map((subject) => Subject.key(subject)).toSorted(),
            chain: access.chainKey,
            decided: this.#decided?.sequence ?? null,
            concealment: this.#concealment,
        });

        return this.#key;
    }

    /** Digest what decides the caller's rows: scope, caller, roles, subjects and chain. */
    async digest(crypto: DigestCrypto): Promise<Digest> {
        // canonicalize the caller's access as the rows are decided by it
        const access = this.#authorization.access;
        const { actors, groups, grants, linkSecrets } = access.context;
        const decided = canonicalize({
            scope: this.#scope,
            caller: { subject: access.context.subject, actors, groups, grants, linkSecrets },
            roles: access.grantedRoles,
            subjects: access.authority.subjects.map((subject) => Subject.key(subject)).toSorted(),
            chain: access.chainKey,
        });

        return await Digest.of(decided, crypto);
    }

    /** Decide which rows the caller may list, under a query's permission too. */
    async visible(
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
        permission?: string,
    ): Promise<ReadonlySet<number>> {
        // show every row left to its query
        const listed = this.#listed(table, permission);
        if (listed === "query") {
            return new Set(rows.keys());
        }
        // show no rows of a table no type here lists
        else if (listed === "none") {
            return new Set();
        }
        // filter the listed rows the caller has the query's permission on
        const filtered = await this.#authorization.filter(listed.object, listed.listing, rows, {
            scope: this.#scope,
            reader: this.#reader(position),
            ...(listed.required === undefined ? {} : { required: listed.required }),
        });
        this.#until = earliest([this.#until, filtered.until]);

        // watch the access of the scopes below that decided rows
        const known = this.#below.size;
        for (const scope of filtered.below) {
            this.#below.add(scope);
        }
        if (this.#below.size > known) {
            this.watches = this.#watched();
        }

        // answer the positions of the rows left
        const shown = new Set<Row>(filtered.rows);

        return new Set(rows.flatMap((row, index) => (shown.has(row) ? [index] : [])));
    }

    /** List an object type's guarded fields. */
    concealable(table: Table): readonly string[] {
        return this.#objects.concealable(table);
    }

    /** List the guarded fields the caller may not read on each row. */
    async conceals(
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
    ): Promise<readonly (readonly string[])[]> {
        // conceal nothing of the rows left to their query, or of another table's rows a follower has by containment
        const listed = this.#isContained ? this.#objects.get(table) : this.#listed(table);
        if (listed === "query" || listed === "none" || listed === undefined) {
            return rows.map(() => []);
        }
        const object = "object" in listed ? listed.object : listed;

        // conceal unreadable fields
        const concealed = await this.#authorization.concealed(object, rows, this.#reader(position));
        this.#until = earliest([this.#until, concealed.until]);

        // journal the first personal values a remote caller's stream of the type shows
        const isFirst = !this.#revealed.has(object) && AccessContext.isRemote(this.#caller);
        if (isFirst && object.reveals(rows, concealed.hidden)) {
            this.#revealed.add(object);
            await this.#store.recordReveal({
                scope: this.#scope,
                caller: this.#caller,
                object,
                operation: "sync",
            });
        }

        return concealed.hidden;
    }

    /** Read the earliest time the caller's access changes by itself. */
    async until(): Promise<number | undefined> {
        return this.#until;
    }

    /** Resolve the caller's access again. */
    async refresh(): Promise<void> {
        await this.#authorize();
    }

    /** Report whether a change alters the follower's own decisions, deciding every row again. */
    async redecides(change: Change): Promise<boolean> {
        // require the follower to replicate its via scopes again after a change their decisions read
        if (this.#isRelayed(change)) {
            const via = this.#via.filter((relay) => Watch.matches(relay.watches, change));
            await Promise.all(via.map((relay) => relay.require()));

            return false;
        }

        // keep the decisions on a change that leaves the follower's access alone
        if (!this.#isConcerned(change)) {
            return false;
        }
        // redecide on an access change of another storage, as it decides as of one position
        else if (this.#storage !== "durable") {
            return decisionTables.includes(change.table);
        }
        // redecide on a subject set's relationship or one of an unserved type
        else if (change.table === accessRelationship) {
            return this.#related(change) === undefined;
        }
        // redecide on a role or grant change, leaving scope changes to their rows
        else {
            return decisionTables.includes(change.table) && change.table !== Scope.table;
        }
    }

    /** Find the other rows whose visibility a change may alter, read at some positions. */
    async rows(
        change: Change,
    ): Promise<
        ((positions: readonly LogPosition[]) => Promise<ReadonlyMap<Table, Condition>>) | undefined
    > {
        // reach none on a change the follower's access ignores, or of another storage, which redecides
        const related = change.table === accessRelationship ? this.#related(change) : undefined;
        if (this.#isRelayed(change) || !this.#isConcerned(change) || this.#storage !== "durable") {
            return undefined;
        }
        // reach a relationship's objects, what reads through them, and a scope object's rows
        else if (change.table === accessRelationship) {
            return related === undefined ? undefined : this.#reach(related.objects, related.scopes);
        }
        // reach a changed scope's object, what reads through it and the rows within it
        else if (change.table === Scope.table) {
            const rows = [Change.before(change), Change.after(change)].filter(
                (row) => row !== null,
            );
            const scopes = rows.map((row) => Follower.#identifier(row, "scope"));

            // take the scope's object where its type maps here, leaving out the universe's
            const objects = rows.flatMap((row) => {
                const type = { packageId: row["packageId"], type: row["type"] };
                const mapping = this.#store.authorizer.schema.mapping(
                    ObjectTypeReference.parse(type),
                );

                return mapping === undefined
                    ? []
                    : [{ table: mapping.table, id: Follower.#identifier(row, "scope") }];
            });

            return this.#reach(objects, scopes);
        }

        // reach a row moved under another parent and what reads through it
        const object = this.#objects.get(change.table);
        const moved = Change.after(change);
        const isMoved =
            object?.parent !== undefined &&
            change.operation === "update" &&
            PARENT_COLUMNS.some((column) => change.before[column] !== change.after[column]);

        return isMoved && moved !== null
            ? this.#reach([{ table: change.table, id: Follower.#identifier(moved, "id") }], [])
            : undefined;
    }

    /** Report whether a change only decides the follower's via scopes, which replicate it again. */
    #isRelayed(change: Change): boolean {
        const isVia = this.#via.some((relay) => Watch.matches(relay.watches, change));

        return isVia && !Watch.matches(this.#deciding(), change);
    }

    /** Report whether a change may alter the follower's access, unlike another identity's role. */
    #isConcerned(change: Change): boolean {
        const isRole = change.table === accessRole || change.table === accessRolePermission;
        if (isRole) {
            return this.#hasRole(change);
        } else if (change.table === accessRelationship) {
            return this.#isRelated(change);
        } else {
            return true;
        }
    }

    /** List a relationship's objects and scope objects, none for a subject set or unserved type. */
    #related(change: Change):
        | {
              readonly objects: readonly { readonly table: Table; readonly id: string }[];
              readonly scopes: readonly string[];
          }
        | undefined {
        // collect each image's object
        const objects: { readonly table: Table; readonly id: string }[] = [];
        const scopes: string[] = [];
        for (const row of [Change.before(change), Change.after(change)]) {
            if (row === null) {
                continue;
            }

            // leave a subject set's relationship and one of a type not served here
            const type = { packageId: row["objectPackageId"], type: row["objectType"] };
            const mapping = this.#store.authorizer.schema.mapping(ObjectTypeReference.parse(type));
            if (row["subjectRelation"] !== null || mapping === undefined) {
                return undefined;
            }

            // take the object, and a scope object's id
            const id = Follower.#identifier(row, "objectId");
            objects.push({ table: mapping.table, id });
            if (mapping.policy.definition.scope === true) {
                scopes.push(id);
            }
        }

        return { objects, scopes };
    }

    /** Read some objects' rows, what reads through them, and the rows within some scopes. */
    #reach(
        objects: readonly { readonly table: Table; readonly id: string }[],
        scopes: readonly string[],
    ): (positions: readonly LogPosition[]) => Promise<ReadonlyMap<Table, Condition>> {
        return async (positions) =>
            Condition.union([
                await this.#throughRows(positions, objects),
                await this.#scopedRows(positions, scopes),
            ]);
    }

    /** Read the rows within some scopes and the scopes below them, at some positions. */
    async #scopedRows(
        positions: readonly LogPosition[],
        scopes: readonly string[],
    ): Promise<Map<Table, Condition>> {
        // walk the scopes below them by parent until none is new
        const found = new Set(scopes);
        const snapshots = positions.map((position) => this.#store.database.log.at(position));
        let frontier = [...found];
        while (frontier.length > 0) {
            const tuples = frontier.map((scope) => [scope]);
            const read = await Promise.all(
                snapshots.map((snapshot) => snapshot.select(Scope.table, ["parent"], tuples)),
            );
            frontier = [
                ...new Set(read.flat().map((row) => Follower.#identifier(row, "scope"))),
            ].filter((scope) => !found.has(scope));
            for (const scope of frontier) {
                found.add(scope);
            }
        }

        // take every durable row in those scopes
        return found.size === 0
            ? new Map()
            : new Map(
                  this.#store.durable.map((object) => [
                      object.table,
                      { scope: { in: [...found] } },
                  ]),
              );
    }

    /** Read some objects' rows and every row reading its access through them, at some positions. */
    async #throughRows(
        positions: readonly LogPosition[],
        objects: readonly { readonly table: Table; readonly id: string }[],
    ): Promise<Map<Table, Condition>> {
        // list the durable tables' identifier columns a permission reads through
        const durable = new Set(this.#store.durable.map((object) => object.table));
        const followed = this.#store.authorizer.schema
            .mappings()
            .filter((mapping) => durable.has(mapping.table))
            .flatMap((mapping) => {
                const relations = throughRelations(
                    Object.values(mapping.policy.definition.permissions),
                );

                return Object.entries(mapping.relations).flatMap(([relation, field]) =>
                    field.key === undefined && relations.has(relation)
                        ? [{ table: mapping.table, column: field.column }]
                        : [],
                );
            });

        // walk the rows reading through the found ones until none is new
        const found = new Map<Table, Set<string>>();
        for (const { table, id } of objects) {
            found.set(table, (found.get(table) ?? new Set()).add(id));
        }
        const snapshots = positions.map((position) => this.#store.database.log.at(position));
        let frontier = objects.map((object) => object.id);
        while (frontier.length > 0) {
            const next: string[] = [];
            for (const { table, column } of followed) {
                const tuples = frontier.map((id) => [id]);
                const read = await Promise.all(
                    snapshots.map((snapshot) => snapshot.select(table, [column], tuples)),
                );
                for (const row of read.flat()) {
                    const id = Follower.#identifier(row, "id");
                    if (found.get(table)?.has(id) !== true) {
                        found.set(table, (found.get(table) ?? new Set()).add(id));
                        next.push(id);
                    }
                }
            }
            frontier = next;
        }

        return new Map([...found].map(([table, ids]) => [table, { id: { in: [...ids] } }]));
    }

    /** Read an identifier column of a row, refusing another value. */
    static #identifier(row: Row, column: string): string {
        const value = row[column];
        if (typeof value !== "string") {
            throw new TypeError(`column ${column} holds no identifier`);
        }

        return value;
    }

    /** Decide whether a role or role permission change is of a role the caller has. */
    #hasRole(change: Change): boolean {
        const column = change.table === accessRole ? "id" : "roleId";
        const roles = new Set(
            [Change.before(change), Change.after(change)].map((row) => row?.[column]),
        );

        return this.#authorization.access.bindings.some((binding) => roles.has(binding.roleId));
    }

    /** Decide whether a relationship change may change the caller's access. */
    #isRelated(change: Change): boolean {
        return [Change.before(change), Change.after(change)].some((row) => {
            // read the subject of each image
            if (row === null) {
                return false;
            }
            const relation = row["subjectRelation"];
            const subject = Subject.parse({
                packageId: row["subjectPackageId"],
                type: row["subjectType"],
                scope: row["subjectScope"],
                id: row["subjectId"],
                ...(relation === null ? {} : { relation }),
            });

            // take every subject set, the caller's identities and arrows, as one run may add the caller
            const via = row["relation"];
            const type = { packageId: row["objectPackageId"], type: row["objectType"] };

            return (
                subject.relation !== undefined ||
                this.#authorization.access.authority.isMember(subject) ||
                (typeof via === "string" &&
                    this.#authorization.authorizer.schema.isArrow(
                        ObjectTypeReference.parse(type),
                        via,
                    ))
            );
        });
    }

    /** Resolve the caller's access again and reset derived state. */
    async #authorize(): Promise<void> {
        // authorize again and reset
        this.#authorization = await this.#reauthorize();
        this.#key = undefined;
        this.#until = this.#authorization.access.until;
        if (this.#storage !== "durable") {
            this.#decided = await this.#store.database.log.position();
        }
        this.watches = this.#watched();
    }

    /** List the rows whose changes decide again: listing access, and via replicating access. */
    #watched(): Watch[] {
        return [...this.#deciding(), ...this.#via.flatMap((relay) => relay.watches)];
    }

    /** List the rows deciding what the caller lists: the chain's access rows and mapped rows. */
    #deciding(): Watch[] {
        // watch nothing for another storage, which decides as of one position
        if (this.#storage !== "durable") {
            return [];
        }

        // watch the chain's access rows, and the rows of every mapped type anywhere, which policies read
        const { authorizer } = this.#store;
        const access = authorizer.chain.watch(
            [...this.chain, ...this.#below],
            this.#authorization.access.authority.subjects,
        );
        const mapped = authorizer.schema.mappedTables.map((table): Watch => ({
            table,
            scopes: "every",
        }));

        return [...access, ...mapped];
    }

    /** The caller's access, resolved again once access changes. */
    get authorization(): Authorization {
        return this.#authorization;
    }

    /** The scope and the scopes containing it, nearest first. */
    get chain(): string[] {
        return this.#authorization.chain;
    }

    /** Read the listing permission of a table's rows, and a query's permission on them. */
    #listed(
        table: Table,
        permission?: string,
    ):
        | {
              readonly object: ObjectType;
              readonly listing: Permission;
              readonly required: Permission | undefined;
          }
        | "query"
        | "none" {
        // leave the journal and replica records to their queries, and contained rows to their follower
        if (
            this.#isContained ||
            table === journal ||
            table === replica ||
            table === replicaPosition
        ) {
            return "query";
        }

        // answer no rows of a table no served type lists, as a source has none to decide
        const object = this.#objects.get(table);
        if (object?.listing === undefined) {
            return "none";
        }

        // read the query's permission
        const required = permission === undefined ? undefined : object.permission(permission);

        // list a guarded type under its guard for a replica, which stores rows whole
        const listing =
            object.guard === undefined || this.#concealment === "fields"
                ? object.listing
                : object.permission(object.guard.read);

        return { object, listing, required };
    }

    /** Share one grant reader among the scope's followers at a position. */
    #reader(position: LogPosition) {
        return this.#store.reader(this.#authorization.access, this.#decided ?? position);
    }
}

/** A scope an outside follower replicates its chain via, replicated at every decision. */
interface Relay {
    /** The scope. */
    readonly scope: string;
    /** The scope's row and the access rows of its chain, whose changes decide again. */
    readonly watches: readonly Watch[];
    /** Require the follower to replicate the scope. */
    readonly require: () => Promise<void>;
}

/** Object types by their tables. */
export class ObjectTypeIndex {
    /** The object types, by table. */
    readonly #objects: ReadonlyMap<Table, ObjectType>;

    /** Index object types by their tables. */
    constructor(objects: readonly ObjectType[]) {
        this.#objects = new Map(objects.map((object) => [object.table, object]));
    }

    /** Read the object type of a table, absent for another table. */
    get(table: Table): ObjectType | undefined {
        return this.#objects.get(table);
    }

    /** Read a table's listed object type and listing permission. */
    listed(table: Table): { readonly object: ObjectType; readonly permission: Permission } {
        const object = this.#objects.get(table);
        if (object?.listing === undefined) {
            throw new TypeError(`no listed object is stored in '${table[TABLE].name}'`);
        }

        return { object, permission: object.listing };
    }

    /** List an object type's guarded fields. */
    concealable(table: Table): readonly string[] {
        return this.#objects.get(table)?.guarded ?? [];
    }
}
