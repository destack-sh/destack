import { defineHandler } from "../declare/handler.ts";
import { accepts, AccessContext, AccessError } from "@destack/access";
import { approval, Approval } from "./approval.ts";

/** Decide an approval. */
export default defineHandler(approval, {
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
});
