import * as access from "@destack/access";
import { accessInvitation, Invitation } from "@destack/access";
import { InviteInput, InviteFields } from "../trait/shareable.ts";
import { Empty } from "../method/procedure.ts";
import { ObjectReference } from "@destack/sync";
import { schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { ObjectPolicy } from "../object/access.ts";
import { ObjectAppearance } from "../presentation/appearance.ts";
import { Numbered } from "../trait/numbered.ts";
import { argument, plural, t } from "@destack/locale";

/** An invitation to create: its object, the relationship it offers, and why. */
const InvitationInput = schema.object({ object: ObjectReference, ...InviteFields });

/** The invitations to a scope's objects: created, listed, accepted and withdrawn by identifier. */
export const invitation = defineObject(
    {
        name: "invitation",
        plural: "invitations",
        title: t`${plural(argument("count"), { one: "Invitation", other: "Invitations" })}`,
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
                // invite to the relationship on the object, in the scope it would live in
                const { object, ...invited } = InvitationInput.parse(context.input);
                const { relationship: offered, ...details } = InviteInput.parse(invited);
                const relationship = { ...offered, object };
                await ObjectPolicy.requireScope(context, relationship);
                const { type, row } = await ObjectPolicy.requireObject(context, object, {
                    deleted: "exclude",
                });

                // capture the object's title, else the identifier people use for it, for the invitee
                const { title: field } = type.presentation;
                const stored = field === undefined ? undefined : row[field];
                const key =
                    type.numbering === undefined
                        ? undefined
                        : await Numbered.key(type, row, context);
                const title =
                    typeof stored === "string" && stored !== ""
                        ? stored
                        : ObjectAppearance.identifier(type, row, key);

                return Invitation.create(
                    { ...details, title, relationship },
                    context.authorization,
                );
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
            handler: async (context) => {
                // accept as the caller, on an object outside the trash
                const { relationship } = await Invitation.read(
                    context.transaction,
                    context.target.id,
                );
                await ObjectPolicy.requireObject(context, relationship.object, {
                    deleted: "exclude",
                });

                return Invitation.accept(context.target.id, context.authorization);
            },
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
