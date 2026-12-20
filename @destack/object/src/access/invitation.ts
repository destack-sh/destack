import * as access from "@destack/access";
import { accessInvitation, Invitation } from "@destack/access";
import { InviteFields } from "./input.ts";
import { Shareable } from "../trait/shareable.ts";
import { Empty } from "../method/procedure.ts";
import { ObjectReference } from "@destack/sync";
import { schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { ObjectPolicy } from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";

/** An invitation to create: its object, the relationship it offers, and why. */
const InvitationInput = schema.object({ object: ObjectReference, ...InviteFields });

/** The invitations to a scope's objects: created, listed, accepted and withdrawn by identifier. */
export const invitation = defineObject(
    {
        name: "invitation",
        plural: "invitations",
        title: t`${plural(argument("count"), { one: "invitation", other: "invitations" })}`,
        mapping: ObjectPolicy.readMapping(accessInvitation),
        access: {
            represents: access.invitation,
            permissions: access.invitation.definition.permissions,
        },
    },
    (method: MethodBuilder<typeof accessInvitation>) => ({
        create: defineMethod<{
            kind: "custom";
            permission: "grant";
            input: typeof InvitationInput;
            output: typeof access.Invitation.schema;
            mutates: true;
            target: "scope";
            table: typeof accessInvitation;
        }>({
            title: t.context("action")`Create`,
            kind: "custom",
            permission: "grant",
            input: InvitationInput,
            output: access.Invitation.schema,
            mutates: true,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "" },
                input: schemas.scope.extend({ ...schemas.replay, ...InvitationInput.shape }),
                output: access.Invitation.schema,
            }),
            handler: async (context) => {
                // invite to the relationship on the object the input refers to
                const { object, ...invited } = InvitationInput.parse(context.input);

                return await Shareable.invite(context, object, invited);
            },
        }),
        accept: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "object";
            table: typeof accessInvitation;
        }>({
            title: t.context("action")`Accept`,
            kind: "custom",
            permission: "read",
            input: Empty,
            output: access.Relationship.schema,
            mutates: true,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/accept" },
                input: schemas.target.extend(schemas.replay),
                output: access.Relationship.schema,
            }),
            handler: (context) => Shareable.accept(context, context.target.id),
        }),
        delete: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof access.Invitation.schema;
            mutates: true;
            target: "object";
            table: typeof accessInvitation;
        }>({
            title: t.context("action")`Delete`,
            kind: "custom",
            permission: "read",
            input: Empty,
            output: access.Invitation.schema,
            mutates: true,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "DELETE", path: "/{id}" },
                input: schemas.target.extend(schemas.replay),
                output: access.Invitation.schema,
            }),
            handler: async (context) => {
                // withdraw as its inviter, its addressee or a granter, on any object that exists
                const { relationship } = await Invitation.read(
                    context.transaction,
                    context.target.id,
                );
                await ObjectPolicy.requireObject(context, relationship.object, {
                    deleted: "include",
                });

                return Invitation.withdraw(context.target.id, context.authorization);
            },
        }),
        list: method.list(),
    }),
);
