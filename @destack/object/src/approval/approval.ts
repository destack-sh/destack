import type { SelectRecord } from "@destack/db";
import {
    AccessError,
    AuthenticationAssurance,
    intersection,
    Elevation,
    principal,
    relation,
    StepUp,
    through,
    PermissionReference,
} from "@destack/access";
import { present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import { defineObject } from "../object/object.ts";
import { nested } from "../trait/index.ts";
import { AccessPresentation } from "../presentation/access.ts";
import { Icon } from "../trait/presentable.ts";
import { SwatchName } from "@destack/style";
import { argument, Message, plural, t } from "@destack/locale";

/** The longest comment an approver writes with a decision, a review summary's worth. */
const COMMENT_LENGTH = 4000;

/** The states of an approval. */
export const APPROVAL_STATES = ["requested", "approved", "rejected", "withdrawn"] as const;

/** The state of an approval, and the decision of several. */
export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** What an approval asks, as its approver reads it. */
export const ApprovalReview = schema.object({
    /** Where the decision stands. */
    state: schema.enum(APPROVAL_STATES),
    /** Whether the caller may decide it. */
    isDecider: schema.boolean(),
    /** Whether it asks to act once on its object, such as an app's update. */
    isAct: schema.boolean(),
    /** The title of what it asks: a request's reason, else its object's title. */
    title: schema.union([Message, schema.string()]),
    /** The object it is about. */
    object: schema.object({
        /** The object. */
        reference: ObjectReference,
        /** Its title. */
        title: schema.string(),
        /** Its icon, absent where its type shows none. */
        icon: schema.lazy(() => Icon).exactOptional(),
        /** Its color, absent without one. */
        color: SwatchName.exactOptional(),
    }),
    /** Who asks. */
    requester: schema.object({
        /** The principal. */
        subject: Subject,
        /** Its title. */
        title: schema.string(),
    }),
    /** The access it asks for, empty for another decision. */
    access: schema.array(AccessPresentation),
});
/** What an approval asks, as its approver reads it. */
export type ApprovalReview = schema.Infer<typeof ApprovalReview>;

/** A decision asked of a principal or a subject set on an object, such as a grant request. */
export const approval = defineObject(
    {
        name: "approval",
        plural: "approvals",
        title: t`${plural(argument("count"), { one: "approval", other: "approvals" })}`,
        scope: [principal.space, principal.user],
        restore: "none",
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
                        isPredicted: false,
                    },
                    reject: {
                        from: ["requested", "approved"],
                        to: "rejected",
                        permission: "decide",
                        isPredicted: false,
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
            relationships: { read: "read" },
            reserved: ["decide"],
        },
        traits: [nested({ in: "any", add: "approve" })],
    },
    (method) => ({
        create: method.create({ permission: "request", fields: ["approver", "stepUp"] }),
        list: method.list(),
        comment: method.update({ permission: "decide", fields: ["comment"], isPredicted: false }),
        review: method.query({
            title: t.context("action")`Review`,
            isHidden: true,
            permission: "read",
            output: ApprovalReview,
        }),
    }),
);

/** An approval as its table stores it. */
export type Approval = SelectRecord<typeof approval.table>;

/** Decide who decides approvals. */
export const Approval = {
    /** Report whether a caller decides itself, or through the one installation its store lets. */
    async isDecider(context: Pick<MethodCall, "caller" | "isDecider">): Promise<boolean> {
        // allow a caller acting directly
        const { actors, grants, credential } = context.caller;
        const [actor, ...others] = actors;
        if (actor === undefined) {
            return true;
        }

        // allow the installation of a request, under the one grant of its person
        const isRequested = credential !== undefined && grants.length === 1 && others.length === 0;

        return isRequested && (await context.isDecider());
    },

    /** Refuse a decision that its approver does not make. */
    async requireDecider(context: Pick<MethodCall, "caller" | "isDecider">): Promise<void> {
        if (!(await Approval.isDecider(context))) {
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
