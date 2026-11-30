import * as access from "@destack/access";
import { accessRelationship, Relationship } from "@destack/access";
import { GrantFields, Shareable } from "../trait/shareable.ts";
import { ObjectReference, Subject } from "@destack/sync";
import { StackTarget } from "../stack/reference.ts";
import { schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { Empty } from "../method/procedure.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { role } from "./role.ts";
import { defineObject } from "../object/object.ts";
import { defineShape } from "../replica/shape.ts";
import { Execution } from "../method/execution.ts";
import {
    CheckInput,
    CheckResult,
    LookupInput,
    LookupResult,
    ObjectPolicy,
} from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";

/** A relationship to create: its object, and its subject through one relation or role. */
const RelationshipInput = schema.object({
    ...GrantFields,
    object: StackTarget.on(ObjectReference, () => "object"),
    role: StackTarget.on(GrantFields.role, () => role),
    subject: StackTarget.on(Subject, () => "subject"),
});

/** The relationships of a scope, created and deleted under the grant rules. */
export const relationship = defineObject(
    {
        name: "relationship",
        plural: "relationships",
        title: t`${plural(argument("count"), { one: "Relationship", other: "Relationships" })}`,
        mapping: ObjectPolicy.readMapping(accessRelationship),
        access: {
            represents: access.relationship,
            permissions: access.relationship.definition.permissions,
        },
    },
    (method: MethodBuilder<typeof accessRelationship>) => ({
        list: method.list("read"),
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
            handler: (context, execution) =>
                ObjectPolicy.check(context, Execution.store(execution, context)),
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
            handler: (context, execution) =>
                ObjectPolicy.lookup(context, Execution.store(execution, context)),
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
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Create`,
            kind: "custom",
            permission: "grant",
            input: RelationshipInput,
            output: access.Relationship.schema,
            mutates: true,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "" },
                input: schemas.scope.extend({ ...schemas.replay, ...RelationshipInput.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context, execution) => {
                // grant in the scope the relationship lives in, under the relation's grant rules
                const { object, ...granted } = RelationshipInput.parse(context.input);
                const request = { ...Shareable.readGrant(granted), object };
                const store = Execution.store(execution, context);
                await ObjectPolicy.requireScope(context, request, store);

                return Relationship.grant(request, store.authorization);
            },
        }),
        touch: defineMethod<{
            kind: "custom";
            permission: "grant";
            input: typeof RelationshipInput;
            output: typeof access.Relationship.schema;
            mutates: true;
            target: "scope";
            table: typeof accessRelationship;
        }>({
            title: t.context("action")`Touch`,
            kind: "custom",
            permission: "grant",
            input: RelationshipInput,
            output: access.Relationship.schema,
            mutates: true,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/touch" },
                input: schemas.scope.extend({ ...schemas.replay, ...RelationshipInput.shape }),
                output: access.Relationship.schema,
            }),
            handler: async (context, execution) => {
                // create the relationship or keep the same one, as SpiceDB's touch writes it
                const { object, ...granted } = RelationshipInput.parse(context.input);
                const request = { ...Shareable.readGrant(granted), object };
                const store = Execution.store(execution, context);
                await ObjectPolicy.requireScope(context, request, store);

                return Relationship.touch(request, store.authorization);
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
            handler: (context, execution) => {
                // revoke a relationship the caller sees, under its relation's grant rules
                const { target } = context;

                return Relationship.revoke(
                    target.object,
                    target.id,
                    Execution.store(execution, context).authorization,
                );
            },
        }),
    }),
);

/** One subject's relationships in every scope. */
export const relationshipShape = defineShape({
    name: "relationship",
    parameters: schema.object({
        /** The subject's type, such as user. */
        subjectType: schema.string().min(1),
        /** The subject's identifier. */
        subjectId: schema.string().min(1),
    }),
    objects: [relationship],
    queries: ({ subjectType, subjectId }) => [
        relationship.query({
            scopes: "every",
            where: { subject: { type: subjectType, id: subjectId } },
        }),
    ],
});
