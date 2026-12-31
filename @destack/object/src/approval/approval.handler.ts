import { defineHandler } from "../declare/handler.ts";
import { accepts, AccessContext, AccessError } from "@destack/access";
import { Moment, Table } from "@destack/db";
import { SOURCE_LOCALIZATION, t } from "@destack/locale";
import { present } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { grantRequest, GrantRequest } from "../access/request.ts";
import { AccessPresentation } from "../presentation/access.ts";
import { ObjectAppearance } from "../presentation/appearance.ts";
import { ObjectHeading } from "../presentation/heading.ts";
import { approval, Approval } from "./approval.ts";

/** The title of a requester that is gone. */
const SOMEONE = t.context("label")`Someone`;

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
        await Approval.requireDecider(context);
        const assurance = AccessContext.assurance(context.caller);
        Approval.requireAssured(context.target, assurance, context.now);

        // record how the approver authenticated, which the approved call runs with
        const approved = await next();

        return assurance === undefined
            ? approved
            : await context.at(approved).update({ assurance });
    },
    reject: async (context, next) => {
        await Approval.requireDecider(context);

        return await next();
    },
    comment: async (context, next) => {
        await Approval.requireDecider(context);

        return await next();
    },
    review: async (context) => {
        // read what the approval is of, and the object that is about
        const { target, scope } = context;
        const parent = ObjectReference.parse({ ...target.parent, scope });
        const asked = await ObjectHeading.read(context, parent);
        const about = await ObjectHeading.host(context, asked.type, asked.row);
        const object = await ObjectHeading.read(context, about);

        // read who asks: a grant request's delegate, else who created the approval
        const request = asked.type.same(grantRequest)
            ? new GrantRequest(Table.record(grantRequest.table, asked.row))
            : undefined;
        const subject = request?.row.delegate ?? present(target.createdBy, "who asks");
        const requester = await ObjectHeading.findPrincipal(context, subject);

        // read how the object looks
        const { title, icon, color } = ObjectAppearance.of(
            object.type,
            object.record,
            {
                subject: Subject.object(context.caller.subject),
                scope,
                installation: undefined,
                moment: Moment.of(context.environment),
            },
            SOURCE_LOCALIZATION,
        );

        // decide whether the caller may decide
        const reference = approval.reference(scope, target.id);
        const { isAllowed } = await context.check(approval.permission("decide"), reference);

        return {
            state: target.state,
            isDecider: isAllowed && (await Approval.isDecider(context)),
            isAct: request?.isAct === true,
            title:
                request?.row.reason ??
                ObjectAppearance.title(asked.type, asked.record, SOURCE_LOCALIZATION),
            object: {
                reference: about,
                title,
                ...(icon === undefined ? {} : { icon }),
                ...(color === undefined ? {} : { color }),
            },
            requester: { subject, title: requester ?? SOURCE_LOCALIZATION.render(SOMEONE) },
            access: AccessPresentation.merge(
                (request?.row.permissions ?? []).map((entry) =>
                    AccessPresentation.of(entry, (type) => context.type(type)),
                ),
            ),
        };
    },
});
