import type { SelectRecord } from "@destack/db";
import {
    accepts,
    AccessContext,
    AccessError,
    AuthenticationAssurance,
    Caller,
    intersection,
    Elevation,
    PermissionReference,
    principal,
    relation,
    StepUp,
    through,
} from "@destack/access";
import { present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import { defineObject } from "../object/object.ts";
import { nested } from "../trait/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest comment an approver writes with a decision, a review summary's worth. */
const COMMENT_LENGTH = 4000;

/** The states of an approval. */
export const APPROVAL_STATES = ["requested", "approved", "rejected", "withdrawn"] as const;

/** The state of an approval, and the decision of several. */
export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** A decision asked of a principal or a subject set on an object, such as a grant request. */
export const approval = defineObject(
    {
        name: "approval",
        plural: "approvals",
        title: t`${plural(argument("count"), { one: "approval", other: "approvals" })}`,
        scope: [principal.space, principal.user],
        fields: {
            /** The principal or subject set asked to decide, as GitHub asks a person or a team. */
            approver: field.subject().open(),
            /** Where the decision stands. */
            state: field.state({
                initial: "requested",
                final: ["approved", "rejected", "withdrawn"],
                transitions: {
                    approve: {
                        from: ["requested", "rejected"],
                        to: "approved",
                        permission: "decide",
                    },
                    reject: {
                        from: ["requested", "approved"],
                        to: "rejected",
                        permission: "decide",
                    },
                    request: {
                        from: ["approved", "rejected"],
                        to: "requested",
                        permission: "request",
                    },
                    withdraw: {
                        from: ["requested"],
                        to: "withdrawn",
                        permission: "request",
                    },
                },
            }),
            /** What the approver wrote with the decision. */
            comment: field.string(schema.string().max(COMMENT_LENGTH)).optional(),
            /** The sign-in the approver needs to decide. */
            stepUp: field.json(StepUp.schema).immutable().optional(),
            /** How strongly and how recently the approver authenticated when deciding. */
            assurance: field.json(AuthenticationAssurance).optional(),
        },
        constraints: {
            approver: {
                kind: "unique",
                on: ["parent", "approver"],
            },
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                request: through("parent", "approve"),
                decide: intersection(relation("approver"), through("parent", "approve")),
            },
            reserved: ["decide"],
        },
        traits: [nested({ in: "any", add: "approve" })],
    },
    (method) => ({
        create: method.create({ permission: "request", fields: ["approver", "stepUp"] }),
        list: method.list(),
        comment: method.update({ permission: "decide", fields: ["comment"] }),
    }),
).implement({
    methods: {
        create: async (context, next) => {
            // refuse asking a subject the approver relation does not accept, contributed sets among them
            const asked = context.input.approver;
            const { authorizer } = context;
            if (!accepts(authorizer.schema.relation(context.object.policy, "approver"), asked)) {
                const subject =
                    asked.relation === undefined ? asked.type : `${asked.type}#${asked.relation}`;
                throw AccessError.of(
                    "SUBJECT_INVALID",
                    `approver '${subject}' is invalid: approvals cannot ask this subject`,
                );
            }

            return await next();
        },
        approve: async (context, next) => {
            // require the approver acting directly, authenticated as the approval asks
            Approval.requireDecider(context);
            const assurance = AccessContext.assurance(context.caller);
            Approval.requireAssured(context.target, assurance, context.now);

            // record how the approver authenticated, which the approved call runs with
            const approved = await next();

            return assurance === undefined
                ? approved
                : await context.at(approved).update({ assurance });
        },
        reject: async (context, next) => {
            Approval.requireDecider(context);

            return await next();
        },
        comment: async (context, next) => {
            Approval.requireDecider(context);

            return await next();
        },
    },
});

/** An approval as its table stores it. */
export type Approval = SelectRecord<typeof approval.table>;

/** Decide who decides approvals. */
export const Approval = {
    /** Refuse a decision made through a delegate, as only the asked may decide. */
    requireDecider(context: Pick<MethodCall, "caller">): void {
        if (Caller.isDelegated(context.caller)) {
            throw ObjectError.of(
                "DECIDER_DENIED",
                "approval decision is forbidden: an approval is decided by its approver, acting directly",
            );
        }
    },

    /** Refuse an approver authenticated less strongly or less recently than the approval asks. */
    requireAssured(
        row: Pick<Approval, "id" | "scope" | "stepUp">,
        assurance: AuthenticationAssurance | undefined,
        now: number,
    ): void {
        // pass an approval asking no step-up
        const { stepUp } = row;
        if (stepUp === null || stepUp === undefined) {
            return;
        }

        // refuse an approver who does not meet the step-up elevation
        const requirement = {
            assurance: stepUp.assurance,
            maxAge: stepUp.maxAge ?? Number.POSITIVE_INFINITY,
        };
        if (!Elevation.meets(requirement, assurance, now)) {
            throw AccessError.of(
                "ASSURANCE_UNAUTHENTICATED",
                "authentication required: authentication assurance is too low",
                {
                    data: {
                        ...PermissionReference.denial(
                            approval.permission("decide"),
                            approval.reference(row.scope, row.id),
                        ),
                        ...stepUp,
                    },
                },
            );
        }
    },

    /** Read who decided an approval last: its approver, or the member of its set who did. */
    decider(row: Pick<Approval, "id" | "updatedBy">): Subject {
        return present(row.updatedBy, `the decider of approval ${row.id}`);
    },
};

/** The approvals an object needs, any rejection rejecting it as a review blocks a merge. */
export class ApprovalQuorum {
    /** The approvals that approve the object. */
    readonly count: number;

    /** Need a count of approvals. */
    constructor(count: number) {
        this.count = count;
    }

    /** Refuse asking more approvals than the approvers asked can give, one decision each. */
    static require(count: number, approvers: number): void {
        if (count > approvers) {
            throw ObjectError.of(
                "QUORUM_INVALID",
                `approval quorum is invalid: ${count} approvals need at least ${count} approvers, and it asks ${approvers} approvers`,
            );
        }
    }

    /** Decide on approvals: rejected by any rejection, else approved by enough deciders. */
    decide(approvals: readonly Pick<Approval, "id" | "state" | "updatedBy">[]): ApprovalState {
        // count each decider once
        const deciders = approvals
            .filter((each) => each.state === "approved")
            .map((each) => Subject.key(Approval.decider(each)));
        const approved = new Set(deciders).size;

        // reject on any rejection
        if (approvals.some((each) => each.state === "rejected")) {
            return "rejected";
        }
        // approve with enough approvals
        else if (approved >= this.count) {
            return "approved";
        }
        // wait for the rest
        else {
            return "requested";
        }
    }
}
