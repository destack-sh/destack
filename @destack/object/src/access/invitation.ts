import * as access from "@destack/access";
import { accessInvitation, Invitation, Relationship } from "@destack/access";
import { InviteDetails, RelationshipPlace } from "./input.ts";
import { Shareable } from "../trait/shareable.ts";
import { StackTarget } from "../stack/reference.ts";
import { ObjectAppearance } from "../presentation/appearance.ts";
import { role } from "./role.ts";
import { Empty } from "../method/procedure.ts";
import { AccessName, ObjectReference, Subject } from "@destack/sync";
import { present, schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { ObjectPolicy } from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";

/** An invitation to create: the relationship it offers, and why and until when. */
const InvitationInput = schema.object({
    object: StackTarget.on(ObjectReference, () => "object"),
    relation: AccessName.exactOptional(),
    role: StackTarget.on(ObjectReference.exactOptional(), () => role),
    subject: StackTarget.on(Subject, () => "subject"),
    ...InviteDetails,
});

/** The invitations to a scope's objects: created, listed, accepted and withdrawn by identifier. */
export const invitation = defineObject(
    {
        name: "invitation",
        plural: "invitations",
        title: t`${plural(argument("count"), { one: "invitation", other: "invitations" })}`,
        mapping: ObjectPolicy.readMapping(accessInvitation),
        on: [{ trait: "shareable", by: "grant" }],
        access: {
            represents: access.invitation,
            attributes: access.invitation.definition.attributes,
            package: "object-package-id",
            permissions: access.invitation.definition.permissions,
            reserved: present(
                access.invitation.definition.reserved,
                "the reserved invitation permissions",
            ),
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
            locate: true;
            table: typeof accessInvitation;
        }>({
            title: t.context("action")`Invite`,
            success: t`Invitation to ${argument("objects")} sent`,
            failure: t`Could not invite to ${argument("objects")}`,
            icon: "mail-plus",
            isHidden: true,
            kind: "custom",
            permission: "grant",
            input: InvitationInput,
            output: access.Invitation.schema,
            mutates: true,
            target: "scope",
            locate: (input) => Relationship.locate(RelationshipPlace.parse(input)),
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "" },
                input: schema.object({ ...schemas.replay, ...InvitationInput.shape }),
                output: access.Invitation.schema,
            }),
            handler: async (context) => {
                // read the relationship it offers
                const { object, purpose, expiresAt, ...offered } = InvitationInput.parse(
                    context.input,
                );
                const relationship = { ...Shareable.readGrant(offered), object };

                // require the object here, outside the trash
                await ObjectPolicy.requireScope(context, relationship);
                const { type, row } = await ObjectPolicy.requireObject(context, object, {
                    deleted: "exclude",
                });
                await Shareable.limitAddress(
                    relationship.subject,
                    context.scope,
                    context.authorization,
                );

                // title it by the object's title, else the identifier people use for it
                const { title: titleField } = type.presentation;
                const stored = titleField === undefined ? undefined : row[titleField];
                const title =
                    typeof stored === "string" && stored !== ""
                        ? stored
                        : ObjectAppearance.identifier(type, row);
                const details = {
                    ...(purpose === undefined ? {} : { purpose }),
                    ...(expiresAt === undefined ? {} : { expiresAt }),
                };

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
            icon: "check",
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
            icon: "trash",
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
