import * as access from "@destack/access";
import { accessRelationship, LinkSecret, principal, Relationship } from "@destack/access";
import { GrantFields, RelationshipPlace, ShareFields, ShareLink } from "./input.ts";
import type { MethodCall } from "../method/call.ts";
import { Shareable } from "../trait/shareable.ts";
import { ObjectError } from "../error/error.ts";
import { ObjectReference, Subject } from "@destack/sync";
import { StackTarget } from "../stack/reference.ts";
import { present, schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { Empty } from "../method/procedure.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { role } from "./role.ts";
import { defineObject } from "../object/object.ts";
import {
    CheckInput,
    CheckLookupInput,
    CheckResult,
    LookupInput,
    LookupResult,
    ObjectPolicy,
} from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";

/** A relationship to create: its object, and its subject through one relation or role. */
const RelationshipInput = schema.object({
    ...GrantFields,
    ...ShareFields,
    object: StackTarget.on(ObjectReference, () => "object"),
    role: StackTarget.on(ObjectReference.exactOptional(), () => role),
    subject: StackTarget.on(Subject, () => "subject"),
});

/** The relationships a call removed. */
const RelationshipList = schema.array(access.Relationship.schema);

/** The relationships to remove: a subject's on an object, or its one binding of a role. */
const UnshareInput = schema.object({
    object: StackTarget.on(ObjectReference, () => "object"),
    subject: StackTarget.on(Subject, () => "subject"),
    role: StackTarget.on(ObjectReference.exactOptional(), () => role),
});

/** The object to leave, by every relationship naming the caller or its one binding of a role. */
const LeaveInput = schema.object({
    object: StackTarget.on(ObjectReference, () => "object"),
    role: StackTarget.on(ObjectReference.exactOptional(), () => role),
});

/** A role binding's new role, and whether its link takes a new secret. */
const RelationshipUpdate = schema.object({
    /** The role to bind in place of the current one. */
    role: StackTarget.on(ObjectReference, () => role),
    ...ShareFields,
});

/** The person whose email address a relationship is with. */
const ClaimInput = schema.object({ subject: StackTarget.on(Subject, () => "subject") });

/** The relationships of a scope, created and deleted under the grant rules. */
export const relationship = defineObject(
    {
        name: "relationship",
        plural: "relationships",
        title: t`${plural(argument("count"), { one: "relationship", other: "relationships" })}`,
        mapping: ObjectPolicy.readMapping(accessRelationship),
        on: [{ trait: "shareable", by: "grant" }],
        access: {
            represents: access.relationship,
            attributes: access.relationship.definition.attributes,
            package: "object-package-id",
            permissions: access.relationship.definition.permissions,
            reserved: present(
                access.relationship.definition.reserved,
                "the reserved relationship permissions",
            ),
        },
    },
    (method: MethodBuilder<typeof accessRelationship>) => ({
        list: method.list(),
        check: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof CheckInput;
            output: typeof CheckResult;
            mutates: false;
            target: "scope";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Check`,
            kind: "custom",
            permission: "read",
            input: CheckInput,
            output: CheckResult,
            mutates: false,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/check" },
                input: schemas.scope.extend(CheckInput.shape),
                output: CheckResult,
            }),
            handler: (context) => ObjectPolicy.check(context),
        }),
        checkLookup: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof CheckLookupInput;
            output: typeof CheckResult;
            mutates: false;
            target: "scope";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Check lookup`,
            kind: "custom",
            permission: "read",
            input: CheckLookupInput,
            output: CheckResult,
            mutates: false,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/check-lookup" },
                input: schemas.scope.extend(CheckLookupInput.shape),
                output: CheckResult,
            }),
            handler: (context) => ObjectPolicy.checkLookup(context),
        }),
        lookup: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof LookupInput;
            output: typeof LookupResult;
            mutates: false;
            target: "scope";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Lookup`,
            kind: "custom",
            permission: "read",
            input: LookupInput,
            output: LookupResult,
            mutates: false,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/lookup" },
                input: schemas.scope.extend(LookupInput.shape),
                output: LookupResult,
            }),
            handler: (context) => ObjectPolicy.lookup(context),
        }),
        get: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof access.Relationship.schema;
            mutates: false;
            target: "object";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Get`,
            kind: "custom",
            permission: "read",
            input: Empty,
            output: access.Relationship.schema,
            mutates: false,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "GET", path: "/{id}" },
                input: schemas.target,
                output: access.Relationship.schema,
            }),
            handler: (context) => {
                // read the relationship as it was granted
                return Promise.resolve(Relationship.decode(context.target));
            },
        }),
        create: defineMethod<{
            kind: "custom";
            permission: "grant";
            input: typeof RelationshipInput;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "scope";
            locate: true;
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Share`,
            success: t`${argument("objects")} shared`,
            failure: t`Could not share ${argument("objects")}`,
            icon: "user-plus",
            kind: "custom",
            permission: "grant",
            input: RelationshipInput,
            output: access.Relationship.schema,
            mutates: true,
            target: "scope",
            locate: (input) => Relationship.locate(RelationshipPlace.parse(input)),
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "" },
                input: schema.object({ ...schemas.replay, ...RelationshipInput.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context) => {
                // grant in the scope the relationship lives in, under the relation's grant rules
                const { isLink, ...request } = readRequest(context.input);
                const { object } = request;
                await ObjectPolicy.requireScope(context, request);
                await requireUntrashed(context, object);
                await Shareable.limitAddress(request.subject, context.scope, context.authorization);

                // create a new link secret when asked
                const link =
                    isLink === true
                        ? { link: await LinkSecret.create(context.execution.store.environment) }
                        : {};

                return Relationship.grant({ ...request, ...link }, context.authorization);
            },
        }),
        touch: defineMethod<{
            kind: "custom";
            permission: "grant";
            input: typeof RelationshipInput;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "scope";
            locate: true;
            table: typeof accessRelationship;
        }>({
            kind: "custom",
            permission: "grant",
            input: RelationshipInput,
            output: access.Relationship.schema,
            mutates: true,
            target: "scope",
            locate: (input) => Relationship.locate(RelationshipPlace.parse(input)),
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/touch" },
                input: schema.object({ ...schemas.replay, ...RelationshipInput.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context) => {
                // create the relationship or keep the same one, as SpiceDB's touch writes it
                const { isLink: _, ...request } = readRequest(context.input);
                await ObjectPolicy.requireScope(context, request);
                await Shareable.limitAddress(request.subject, context.scope, context.authorization);

                return Relationship.touch(request, context.authorization);
            },
        }),
        delete: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "object";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Delete`,
            icon: "trash",
            kind: "custom",
            permission: "read",
            input: Empty,
            output: access.Relationship.schema,
            mutates: true,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "DELETE", path: "/{id}" },
                input: schemas.target.extend(schemas.replay),
                output: access.Relationship.schema,
            }),
            handler: (context) => {
                // revoke a relationship the caller sees, under its relation's grant rules
                const { target } = context;

                return Relationship.revoke(target.object, target.id, context.authorization);
            },
        }),
        unshare: defineMethod<{
            kind: "custom";
            permission: "grant";
            input: typeof UnshareInput;
            output: typeof RelationshipList;
            mutates: true;
            target: "scope";
            locate: true;
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Unshare`,
            success: t`Access to ${argument("objects")} removed`,
            failure: t`Could not remove access to ${argument("objects")}`,
            icon: "user-minus",
            isHidden: true,
            kind: "custom",
            permission: "grant",
            input: UnshareInput,
            output: RelationshipList,
            mutates: true,
            target: "scope",
            locate: (input) => Relationship.locate(RelationshipPlace.parse(input)),
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/unshare" },
                input: schema.object({ ...schemas.replay, ...UnshareInput.shape }),
                output: RelationshipList,
            }),
            handler: async (context) => {
                // find the subject's relationships on the object, as SpiceDB deletes by filter
                const { object, subject, ...given } = UnshareInput.parse(context.input);
                const binding =
                    given.role === undefined ? {} : { roleId: Shareable.readRole(given.role) };
                const rows = await context.snapshot.read(accessRelationship).findMany({
                    where: { object, subject, ...binding },
                });

                // tell only a person who may share the object that the subject has none
                if (rows.length === 0) {
                    await context.authorization.requireGrant(object, undefined);
                    throw ObjectError.of(
                        "OBJECT_NOT_FOUND",
                        `relationship of ${subject.type} '${subject.id}' on ${object.type} '${object.id}' not found`,
                    );
                }

                // revoke each under its relation's grant rules
                const removed: Relationship[] = [];
                for (const { id } of rows) {
                    removed.push(await Relationship.revoke(object, id, context.authorization));
                }

                return removed;
            },
        }),
        leave: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof LeaveInput;
            output: typeof RelationshipList;
            mutates: true;
            target: "scope";
            locate: true;
            table: typeof accessRelationship;
        }>({
            kind: "custom",
            permission: "read",
            input: LeaveInput,
            output: RelationshipList,
            mutates: true,
            target: "scope",
            locate: (input) => Relationship.locate(RelationshipPlace.parse(input)),
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/leave" },
                input: schema.object({ ...schemas.replay, ...LeaveInput.shape }),
                output: RelationshipList,
            }),
            handler: async (context) => {
                // end the caller's own relationships, which takes no permission to share
                const { object, role: given } = LeaveInput.parse(context.input);
                const roleId = given === undefined ? undefined : Shareable.readRole(given);

                return [...(await Relationship.leave(object, roleId, context.authorization))];
            },
        }),
        update: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof RelationshipUpdate;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "object";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Change role`,
            icon: "shield",
            kind: "custom",
            permission: "read",
            input: RelationshipUpdate,
            output: access.Relationship.schema,
            mutates: true,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "PATCH", path: "/{id}" },
                input: schemas.target.extend({ ...schemas.replay, ...RelationshipUpdate.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context) => {
                // bind the new role in place, keeping the object, the subject and the expiry
                const current = Relationship.decode(context.target);
                if (!("role" in current)) {
                    throw ObjectError.of("CALL_INVALID", "relationship is invalid: binds no role");
                }
                const update = RelationshipUpdate.parse(context.input);
                const next = Shareable.readRole(update.role);

                // keep the link's secret, or create a new one when asked
                const link =
                    update.isLink === true
                        ? { link: await LinkSecret.create(context.execution.store.environment) }
                        : {};
                const { object, subject, expiresAt } = current;
                const expiry = expiresAt === null ? {} : { expiresAt };
                const request = { object, subject, role: next, ...expiry };

                return Relationship.change(
                    current.id,
                    { ...request, ...link },
                    context.authorization,
                );
            },
        }),
        claim: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof ClaimInput;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "object";
            visibility: "installation";
            table: typeof accessRelationship;
        }>({
            kind: "custom",
            permission: "read",
            input: ClaimInput,
            output: access.Relationship.schema,
            mutates: true,
            target: "object",
            visibility: "installation",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/claim" },
                input: schemas.target.extend({ ...schemas.replay, ...ClaimInput.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context) => {
                // move it from an address to a person in place, keeping who created it and when
                const current = Relationship.decode(context.target);
                const { subject } = ClaimInput.parse(context.input);
                if (!principal.contact.is(current.subject) || !principal.user.is(subject)) {
                    throw ObjectError.of(
                        "CALL_INVALID",
                        "relationship is invalid: only a person claims one with an address",
                    );
                }
                const request = {
                    object: current.object,
                    subject,
                    ...Relationship.via(current),
                    ...(current.expiresAt === null ? {} : { expiresAt: current.expiresAt }),
                };

                return Relationship.change(current.id, request, context.authorization);
            },
        }),
        link: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof ShareLink;
            mutates: false;
            target: "object";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Show link`,
            icon: "link",
            kind: "custom",
            permission: "read",
            input: Empty,
            output: ShareLink,
            mutates: false,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "GET", path: "/{id}/link" },
                input: schemas.target,
                output: ShareLink,
            }),
            handler: async (context) => {
                // read the link's secret, as the caller may revoke the relationship
                const { target } = context;
                const link = await Relationship.link(
                    target.object,
                    target.id,
                    context.authorization,
                );
                if (link === undefined) {
                    throw ObjectError.of("CALL_INVALID", "relationship is invalid: has no link");
                }

                return { secret: link.secret };
            },
        }),
    }),
);

/** Refuse sharing a trashed object, except a partition, whose row lives in another store. */
async function requireUntrashed(context: MethodCall, object: ObjectReference): Promise<void> {
    if (object.id !== context.scope) {
        await ObjectPolicy.requireObject(context, object, { deleted: "exclude" });
    }
}

/** Read a new relationship as an access request. */
function readRequest(input: unknown) {
    const { object, ...granted } = RelationshipInput.parse(input);

    return { ...Shareable.readGrant(granted), object };
}
