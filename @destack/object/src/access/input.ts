import { AccessName, ObjectReference, Subject } from "@destack/sync";
import { Instant, schema } from "@destack/schema";

/** The fields relating a subject to an object, apart from its relation or role. */
export const SubjectFields = {
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** Optional expiry in UTC epoch milliseconds. */
    expiresAt: Instant.exactOptional(),
};

/** The field a share adds to a grant. */
export const ShareFields = {
    /** Whether the grant creates a new link secret. */
    isLink: schema.boolean().exactOptional(),
};

/** The fields relating a subject to an object through one relation or role, as sent. */
export const GrantFields = {
    /** The declared relation to grant. */
    relation: AccessName.exactOptional(),
    /** The role to bind. */
    role: ObjectReference.exactOptional(),
    ...SubjectFields,
};

/** A relationship sharing methods grant: through exactly one declared relation or role. */
export const GrantInput = schema.union([
    schema.object({ ...SubjectFields, ...ShareFields, relation: AccessName }),
    schema.object({ ...SubjectFields, ...ShareFields, role: ObjectReference }),
]);

/** The fields of an invitation beside its relationship: why, and until when. */
export const InviteDetails = {
    /** Why the caller asks for or offers the relationship. */
    purpose: schema.string().min(1).max(1000).exactOptional(),
    /** When the invitation lapses in UTC epoch milliseconds, a week from now by default. */
    expiresAt: Instant.exactOptional(),
};

/** A share link's secret. */
export const ShareLink = schema.object({
    /** The secret. */
    secret: schema.sensitive(schema.string()),
});

/** The object and role of a new relationship or invitation. */
export const RelationshipPlace = schema.looseObject({
    /** The object it relates to. */
    object: ObjectReference,
    /** The role it binds, absent for a relation. */
    role: ObjectReference.exactOptional(),
});
