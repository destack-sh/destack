import { defineHandler } from "../declare/handler.ts";
import { Grant, principal } from "@destack/access";
import { Scope, Subject } from "@destack/sync";
import { approval } from "../approval/approval.ts";
import { ObjectError } from "../error/error.ts";
import { grantRequest, GrantRequest, principalOf } from "./request.ts";

/** Ask for a grant, and grant it on approval. */
export default defineHandler(grantRequest, {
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
});

/** Read who approves for a scope: a space's managers, else the person. */
function approverOf(scope: string): Subject {
    const delegator = principalOf(scope);

    return principal.space.is(delegator) ? { ...delegator, relation: "manage" } : delegator;
}
