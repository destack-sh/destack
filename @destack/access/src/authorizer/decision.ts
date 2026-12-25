import { ObjectReference, Subject } from "@destack/sync";
import { schema } from "@destack/schema";
import { PermissionReference } from "../declare/permission.ts";

/** Whether a caller has a permission on one object, and until when. */
export const Decision = schema.object({
    /** Whether the caller has the permission. */
    isAllowed: schema.boolean(),
    /** The next time the decision may change by itself, absent if only access changes can. */
    until: schema.number().int().exactOptional(),
});
/** Whether a caller has a permission on one object, and until when. */
export type Decision = schema.Infer<typeof Decision>;

/** The gate that refuses a request before any rule: grant, elevation, suspension or scope. */
export const Gate = schema.enum(["grant", "elevation", "suspended", "outside"]);
/** Why a caller's request cannot have a permission on a row at all, before any rule. */
export type Gate = schema.Infer<typeof Gate>;

/** Why a relation or role of the caller does not give a permission. */
export const GrantFailure = schema.enum([
    "role",
    "pending",
    "expired",
    "linkDigest",
    "member",
    "limited",
    "rule",
]);
/** Why a relation or role of the caller does not give a permission. */
export type GrantFailure = schema.Infer<typeof GrantFailure>;

/** A relation or role of the caller on an object that decides a permission. */
export const ExplainedGrant = schema.object({
    /** Whether it is a relation, a role, or the ownership of a scope. */
    kind: schema.enum(["relation", "role", "owner"]),
    /** The relation or the role's name. */
    name: schema.string(),
    /** The object it is on. */
    object: ObjectReference,
    /** The subject it is given to: the caller, a group it is in, or anyone. */
    subject: Subject,
    /** Why it does not give the permission, absent when it does. */
    failure: GrantFailure.exactOptional(),
});
/** A relation or role of the caller on an object that decides a permission. */
export type ExplainedGrant = schema.Infer<typeof ExplainedGrant>;

/** Whether and why a caller has a permission on one object. */
export const Explanation = schema.object({
    /** The permission explained. */
    permission: PermissionReference,
    /** The object explained. */
    object: ObjectReference,
    /** Whether the caller has the permission, by a grant that gives it or else by a rule. */
    isAllowed: schema.boolean(),
    /** The gate the request fails before any rule. */
    gate: Gate.exactOptional(),
    /** The caller's relations and roles on the object and on what is above it. */
    grants: schema.array(ExplainedGrant),
    /** The relations on the object that give the permission. */
    relations: schema.array(schema.string()),
    /** The names of the roles that give the permission. */
    roles: schema.array(schema.string()),
});
/** Whether and why a caller has a permission on one object. */
export type Explanation = schema.Infer<typeof Explanation>;
