import {
    AccessContext,
    Caller,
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
import {
    Approval,
    approval,
    type ApprovalState,
    type AskedPermission,
} from "../approval/approval.ts";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectReconciliation } from "../object/controller.ts";
import { ObjectDescription } from "../object/description.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";
import { grant } from "./grant.ts";

/** The grant request type's name. */
export const GRANT_REQUEST = "grant-request";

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
                        request: {
                            from: ["rejected"],
                            to: "open",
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
);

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

    /** Whether it asks to act once on the object it is on, which its reason tells. */
    get isAct(): boolean {
        const { parent, permissions } = this.row;

        return permissions.every(
            ({ objectId, where }) => where !== undefined && objectId === parent?.id,
        );
    }

    /** Describe each permission it asks for, by its type, else by its name. */
    describe(call: Pick<MethodCall, "type">): AskedPermission[] {
        return this.row.permissions.map(({ permission, until }) => {
            const description = ObjectDescription.explain(permission, (reference) => {
                const type = call.type(reference);

                return type === undefined ? undefined : ObjectDescription.of(type);
            });

            return {
                description: description ?? GrantPermission.name(permission),
                ...(until === undefined ? {} : { until }),
            };
        });
    }

    /** Decide the request from its approvals, a rejected one anew. */
    async decide(reconciliation: ObjectReconciliation<typeof grantRequest>): Promise<void> {
        const decision = this.#decide(await this.#approvals(reconciliation.database.snapshot()));
        const target = grantRequest.target(this.row);

        // open a rejected one again once its approval is no longer rejected
        if (this.row.state === "rejected") {
            if (decision !== "rejected") {
                await reconciliation.mutate([grantRequest.call("request", target)]);
            }
        }
        // approve once approved
        else if (decision === "approved") {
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

        // give each permission as asked, until revoked unless it asks for an end
        const permissions = this.row.permissions.map((entry) => ({
            ...entry,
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
export function principalOf(scope: string): Subject {
    const isSpace = schema.identifier(principal.space.name).safeParse(scope).success;
    const policy = isSpace ? principal.space : principal.user;

    return policy.reference(Scope.universe.id, scope);
}
