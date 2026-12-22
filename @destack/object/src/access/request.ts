import {
    AccessContext,
    Caller,
    Grant,
    GrantPermission,
    none,
    principal,
    relation,
    StepUp,
    through,
    union,
} from "@destack/access";
import type { SelectRecord, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { Approval, approval, type ApprovalState } from "../approval/approval.ts";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectReconciliation } from "../object/controller.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";
import { grant } from "./grant.ts";

/** How long approved permissions last: eight hours, a common longest privileged activation. */
const APPROVED_MILLISECONDS = 8 * 60 * 60 * 1000;

/** The grant request type's name. */
const GRANT_REQUEST = "grant-request";

/** A delegate's request for permissions from its scope's principal. */
export const grantRequest = defineObject(
    {
        name: GRANT_REQUEST,
        plural: "grant-requests",
        title: t`${plural(argument("count"), { one: "grant request", other: "grant requests" })}`,
        scope: [principal.space, principal.user],
        fields: {
            /** The principal asking. */
            delegate: field
                .subject()
                .open()
                .immutable()
                .labeled(t.context("label")`requested by`),
            /** The space of the delegate, which follows its requests. */
            delegateSpace: field.subject().immutable().optional().hidden(),
            /** The permissions asked for. */
            permissions: field
                .json(schema.array(GrantPermission.schema).min(1))
                .immutable()
                .labeled(t.context("label")`permissions`),
            /** Why the delegate asks. */
            reason: field
                .message()
                .immutable()
                .labeled(t.context("label")`reason`),
            /** The sign-in each approver needs. */
            stepUp: field.json(StepUp.schema).immutable().optional().hidden(),
            /** Whether the request is open, approved, rejected or withdrawn. */
            state: field
                .state({
                    initial: "open",
                    final: ["approved", "rejected", "withdrawn"],
                    transitions: {
                        approve: {
                            from: ["open"],
                            to: "approved",
                            permission: "advance",
                            visibility: "package",
                        },
                        reject: {
                            from: ["open"],
                            to: "rejected",
                            permission: "advance",
                            visibility: "package",
                        },
                        withdraw: { from: ["open"], to: "withdrawn", permission: "withdraw" },
                    },
                })
                .labeled(t.context("label")`status`),
        },
        attachments: [approval.attach({ by: "approve" })],
        access: {
            permissions: {
                read: union(
                    through("parent", "read"),
                    relation("delegate"),
                    relation("delegate-space"),
                    through("scope", "manage"),
                ),
                approve: union(through("parent", "approve"), through("scope", "manage")),
                open: union(through("parent", "approve"), through("scope", "read")),
                advance: none(),
                withdraw: union(relation("delegate"), through("scope", "manage")),
            },
        },
        traits: [
            presentable({ title: "reason" }),
            nested({ in: "any", add: "approve", optional: true }),
        ],
    },
    (method) => ({
        create: method.create({
            permission: "open",
            fields: ["delegate", "permissions", "reason", "stepUp"],
        }),
        list: method.list(),
    }),
).implement({
    methods: {
        create: async (context, next) => {
            // refuse a delegate other than the sender
            const { delegate } = context.input;
            const { subject, actors } = context.caller;
            if (!Subject.same(actors.at(-1) ?? subject, delegate)) {
                throw ObjectError.of(
                    "DELEGATE_INVALID",
                    "grant request is invalid: a delegate asks only for itself",
                );
            }

            // ask the scope's principal: a space's managers, else the person
            const approver = approverOf(context.scope);
            if (Subject.same(approver, delegate)) {
                throw ObjectError.of(
                    "SELF_APPROVAL_INVALID",
                    "approval is invalid: a delegate cannot approve its own grant request",
                );
            }

            // record the request in the delegate's space, then ask its approver
            const spaceId = Grant.spaceId(delegate);
            const delegateSpace =
                spaceId === null ? null : principal.space.reference(Scope.universe.id, spaceId);
            const row = await next(context.with({ input: { ...context.input, delegateSpace } }));
            const parent = { packageId: grantRequest.package.id, type: grantRequest.name };
            await context.mutate(context.self, [
                approval.call("create", {
                    ...approval.in(context.scope),
                    parent: { ...parent, id: row.id },
                    approver: Subject.parse(approver),
                    ...(context.input.stepUp === undefined ? {} : { stepUp: context.input.stepUp }),
                }),
            ]);

            return row;
        },
        withdraw: async (context, next) => {
            // withdraw its open approvals
            const asked = await context.read(approval.table).findMany({
                where: {
                    scope: context.scope,
                    parent: { id: context.target.id },
                    state: "requested",
                },
            });
            await context.mutate(
                context.self,
                asked.map((row) => approval.call("withdraw", approval.target(row))),
            );

            return await next();
        },
        approve: async (context, next) => {
            // require the approvals, then grant
            const request = new GrantRequest(context.target);
            await request.requireApproved(context);
            await request.grant(context);

            return await next();
        },
    },
    controllers: [
        {
            name: "decide",
            when: { state: "open" },
            // decide again as an approval changes
            reads: [
                {
                    table: approval.table,
                    where: {
                        parentPackageId: import.meta.destack.package.id,
                        parentType: GRANT_REQUEST,
                    },
                    fields: ["state"],
                    on: { id: "parentId" },
                },
            ],
            reconcile: async (reconciliation) => {
                for (const row of reconciliation.rows) {
                    await new GrantRequest(row).decide(reconciliation);
                }
            },
        },
    ],
});

/** A stored grant request. */
export class GrantRequest {
    /** The grant request's row. */
    readonly row: SelectRecord<typeof grantRequest.table>;

    /** Read a grant request from its row. */
    constructor(row: SelectRecord<typeof grantRequest.table>) {
        this.row = row;
    }

    /** The principal granting the request, whose scope holds it: a space or a person. */
    get delegator(): Subject {
        return principalOf(this.row.scope);
    }

    /** Decide the request from its approvals. */
    async decide(reconciliation: ObjectReconciliation<typeof grantRequest>): Promise<void> {
        const decision = this.#decide(await this.#approvals(reconciliation.database.snapshot()));
        const target = grantRequest.target(this.row);

        // approve once approved
        if (decision === "approved") {
            await reconciliation.mutate([grantRequest.call("approve", target)]);
        }
        // reject once rejected
        else if (decision === "rejected") {
            await reconciliation.mutate([grantRequest.call("reject", target)]);
        }
    }

    /** Refuse a request whose approvals no longer approve it. */
    async requireApproved(context: Pick<MethodCall, "read">): Promise<void> {
        const approvals = await this.#approvals(GrantRequest.#reader(context));
        if (this.#decide(approvals) !== "approved") {
            throw ObjectError.of(
                "APPROVALS_CONFLICT",
                `cannot approve grant request '${this.row.id}': its approvals changed before it applied`,
            );
        }
    }

    /** Merge the permissions into the delegator's grant. */
    async grant(context: MethodCall): Promise<void> {
        // take the weakest sign-in of the approvals: the lowest level, the earliest time
        const approvals = await this.#approvals(GrantRequest.#reader(context));
        const signIns = approvals.flatMap((row) => (row.assurance === null ? [] : [row.assurance]));
        const assurance =
            signIns.length === 0
                ? undefined
                : {
                      level: Math.min(...signIns.map((each) => each.level)),
                      authenticatedAt: Math.min(...signIns.map((each) => each.authenticatedAt)),
                  };

        // lapse each permission after the approved window
        const until = context.now + APPROVED_MILLISECONDS;
        const permissions = this.row.permissions.map((entry) => ({
            ...entry,
            until,
            ...(this.row.stepUp === null || assurance === undefined ? {} : { assurance }),
        }));

        // merge as the delegator
        await context.mutate(AccessContext.of(Caller.of(this.delegator), context.now), [
            grant.call("merge", {
                ...grant.in(this.row.scope),
                delegate: this.row.delegate,
                permissions,
            }),
        ]);
    }

    /** Decide from the request's one approval, ignoring the delegate's own decision. */
    #decide(approvals: readonly Approval[]): ApprovalState {
        const [asked] = approvals;
        const isOwn =
            asked !== undefined &&
            asked.state !== "requested" &&
            Subject.same(this.row.delegate, Approval.decider(asked));

        return asked === undefined || isOwn ? "requested" : asked.state;
    }

    /** Read the request's approvals. */
    async #approvals(reader: Pick<Snapshot, "read">): Promise<Approval[]> {
        const parent = {
            packageId: grantRequest.package.id,
            type: grantRequest.name,
            id: this.row.id,
        };

        return reader.read(approval.table).findMany({ where: { parent } });
    }

    /** Read a call's tables as a snapshot does. */
    static #reader(context: Pick<MethodCall, "read">): Pick<Snapshot, "read"> {
        return { read: <Read extends Table>(table: Read) => context.read(table) };
    }
}

/** Read the principal of a scope: a space or a person. */
function principalOf(scope: string): Subject {
    const isSpace = schema.identifier(principal.space.name).safeParse(scope).success;
    const policy = isSpace ? principal.space : principal.user;

    return policy.reference(Scope.universe.id, scope);
}

/** Read who approves for a scope: a space's managers, else the person. */
function approverOf(scope: string): Subject {
    const delegator = principalOf(scope);

    return principal.space.is(delegator) ? { ...delegator, relation: "manage" } : delegator;
}
