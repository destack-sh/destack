import { ReplicaSet, Scope, SyncError, type ObjectReference, type Subject } from "@destack/sync";
import type { Environment } from "@destack/environment";
import { type Manager, AccessContext, Caller, type Permission } from "@destack/access";
import { ObjectError } from "../error/error.ts";
import * as access from "@destack/access";
import { earliest, type Authorizer, type ResolveOptions, Access } from "@destack/access/authorizer";
import { and, type Condition, Key, listed, or, sql, TABLE, type SQL, type Row } from "@destack/db";
import { Snapshot, type Transaction } from "@destack/db/database";
import { nth, present, schema, zip } from "@destack/schema";
import { CallError } from "../error/index.ts";
import type { MethodCall } from "../method/call.ts";
import { EventLog } from "../query/event.ts";
import type { MethodKind } from "../method/kind.ts";
import { SCOPE_LIST, SCOPE_READ, ObjectType } from "../object/object.ts";
import { ObjectPolicy } from "../object/access.ts";
import { Shareable } from "../trait/shareable.ts";
import { accessRequest } from "../access/ask.ts";

/** How a decision treats replicas of other scopes: passed as included, checked or left out. */
type ReplicaDecision = "included" | "checked" | "excluded";

/** The most related rows a read decides exactly: 10,000 identifiers, ~450 KB in one parameter. */
const MAX_READABLE_ROWS = 10_000;

/** The kinds of method a scope with capped storage still runs, since they free storage. */
const FREEING_KINDS: ReadonlySet<MethodKind> = new Set(["delete", "deleteMany", "purge"]);

/** The rows a filter refuses: of another scope, by the permission, and replicas. */
type FilterRefusals = {
    readonly [Step in "scope" | "permission" | "replica"]: number;
};

/** A caller's authorization in one call's transaction. */
export class Authorization extends access.Authorization {
    /** The caller's resolved access in the call's scope. */
    readonly access: Access;
    /** The caller context `access` was resolved for. */
    readonly #resolvedContext: AccessContext;
    /** The count of writes to deciding tables when `access` was resolved. */
    readonly #decidingWrites: number;

    /** Authorize a caller in one transaction. */
    constructor(
        authorizer: Authorizer,
        transaction: Transaction,
        context: () => AccessContext,
        environment: Pick<Environment, "clock" | "crypto" | "random">,
        options: {
            /** The caller's access in the call's scope. */
            readonly resolved: Access;
            /** The applied declaration writing the rows. */
            readonly manager?: Manager;
            /** Whether the caller's grants limit its decisions, true by default. */
            readonly isGranted?: boolean;
            /** Read the scopes the caller sits inside, none when its context places it. */
            readonly within: NonNullable<ResolveOptions["within"]>;
            /** The access to answer the call's scope from, absent to resolve it each time. */
            readonly held?: Access;
        },
    ) {
        // record the resolved access, caller context and deciding-table write count
        super(authorizer, transaction, context, environment, options);
        this.access = options.resolved;
        this.#resolvedContext = context();
        this.#decidingWrites = transaction.changes.writes(authorizer.schema.decidingTables);
    }

    /** Reuse the call's resolved access while deciding tables and caller context are unchanged. */
    override async resolve(scope: string, snapshot = this.snapshot): Promise<Access> {
        // answer the call's resolved access without re-reading unchanged deciding tables
        if (
            this.access.scope === scope &&
            snapshot === this.snapshot &&
            this.context() === this.#resolvedContext &&
            this.transaction.changes.writes(this.authorizer.schema.decidingTables) ===
                this.#decidingWrites
        ) {
            return this.access;
        }

        return await super.resolve(scope, snapshot);
    }

    /** Authorize the caller to apply a declaration that manages its rows, keeping its access. */
    override applying(manager: Manager): Authorization {
        // read the caller as it acts now, as the copied authorization does
        const context = () => this.context();

        return new Authorization(this.authorizer, this.transaction, context, this.environment, {
            resolved: this.access,
            manager,
            isGranted: this.isGranted,
            within: this.within,
        });
    }

    /** Authorize by the subject's own rights, without its grants, for checks a call implies. */
    subject(): Authorization {
        // read the caller as it acts now, as the copied authorization does
        const context = () => this.context();

        return new Authorization(this.authorizer, this.transaction, context, this.environment, {
            resolved: this.access.subject(),
            ...(this.manager === null ? {} : { manager: this.manager }),
            isGranted: false,
            within: this.within,
        });
    }

    /** Hold the access in the call's scope for later decisions, until access changes. */
    hold(): Authorization {
        // read the caller as it acts now, as the copied authorization does
        const context = () => this.context();

        return new Authorization(this.authorizer, this.transaction, context, this.environment, {
            resolved: this.access,
            ...(this.manager === null ? {} : { manager: this.manager }),
            isGranted: this.isGranted,
            within: this.within,
            held: this.access,
        });
    }

    /** Match the rows that `filter` may keep, or those of them that it keeps for sure. */
    async candidates(
        object: ObjectType,
        permission: Permission,
        extent: "some" | "all",
        required?: Permission,
        scopes: "every" | readonly string[] = "every",
    ): Promise<"all" | SQL> {
        // leave rows stored elsewhere and uncommitted access writes to a decision each
        const { decidingTables } = this.authorizer.schema;
        const isDeciding = this.transaction.changes.writes(decidingTables) > 0;
        if (object.storage !== "durable" || isDeciding) {
            return extent === "all" ? sql`false` : "all";
        }

        // leave out what the caller has on every row of its own scope
        const named = required === undefined ? [permission] : [permission, required];
        const isHome = this.#isHome(scopes);
        const isWhole = isHome && named.every((each) => this.access.hasEverywhere(each));
        if (extent === "all" && isWhole && this.snapshot.position === undefined) {
            return "all";
        }

        // match the caller's candidates in its own scope
        const options = { source: object.table, isHome: true };
        const own = await this.authorizer.candidates(
            this.snapshot,
            named,
            this.access,
            extent,
            options,
        );
        const scope = object.table[TABLE].column("scope");
        if (extent === "all") {
            return and(sql`${scope} = ${this.access.scope}`, own);
        }

        // add the rows of other scopes, which `filter` decides as replicas
        return isHome ? own : or(sql`${scope} <> ${this.access.scope}`, own);
    }

    /** Report whether some scopes are the caller's own alone. */
    #isHome(scopes: "every" | readonly string[]): boolean {
        return scopes !== "every" && scopes.every((scope) => scope === this.access.scope);
    }

    /** Match exactly the rows the caller may have a permission on, for reads of related rows. */
    async readable(
        object: ObjectType,
        permission: Permission,
        required?: Permission,
        where: Condition = {},
    ): Promise<SQL> {
        // take the candidates where none needs a decision
        const table = object.table;
        const reach = await this.candidates(object, permission, "some", required);
        const some = reach === "all" ? sql`true` : reach;
        const all = await this.candidates(object, permission, "all", required);
        if (all === "all") {
            return some;
        }

        // decide the others as a list does, one past the bound
        const candidates = and(sql`NOT coalesce(${all}, false)`, some);
        const rows = await this.snapshot.ordered(table, {
            where,
            orderBy: { id: "asc" },
            limit: MAX_READABLE_ROWS + 1,
            visible: {
                candidates,
                decide: async (decided) => {
                    const { rows: kept } = await this.filter(object, permission, decided, {
                        snapshot: this.snapshot,
                        ...(required === undefined ? {} : { required }),
                    });
                    const shown = new Set<Row>(kept);

                    return new Set(
                        decided.flatMap((row, position) => (shown.has(row) ? [position] : [])),
                    );
                },
            },
        });

        // refuse a read of more related rows than one parameter carries
        if (rows.length > MAX_READABLE_ROWS) {
            throw ObjectError.of(
                "READABLE_INVALID",
                `relation read of ${object.name} is invalid: reads more than ${MAX_READABLE_ROWS} rows`,
            );
        }
        const ids = JSON.stringify(rows.map((row) => row["id"]));

        return or(all, listed(table[TABLE].column("id"), sql`${ids}`));
    }

    /** Filter the rows in hand the caller has a permission on, and a required one too. */
    async filter<Filtered extends Row>(
        object: ObjectType,
        permission: Permission,
        rows: readonly Filtered[],
        options: {
            readonly scope?: string;
            /** The snapshot that decides. */
            readonly snapshot: Snapshot;
            readonly required?: Permission;
            /** How replicas of other scopes pass: included ones by default. */
            readonly replicas?: ReplicaDecision;
        },
    ): Promise<{
        readonly rows: Filtered[];
        readonly until?: number;
        readonly below: readonly string[];
    }> {
        return await this.transaction.database.state.scope.span(
            "destack.authorization.filter",
            { "destack.object.type": object.name, "destack.access.permission": permission.name },
            async (span) => {
                // filter by the permission, then by the required one checked on replicas too
                const { required, replicas = "included", ...deciding } = options;
                const permitted = await this.#filter(object, permission, rows, deciding, replicas);
                const held =
                    required === undefined
                        ? permitted
                        : await this.#filter(object, required, permitted.rows, deciding, "checked");

                // count the rows decided, permitted and refused at each step
                const refused = (step: keyof FilterRefusals) =>
                    permitted.refused[step] + (required === undefined ? 0 : held.refused[step]);
                span.setAttributes({
                    "destack.authorization.rows": rows.length,
                    "destack.authorization.permitted": held.rows.length,
                    "destack.authorization.refused.scope": refused("scope"),
                    "destack.authorization.refused.permission": refused("permission"),
                    "destack.authorization.refused.replica": refused("replica"),
                });
                const until = earliest([permitted.until, held.until]);

                return {
                    rows: held.rows,
                    ...(until === undefined ? {} : { until }),
                    below: [...new Set([...permitted.below, ...held.below])],
                };
            },
        );
    }

    /** Decide which rows in hand the caller has a permission on: the scope's rows and replicas. */
    async #filter<Filtered extends Row>(
        object: ObjectType,
        permission: Permission,
        rows: readonly Filtered[],
        options: { readonly scope?: string; readonly snapshot: Snapshot },
        replicas: ReplicaDecision,
    ): Promise<{
        readonly rows: Filtered[];
        readonly until?: number;
        readonly below: readonly string[];
        readonly refused: FilterRefusals;
    }> {
        // decide in the call's scope
        const { scope = this.access.scope, snapshot } = options;

        // place each row in its scope, published rows in the target they publish to
        const table = object.table;
        const isTarget = scope === this.access.scope && this.isTarget(object);
        const scoped = rows.map((row, position) => ({
            position,
            row,
            scope: isTarget ? scope : ObjectType.scopeOf(row),
        }));
        const others = scoped.filter((entry) => entry.scope !== scope);
        let below: ReadonlyMap<string, Access> = new Map();

        // pass rows a replica of the subject includes, as far as the grants give them in this scope
        const included =
            replicas === "included"
                ? await this.#replicaKeys(
                      object,
                      others.map((entry) => entry.row),
                      scope,
                      snapshot,
                  )
                : new Map<string, readonly string[]>();
        const mapping = ObjectPolicy.mapping(object);
        const isGranted = (row: Row) =>
            this.access.allows(permission, Access.object(scope, mapping, row));
        const passed = new Set(
            others
                .filter((entry) => included.has(Key.name(table, entry.row)) && isGranted(entry.row))
                .map((entry) => entry.position),
        );

        // resolve the scope's ancestors and the enclosed scopes of the rows left
        const ancestors = new Set(
            scope === this.access.scope ? this.access.scopes.map((link) => link.scope) : [],
        );
        const left = others.filter((entry) => !passed.has(entry.position));
        const under = left.filter((entry) => !ancestors.has(entry.scope));
        if (object.storage === "durable" && under.length > 0) {
            const scopes = [...new Set(under.map((entry) => entry.scope))];
            below = await this.descend(scope, scopes, snapshot);
        }

        // check the permission on each row's scope
        const local = scoped.filter(
            (entry) =>
                !passed.has(entry.position) &&
                (entry.scope === scope || ancestors.has(entry.scope) || below.has(entry.scope)),
        );
        const checked = await this.checkRows(
            permission,
            scope,
            local.map((entry) => entry.row),
            snapshot,
            below,
        );

        // check the permission on each checked replica of a scope apart at its governing scope
        const outside = under.filter((entry) => replicas === "checked" && !below.has(entry.scope));
        const decisions = await Promise.all(
            outside.map(async (entry) => {
                // decide as of the snapshot
                const id = schema.string().parse(entry.row["id"]);
                const reference = object.reference(entry.scope, id);
                const decision = await this.check(permission, reference, snapshot);

                return { entry, decision };
            }),
        );
        const until = earliest([checked.until, ...decisions.map(({ decision }) => decision.until)]);

        // permit the passed replicas, the permitted local rows and the allowed checked replicas
        const permitted = new Set([
            ...passed,
            ...local
                .filter((_entry, index) => checked.permitted.has(index))
                .map((entry) => entry.position),
            ...decisions
                .filter(({ decision }) => decision.isAllowed)
                .map(({ entry }) => entry.position),
        ]);

        // count the refusals: rows of other scopes, rows the check refused, and refused replicas
        const decided = local.length + outside.length + passed.size;
        const refused = {
            scope: rows.length - decided,
            permission: local.length - checked.permitted.size,
            replica: decisions.filter(({ decision }) => !decision.isAllowed).length,
        };

        return {
            rows: rows.filter((_row, position) => permitted.has(position)),
            ...(until === undefined ? {} : { until }),
            below: [...below.keys()],
            refused,
        };
    }

    /** Map the keys of rows the caller's replicas include to the columns their source concealed. */
    async #replicaKeys(
        object: ObjectType,
        rows: readonly Row[],
        scope: string,
        snapshot: Snapshot,
    ): Promise<ReadonlyMap<string, readonly string[]>> {
        // leave propagated rows and rows of the scope to their checks
        const others = rows.filter((row) => ObjectType.scopeOf(row) !== scope);
        if (
            object.storage !== "durable" ||
            object.propagated !== undefined ||
            others.length === 0
        ) {
            return new Map();
        }

        // NOTE #Security: replica keys match the reader's exact subject, not the groups it is in
        return await ReplicaSet.keysIncluded(
            snapshot,
            object.table,
            others,
            scope,
            this.context().subject,
        );
    }

    /** The call's scope and the scopes containing it, nearest first. */
    get chain(): string[] {
        return [...new Set([this.access.scope, ...this.access.scopes.map((entry) => entry.id)])];
    }

    /** Read a call's target in a snapshot, permitted for the caller now and at a position. */
    async readIn(
        context: MethodCall,
        id: string,
        snapshot: Snapshot,
        permission: Permission = context.permission(),
    ): Promise<Row> {
        // read the row the view shows, allowed with the caller's grants now
        const { object, scope } = context;
        const audience = await context.execution.store.audience(scope, this);
        const row = await context.load(id, snapshot, audience);
        const isVisible =
            row !== undefined &&
            (await this.filter(object, permission, [row], { scope, snapshot: this.snapshot })).rows
                .length > 0;

        // decide the permission as of a position too
        const isAllowed =
            isVisible &&
            (snapshot.position === undefined ||
                (await this.check(permission, object.reference(scope, id), snapshot)).isAllowed);

        // hide a missing row and a row the caller may not read
        if (row === undefined || !isAllowed) {
            throw CallError.missing(object.name, id);
        }

        return object.table[TABLE].record(row);
    }

    /** Read a call's target where the caller has the method's permission. */
    async read(context: MethodCall, id: string): Promise<Row> {
        // read where the caller has the permission
        const { object, scope } = context;
        const permission = context.permission();
        const target = object.reference(scope, id);
        const select = (evaluated: Access) => this.#decide(context, id, permission, evaluated);

        // resolve the governing scope
        const governingScope = this.authorizer.chain.governingScope(target);
        const governing = await this.in(governingScope).catch((error: unknown) => {
            // refuse a missing scope object as not found
            if (governingScope === id && SyncError.is(error, "SCOPE_NOT_FOUND")) {
                throw CallError.missing(object.name, id);
            }
            throw error;
        });
        const [row] = await select(governing);
        if (row) {
            return object.table[TABLE].record(row);
        }

        // refuse a gate's denial first, then a grant giving too little
        const refused = await this.authorizer.refusal(
            this.snapshot,
            permission,
            target,
            governing,
            async (each) => (await select(each)).length > 0,
        );
        if (refused !== undefined) {
            throw refused;
        }
        await this.requireWithinGrant(context, id, permission, governing, select);

        // hide the object from others than its readers
        const isReadable =
            object.reading !== undefined && (await this.#permits(context, id, object.reading));
        const denial = ObjectError.of(
            "PERMISSION_DENIED",
            access.PermissionReference.forbidden(permission, target, context.caller.subject),
            { data: access.PermissionReference.denial(permission, target) },
        );
        if (!isReadable) {
            const isOpening = permission.name === object.reading?.name;
            const isAskable =
                isOpening && (await this.#isAskable(object, id, context.caller.subject));
            throw isAskable ? denial : CallError.conceal(denial, object.name, id);
        }

        // refuse a reader waiting for approvals, else deny it
        return await this.refuse(permission, object, target, governing, select, denial);
    }

    /**
     * Report whether a person opening an object learns that it exists, to ask for access.
     *
     * Its random identifier shows that they have a link to it.
     */
    async #isAskable(object: ObjectType, id: string, subject: Subject): Promise<boolean> {
        // leave out callers who are no person, and types without requests
        if (!access.principal.user.is(subject) || !this.#isRequested(object)) {
            return false;
        }

        // find the object in use
        const row = await this.snapshot
            .read(object.table)
            .findFirst({ where: { AND: [{ id }, object.lifecycle.where(["live"])] } });

        return row !== undefined;
    }

    /**
     * Decide whether people request access to a type's objects here: a space's, shared by role.
     *
     * Nobody asks for a provider's resource, such as a bucket, which people never open.
     */
    #isRequested(object: ObjectType): boolean {
        const [scope] = this.access.scopes;

        return (
            scope !== undefined &&
            accessRequest.livesIn(scope) &&
            object.declared.provisioned === undefined &&
            Shareable.of(object.declared) !== undefined
        );
    }

    /** Delete the requests for access to a removed object. */
    async removeRequests(object: ObjectType, removed: ObjectReference): Promise<void> {
        // leave out types without requests
        if (!this.#isRequested(object)) {
            return;
        }

        // delete each request
        const { packageId, type, id } = removed;
        const requests = await this.transaction
            .read(accessRequest.table)
            .findMany({ where: { object: { packageId, type, id } } });
        await this.transaction.write(
            ...requests.map((row) => ({ table: accessRequest.table, before: row, after: null })),
        );
    }

    /** Throw the refusal of a denied call: the approvals it waits for, else its denial. */
    async refuse(
        permission: Permission,
        object: ObjectType,
        target: ObjectReference,
        governing: Access,
        select: (access: Access) => Promise<readonly Row[]>,
        denial: Error,
    ): Promise<never> {
        // wait for the delegator of a grant on approval
        const { scope, id } = target;
        if (governing.context.grants.length > 0) {
            const { subject } = governing.context;
            const alone = await this.authorizer.resolve(
                this.snapshot,
                governing.scope,
                Caller.alone(governing.context),
            );
            const [row] = await select(alone);
            const isOnApproval =
                row !== undefined &&
                governing.isGrantedOnApproval(
                    permission,
                    Access.object(scope, ObjectPolicy.mapping(object), row),
                );
            if (isOnApproval) {
                throw ObjectError.of(
                    "APPROVAL_DENIED",
                    `'${permission.name}' on ${target.type} '${id}' is forbidden: needs the approval of the grant's delegator`,
                    {
                        data: { permission, scope, objectId: id, delegator: subject },
                    },
                );
            }
        }

        // deny a call no role gives once approved
        const allows = async (each: Access) => (await select(each)).length > 0;
        const isApprovable = await this.authorizer.isApprovable(
            this.snapshot,
            permission,
            governing,
            allows,
        );
        if (!isApprovable) {
            throw denial;
        }

        // wait for the scope's approval
        const delegator = present(governing.scopes[0], `the scope ${governing.scope}`);
        throw ObjectError.of(
            "APPROVAL_DENIED",
            `'${permission.name}' on ${target.type} '${id}' is forbidden: needs the scope's approval`,
            { data: { permission, scope, objectId: id, delegator } },
        );
    }

    /** Refuse a target the caller's subject may access but its grant does not cover. */
    async requireWithinGrant(
        context: MethodCall,
        id: string,
        permission: Permission,
        governing: Access,
        select: (access: Access) => Promise<readonly Row[]>,
    ): Promise<void> {
        // pass a caller under no grant
        const { object, scope } = context;
        const { grants } = governing.context;
        const grant = grants.at(-1);
        if (grant === undefined) {
            return;
        }
        const subject = Caller.alone(governing.context);

        // refuse a grant giving less than its subject has, unless it gives the permission once approved
        const governingScope = this.authorizer.chain.governingScope(object.reference(scope, id));
        const alone = await this.authorizer.resolve(this.snapshot, governingScope, subject);
        const [row] = await select(alone);
        const isOnApproval =
            row !== undefined &&
            governing.isGrantedOnApproval(
                permission,
                Access.object(scope, ObjectPolicy.mapping(object), row),
            );
        if (row !== undefined && !isOnApproval) {
            throw this.denied(permission, { scope, id });
        }
    }

    /** Refuse a written row outside the caller's permissions, in either mode. */
    async requireWrittenWithinGrant(
        permission: Permission,
        object: ObjectType,
        row: Row,
    ): Promise<void> {
        // pass an unlimited caller
        if (!Caller.isLimited(this.access.context)) {
            return;
        }

        // require the permissions to allow the row, or an approval
        const mapping = ObjectPolicy.mapping(object);
        const target = Access.object(this.access.scope, mapping, row);
        const isAllowed =
            (await this.authorizer.allows(this.snapshot, permission, mapping, row, this.access)) ||
            this.access.isGrantedOnApproval(permission, target);
        if (!isAllowed) {
            throw this.denied(permission, target);
        }
    }

    /** Describe the refusal of a permission the caller's permissions leave out. */
    denied(
        permission: access.PermissionReference,
        target: { readonly scope: string; readonly id?: string },
    ): Error {
        // write it on the object, or in the scope
        const { scope, id } = target;
        const limit = this.#limit();
        const message =
            id === undefined
                ? `'${permission.name}' on ${permission.type} in '${scope}' is forbidden: ${limit}`
                : `'${permission.name}' on ${permission.type} '${id}' is forbidden: ${limit}`;

        // add the grant the caller acts under, if any
        const data = { permission, scope, objectId: id ?? null };
        const grant = this.access.context.grants.at(-1);

        return grant === undefined
            ? ObjectError.of("PERMISSION_DENIED", message, { data })
            : ObjectError.of("GRANT_DENIED", message, { data: { ...data, grant } });
    }

    /** Write what a refused call is outside of: the caller's last grant, or its permissions. */
    #limit(): string {
        const grant = this.access.context.grants.at(-1);

        return grant === undefined
            ? "outside the caller's permissions"
            : `outside grant '${grant}'`;
    }

    /** Hide a refusal in a scope the caller cannot see behind the scope's absence. */
    async concealDenial(error: unknown, objects: readonly ObjectType[]): Promise<unknown> {
        // pass on anything but a missing or hidden object and a raw access denial
        const isMissing = CallError.of(error)?.code === "NOT_FOUND";
        const isRefused = access.AccessError.is(error) && error.code === "FORBIDDEN";
        if (!(isMissing || isRefused) || (await this.sees(objects))) {
            return error;
        }

        return ObjectError.of("SCOPE_NOT_FOUND", `scope '${this.access.scope}' not found`, {
            cause: error,
        });
    }

    /** Refuse a caller listing in a scope it cannot see, as the scope's absence. */
    async requireSeen(objects: readonly ObjectType[]): Promise<void> {
        if (!(await this.sees(objects))) {
            throw ObjectError.of("SCOPE_NOT_FOUND", `scope '${this.access.scope}' not found`);
        }
    }

    /** Decide whether the caller sees the authorized scope, as the universe everyone sees. */
    async sees(objects: readonly ObjectType[]): Promise<boolean> {
        // see the universe
        const scope = this.access.scope;
        if (scope === Scope.universe.id) {
            return true;
        }

        // decide for the caller, or only for its subject where its grant gives something in the scope
        const first = this.access.scopes[0];
        const permissions = this.access.permissions;
        const subject = Caller.alone(this.access.context);
        const isScope = first?.id === scope && objects.some((object) => object.livesIn(first));

        return (
            isScope &&
            (permissions === undefined
                ? await this.#sees(first, (bound) => this.in(bound))
                : this.access.grantsHere() &&
                  (await this.#sees(first, (bound) =>
                      this.authorizer.resolve(this.snapshot, bound, subject),
                  )))
        );
    }

    /** Decide whether an access sees a scope: it reads or lists it, or has a grant inside it. */
    async #sees(
        reference: ObjectReference,
        resolve: (scope: string) => Promise<Access>,
    ): Promise<boolean> {
        // see a scope the access reads or lists, by the permissions its type declares
        const container = await resolve(this.authorizer.chain.governingScope(reference));
        const declared = this.authorizer.schema.policy(reference).definition.permissions;
        const names = [SCOPE_READ, SCOPE_LIST].filter((name) => Object.hasOwn(declared, name));
        for (const name of names) {
            const permission = { packageId: reference.packageId, type: reference.type, name };
            const decided = await this.authorizer.check(
                this.snapshot,
                permission,
                reference,
                container,
            );
            if (decided.isAllowed) {
                return true;
            }
        }

        // see a scope the access has a granted relationship inside, such as a shared object
        return this.authorizer.isRelatedIn(
            this.snapshot,
            reference.id,
            await resolve(reference.id),
        );
    }

    /** Explain a subject's permission on an object, the caller's reading by default. */
    async explain(
        object: ObjectType,
        target: ObjectReference,
        asked: {
            readonly permission?: string;
            readonly subject?: Subject;
            readonly actor?: Subject;
        } = {},
    ): Promise<access.Explanation> {
        // resolve access in the governing scope
        const { authorizer, snapshot } = this;
        const scope = authorizer.chain.governingScope(target);
        const resolved = await this.in(scope);
        const reading = Authorization.#reading(object);
        const permission =
            asked.permission === undefined ? reading : object.permission(asked.permission);
        const { now } = this.#resolvedContext;

        // explain another subject's access only to grantors
        if (asked.subject !== undefined) {
            const grant = object.policy.definition.grantedBy;
            const granting =
                grant === undefined
                    ? undefined
                    : await authorizer.check(snapshot, object.permission(grant), target, resolved);
            if (granting?.isAllowed !== true) {
                throw ObjectError.of(
                    "EXPLAIN_DENIED",
                    `access explanation of ${object.name} is forbidden: needs '${grant}'`,
                );
            }
        }
        // explain the caller's access to an object it may read
        else {
            const read = await authorizer.check(snapshot, reading, target, resolved);
            if (!read.isAllowed) {
                throw CallError.missing(object.name, target.id);
            }
        }

        // take the subject's context, else the caller's
        const base =
            asked.subject === undefined
                ? resolved.context
                : AccessContext.of(Caller.of(asked.subject), now);

        // act through the actor's grant from the subject
        const delegated =
            asked.actor === undefined
                ? undefined
                : await access.Grant.act(
                      snapshot,
                      { delegator: base.subject, delegate: asked.actor },
                      now,
                  );
        const context =
            delegated === undefined
                ? base
                : {
                      ...base,
                      actors: delegated.actors,
                      grants: delegated.grants,
                      permissions: delegated.permissions,
                  };

        // resolve the asked context
        const explained =
            asked.subject === undefined && asked.actor === undefined
                ? resolved
                : await authorizer.resolve(snapshot, scope, context);

        return authorizer.explain(snapshot, permission, target, explained);
    }

    /** Report whether the caller may have a permission on some row of the scope. */
    async permitsAny(object: ObjectType, permission: Permission): Promise<boolean> {
        // leave a permission that depends on the row to each row
        if (!this.authorizer.schema.isScopeWide(permission)) {
            return true;
        }

        // decide it once on a row of the scope alone
        const row = { id: object.generateId(this.environment), scope: this.access.scope };
        const { rows } = await this.filter(object, permission, [row], { snapshot: this.snapshot });

        return rows.length > 0;
    }

    /** Read the permission reading an object of a type needs. */
    static #reading(object: ObjectType): Permission {
        if (object.reading === undefined) {
            throw ObjectError.of(
                "READING_REQUIRED",
                `object of ${object.name} to read is required`,
            );
        }

        return object.reading;
    }

    /** Decide whether an object type's rows live in or publish to the authorized scope. */
    isScopeOf(object: ObjectType): boolean {
        return this.#livesHere(object) || this.isTarget(object);
    }

    /** Decide whether the authorized scope has every row of a type its replicas read. */
    isHomeOf(object: ObjectType): boolean {
        return this.access.scope === Scope.universe.id ? object.isGlobal : this.#livesHere(object);
    }

    /** Decide whether an object type's rows live in scopes of the authorized scope's type. */
    #livesHere(object: ObjectType): boolean {
        const first = this.access.scopes[0];

        return this.access.scope === Scope.universe.id
            ? object.isInUniverse
            : first?.id === this.access.scope && object.livesIn(first);
    }

    /** Decide whether an object type publishes to the authorized scope. */
    isTarget(object: ObjectType): boolean {
        return object.policy.publishesTo(this.access);
    }

    /** Refuse a type routed outside the authorized scope. */
    requireScopeOf(object: ObjectType): void {
        if (!this.isScopeOf(object)) {
            throw ObjectError.of(
                "TYPE_NOT_FOUND",
                `'${object.plural}' in scope '${this.access.scope}' not found`,
            );
        }
    }

    /** Refuse work this store no longer or never serves: a moved scope, or another partition. */
    requireHere(
        permissions: readonly access.PermissionReference[],
        served: string | undefined,
        accessed: string | undefined,
    ): void {
        this.#requireUnmoved(permissions);
        this.#requirePartition(served, accessed);
    }

    /** Refuse a moved scope with its new holder, unless every permission is a moving one. */
    #requireUnmoved(permissions: readonly access.PermissionReference[]): void {
        const moved = this.access.moved;
        const isMoving =
            permissions.length > 0 &&
            permissions.every((permission) =>
                this.authorizer.schema.moving.has(access.PermissionReference.key(permission)),
            );
        if (moved !== undefined && !isMoving) {
            throw ObjectError.of(
                "SCOPE_MOVED",
                `space '${moved.scope}' moved to '${moved.machine}'`,
                {
                    data: moved,
                },
            );
        }
    }

    /** Refuse a call in another partition than the store's, or in one inside the store's scope. */
    #requirePartition(served: string | undefined, accessed: string | undefined): void {
        // refuse another partition than the one served, or a partition nearer than the store's scope
        const { scope, partition, scopes } = this.access;
        const isOther = served !== undefined && partition !== served;
        const nearest = scopes.findIndex((link) => link.id === partition);
        const accessedAt =
            accessed === undefined ? -1 : scopes.findIndex((link) => link.id === accessed);
        const isInside =
            served === undefined && nearest !== -1 && accessedAt !== -1 && nearest < accessedAt;
        if (partition !== undefined && (isOther || isInside)) {
            throw ObjectError.of(
                "PARTITION_MOVED",
                `scope '${scope}' moved to partition '${partition}'`,
                { data: { scope, partition } },
            );
        }
    }

    /** Refuse a method the caller's permissions bind to other methods of its type. */
    requireMethods(calls: readonly { readonly object: ObjectType; readonly name: string }[]): void {
        // pass an unlimited caller
        if (!Caller.isLimited(this.access.context)) {
            return;
        }

        // refuse the first method the entries leave out, a person's on any type not listed
        const { scope, permissions, context } = this.access;
        const isPerson = context.grants.length === 0;
        const refused = calls.find(({ object, name }) => {
            const type = {
                packageId: object.policy.definition.packageId,
                type: object.policy.name,
            };

            const isUnlisted =
                isPerson && access.GrantPermission.of(type, scope, permissions).length === 0;

            return (
                isUnlisted || !access.GrantPermission.allowsMethod(type, scope, name, permissions)
            );
        });
        if (refused !== undefined) {
            const limit = this.#limit();
            throw ObjectError.of(
                "GRANT_REFUSES_METHOD_DENIED",
                `'${refused.object.name}.${refused.name}' in '${scope}' is forbidden: ${limit}`,
            );
        }
    }

    /** Refuse a call the caller's permissions leave out, where its home checks only the subject. */
    async requireGranted(call: {
        readonly object: ObjectType;
        readonly name: string;
        readonly id?: string;
        /** The rows the permissions must allow. */
        readonly rows: readonly Row[];
    }): Promise<void> {
        // require the permissions to allow the method
        this.requireMethods([call]);
        const { permission } = call.object.method(call.name);
        if (!Caller.isLimited(this.access.context) || permission === undefined) {
            return;
        }

        // require the permissions to allow each row, else the scope
        const { scope, permissions } = this.access;
        const mapping = ObjectPolicy.mapping(call.object);
        const reference = call.object.policy.permission(permission);
        const target = {
            scope,
            matches: (where: Condition) =>
                call.rows.every((row) => Access.matches(where, mapping, row)),
        };
        const decided =
            call.id === undefined
                ? [access.GrantPermission.allows(reference, target, permissions)]
                : await Promise.all(
                      call.rows.map((row) =>
                          this.authorizer.allows(
                              this.snapshot,
                              reference,
                              mapping,
                              row,
                              this.access,
                          ),
                      ),
                  );
        const isGranted = decided.every(Boolean);

        // refuse it on its object, or in its scope
        if (!isGranted) {
            throw this.denied(reference, {
                scope,
                ...(call.id === undefined ? {} : { id: call.id }),
            });
        }
    }

    /** Refuse writes to a scope with capped storage: every mutating call but delete or purge. */
    requireUncapped(
        calls: readonly { readonly object: ObjectType; readonly name: string }[],
    ): void {
        // allow any call in a scope within its storage
        if (!this.access.isCapped) {
            return;
        }

        // refuse the first call that writes without freeing storage
        const writing = calls.find(({ object, name }) => {
            const { kind, mutates } = object.method(name);

            return mutates && !FREEING_KINDS.has(kind);
        });
        if (writing !== undefined) {
            throw ObjectError.of(
                "STORAGE_EXHAUSTED",
                `'${writing.object.name}.${writing.name}' exceeds the storage cap of scope '${this.access.scope}': delete data or change the plan`,
            );
        }
    }

    /** List the texts of an object the caller may both read and write. */
    async editable(object: ObjectType, record: Row): Promise<string[]> {
        const visible = await this.visible(object, record, object.text);

        return await this.writable(object, record, visible);
    }

    /** List the fields and texts among some that the caller may read on an object. */
    async visible(object: ObjectType, record: Row, names: readonly string[]): Promise<string[]> {
        const row = object.table[TABLE].row(record);
        const hidden = nth((await this.concealed(object, [row], this.snapshot)).hidden, 0);

        return names.filter((name) => !hidden.includes(name));
    }

    /** List the fields among some that the caller may write on an object. */
    async writable(object: ObjectType, record: Row, names: readonly string[]): Promise<string[]> {
        // take those without a write permission, or with one the caller has
        const row = object.table[TABLE].row(record);
        const fields: string[] = [];
        for (const name of names) {
            const write = object.fields[name]?.access?.write;
            const isWritable =
                write === undefined ||
                (await this.checkRows(object.permission(write), this.access.scope, [row])).permitted
                    .size > 0;
            if (isWritable) {
                fields.push(name);
            }
        }

        return fields;
    }

    /** Require the write permission of every guarded field a call sets. */
    async requireWritable(context: MethodCall, id: string): Promise<void> {
        for (const [name, declared] of Object.entries(context.object.fields)) {
            const permission = declared.access?.write;
            if (
                permission !== undefined &&
                Object.hasOwn(context.input, name) &&
                !(await this.#permits(context, id, context.object.permission(permission)))
            ) {
                throw ObjectError.of("FIELD_DENIED", `field '${name}' is forbidden: not writable`);
            }
        }
    }

    /** Decide whether the caller has a permission on one object of a call's type. */
    async #permits(
        context: MethodCall,
        id: string,
        permission: access.PermissionReference,
    ): Promise<boolean> {
        const { object, scope } = context;
        if (object.storage !== "durable") {
            const granted = await this.in(
                this.authorizer.chain.governingScope(object.reference(scope, id)),
            );

            return (await this.#decide(context, id, permission, granted)).length > 0;
        }

        return (await this.check(permission, object.reference(scope, id))).isAllowed;
    }

    /** Read an ephemeral or external object the access has a permission on, decided in memory. */
    async #decide(
        context: MethodCall,
        id: string,
        permission: access.PermissionReference,
        evaluated: Access,
    ): Promise<Row[]> {
        // read an event from the log, else load the row
        const row =
            context.object.storage === "events"
                ? await EventLog.row(
                      context,
                      context.execution.store.events,
                      context.transaction.database,
                      id,
                  )
                : await context.load(
                      id,
                      context.transaction,
                      await context.execution.store.audience(context.scope, this),
                  );
        const rows: readonly Row[] =
            row === undefined || row["scope"] !== context.scope ? [] : [row];

        // decide the row read by its key in the call's scope
        const { permitted } = await this.authorizer.checkRows(
            this.snapshot,
            permission,
            evaluated,
            rows,
        );

        return rows.filter((_, position) => permitted.has(position));
    }

    /** Filter the rows the caller also had a permission on at a snapshot's position. */
    async filterAt<Filtered extends Row>(
        rows: readonly Filtered[],
        permission: access.PermissionReference,
        snapshot: Snapshot,
        scope: string,
    ): Promise<Filtered[]> {
        const then = await this.resolve(scope, snapshot);
        const { permitted } = await this.authorizer.checkRows(snapshot, permission, then, rows);

        return rows.filter((_, position) => permitted.has(position));
    }

    /** List each row's guarded fields the caller may not read, and until when. */
    async concealed(
        object: ObjectType,
        rows: readonly Row[],
        snapshot: Snapshot,
    ): Promise<{ readonly hidden: string[][]; readonly until?: number }> {
        // group the guarded fields by read permission
        const hidden = rows.map((): string[] => []);
        const permissions = new Map<string, string[]>();
        for (const [name, permission] of Object.entries(object.guards)) {
            permissions.set(permission, [...(permissions.get(permission) ?? []), name]);
        }

        // take the columns a source concealed on the rows the caller's replicas include
        const table = object.table;
        const scope = this.access.scope;
        const replicaKeys = await this.#replicaKeys(object, rows, scope, snapshot);
        for (const [position, row] of rows.entries()) {
            hidden[position]?.push(...(replicaKeys.get(Key.name(table, row)) ?? []));
        }

        // decide the other rows, in their scope's chain for scopes below
        const decided = rows.flatMap((row, position) =>
            replicaKeys.has(Key.name(table, row)) ? [] : [{ row, position }],
        );
        const others = decided
            .map(({ row }) => ObjectType.scopeOf(row))
            .filter((other) => other !== scope);
        const below =
            permissions.size === 0 || others.length === 0
                ? undefined
                : await this.descend(scope, [...new Set(others)], snapshot);

        // check each distinct read permission once over every decided row read by its key
        const moments: (number | undefined)[] = [];
        for (const [permission, names] of permissions) {
            const readable = await this.checkRows(
                object.permission(permission),
                scope,
                decided.map(({ row }) => row),
                snapshot,
                below,
            );
            moments.push(readable.until);
            for (const [index, { position }] of decided.entries()) {
                if (!readable.permitted.has(index)) {
                    hidden[position]?.push(...names);
                }
            }
        }
        const until = earliest(moments);

        // list each row's hidden columns in the table's order, then its hidden texts
        const order = [...Object.keys(object.table[TABLE].columns), ...object.text];
        const ordered = hidden.map((fields) => order.filter((name) => fields.includes(name)));

        return { hidden: ordered, ...(until === undefined ? {} : { until }) };
    }

    /** Conceal the guarded fields the caller may not read, reporting personal values shown. */
    async redact(
        object: ObjectType,
        rows: readonly Row[],
    ): Promise<{
        readonly rows: Row[];
        readonly hidden: readonly (readonly string[])[];
        readonly isRevealing: boolean;
    }> {
        // return rows unchanged when the type has neither guarded nor sensitive fields
        const guarded = Object.keys(object.guards);
        if (guarded.length === 0 && object.sensitive.length === 0) {
            return { rows: [...rows], hidden: rows.map(() => []), isRevealing: false };
        }

        // decide the guarded fields the caller may not read on each row
        const table = object.table[TABLE];
        const hidden =
            guarded.length === 0
                ? rows.map((): string[] => [])
                : (await this.concealed(object, rows, this.snapshot)).hidden;

        return {
            rows: zip(rows, hidden).map(([row, fields]) =>
                table.conceal(row, [...object.sensitive, ...fields]),
            ),
            hidden,
            isRevealing: object.reveals(rows, hidden),
        };
    }
}
