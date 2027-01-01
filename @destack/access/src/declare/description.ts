import { AccessName, ObjectTypeReference } from "@destack/sync";
import { schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import { Condition } from "@destack/db";
import { AttributeType, type AccessExpression } from "./expression.ts";
import { SubjectType } from "./subject.ts";
import { Elevation } from "../context/elevation.ts";

/** Serialized permission expressions with no executable callbacks. */
export const AccessExpressionDescription: schema.Schema<AccessExpression> = schema.lazy(() =>
    schema.union([
        schema.object({ kind: schema.enum(["assignee", "member", "none", "self"]) }),
        schema.object({
            kind: schema.literal("contained"),
            principals: schema.array(ObjectTypeReference).exactOptional(),
        }),
        schema.object({
            kind: schema.enum(["relation", "permission"]),
            name: AccessName,
        }),
        schema.object({
            kind: schema.enum(["union", "intersection"]),
            expressions: schema.array(AccessExpressionDescription).min(1),
        }),
        schema.object({
            kind: schema.literal("exclusion"),
            include: AccessExpressionDescription,
            exclude: AccessExpressionDescription,
        }),
        schema.object({
            kind: schema.enum(["resource", "context"]),
            condition: Condition.schema,
        }),
        schema.object({
            kind: schema.literal("through"),
            relation: AccessName,
            permission: AccessName,
            transitive: schema.boolean(),
        }),
        schema.object({ kind: schema.literal("granters"), reference: AccessName }),
        schema.object({
            kind: schema.literal("subjectSet"),
            object: ObjectTypeReference,
            id: schema.string().min(1),
            relation: AccessName,
            scope: schema.enum(["row", "chain"]),
        }),
        schema.object({
            kind: schema.literal("readers"),
            reference: AccessName,
            relation: AccessName.exactOptional(),
        }),
    ]),
);

/** A type's relations and permissions in JSON form. */
export const PolicyDescription = schema.object({
    /** The stable declaring package identity. */
    packageId: PackageId,
    /** The declaration-local object type name. */
    name: AccessName,
    /** The scalar type of each object attribute that permission expressions read. */
    attributes: schema.record(AccessName, AttributeType),
    /** The attribute with the package of each object, the type's own package when absent. */
    package: AccessName.exactOptional(),
    /** The scalar type of each request attribute that permission expressions read. */
    context: schema.record(AccessName, AttributeType),
    /** The relations to subjects and to other objects. */
    relations: schema.record(
        AccessName,
        schema.object({
            /** The relation's declared subject types, beside an open relation's added ones. */
            subjects: schema.array(SubjectType),
            /** The permission a caller grants and revokes the relation with. */
            grantedBy: AccessName.exactOptional(),
            /** Whether other types contribute themselves as subject types. */
            open: schema.literal(true).exactOptional(),
            /** Whether the relation is to each object's scope, decided by the chain. */
            isScope: schema.literal(true).exactOptional(),
            /** Whether relationships show only to callers with the granting permission. */
            concealed: schema.literal(true).exactOptional(),
            /** Whether each object keeps at least one relationship of the relation. */
            isRequired: schema.literal(true).exactOptional(),
            /** Whether the rows with a deleted subject go with it. */
            onDelete: schema.literal("cascade").exactOptional(),
        }),
    ),
    /** The permission a caller sees the objects' relationships with, `grantedBy` by default. */
    relationships: schema.object({ read: AccessName }).exactOptional(),
    /** The scope types the objects live in, any scope when absent. */
    scopes: schema.array(schema.object({ packageId: PackageId, type: AccessName })).exactOptional(),
    /** Where the objects also list, decided by their own fields: the universe, or a scope type. */
    publishes: schema
        .union([
            schema.literal("universe"),
            schema.object({ packageId: PackageId, type: AccessName }),
        ])
        .exactOptional(),
    /** The open relations of other types this type's objects may be subjects of. */
    contributes: schema
        .array(
            schema.object({
                /** The package declaring the type with the open relation. */
                packageId: PackageId,
                /** The type with the open relation. */
                type: AccessName,
                /** The open relation. */
                relation: AccessName,
                /** The relation of this type whose members are the subjects, for a subject set. */
                members: AccessName.exactOptional(),
                /** The terms this type adds to the other type's permissions. */
                permissions: schema.record(AccessName, AccessExpressionDescription).exactOptional(),
            }),
        )
        .exactOptional(),
    /** The named permission expressions. */
    permissions: schema.record(AccessName, AccessExpressionDescription),
    /** The permission required to bind roles on an object. */
    grantedBy: AccessName.exactOptional(),
    /** Permissions owner roles leave out, granted only by expressions and listing roles. */
    reserved: schema.array(AccessName).exactOptional(),
    /** The share roles the type takes, absent where it shares otherwise. */
    roles: schema
        .object({
            /** Whether anyone and links may hold the roles below owner. */
            isPublic: schema.boolean(),
        })
        .exactOptional(),
    /** The objects that take only the roles bound on themselves, not their containers'. */
    private: Condition.schema.exactOptional(),
    /** The permissions that apply only after the authentication each requires. */
    elevated: schema.record(AccessName, Elevation.schema).exactOptional(),
    /** Permissions that stay available while the scope is suspended. */
    suspended: schema.array(AccessName).exactOptional(),
    /** Permissions that stay available while the scope moves to another machine. */
    moving: schema.array(AccessName).exactOptional(),
    /** Whether the objects are scopes. */
    scope: schema.literal(true).exactOptional(),
    /** Whether each object is a partition. */
    partition: schema.literal(true).exactOptional(),
    /** Whether objects live in the universe, each found by identifier only. */
    isGlobal: schema.literal(true).exactOptional(),
});
/** A type's relations and permissions in JSON form. */
export type PolicyDescription = schema.Infer<typeof PolicyDescription>;
