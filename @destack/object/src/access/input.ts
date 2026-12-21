import { AccessName, Subject } from "@destack/sync";
import { Instant, schema } from "@destack/schema";

/** The fields relating a subject to an object, apart from its relation or role. */
export const SubjectFields = {
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** Optional expiry in UTC epoch milliseconds. */
    expiresAt: Instant.exactOptional(),
};

/** The fields a share adds to a grant: a link, and the relationship it replaces. */
export const ShareFields = {
    /** Whether to create a share link. */
    isLink: schema.boolean().exactOptional(),
    /** The relationship to replace. */
    replaces: schema.identifier("relationship").exactOptional(),
};

/** The fields relating a subject to an object through one relation or role, as sent. */
export const GrantFields = {
    /** The declared relation to grant. */
    relation: AccessName.exactOptional(),
    /** The role to bind. */
    role: schema.identifier("role").exactOptional(),
    ...SubjectFields,
};

/** A relationship sharing methods grant: through exactly one declared relation or role. */
export const GrantInput = schema.union([
    schema.object({ ...SubjectFields, ...ShareFields, relation: AccessName }),
    schema.object({ ...SubjectFields, ...ShareFields, role: schema.identifier("role") }),
]);

/** The relationship an invitation offers: a relation or role, and its subject. */
export const InviteRelationship = {
    /** The declared relation to offer. */
    relation: AccessName.exactOptional(),
    /** The role to offer. */
    role: schema.identifier("role").exactOptional(),
    /** The subject to invite. */
    subject: Subject,
};

/** The fields of an invitation beside its relationship: why, and until when. */
export const InviteDetails = {
    /** Why the caller asks for or offers the relationship. */
    purpose: schema.string().min(1).max(1000).exactOptional(),
    /** When the invitation lapses in UTC epoch milliseconds, a week from now by default. */
    expiresAt: Instant.exactOptional(),
};

/** The fields inviting a subject to a relationship: the caller, a principal, or a contact. */
export const InviteFields = {
    /** The relationship to invite to. */
    relationship: schema.object(GrantFields),
    ...InviteDetails,
};

/** A relationship sharing methods invite: through exactly one declared relation or role. */
export const InviteInput = schema.object({
    ...InviteFields,
    relationship: schema.union([
        schema.object({ ...SubjectFields, relation: AccessName }),
        schema.object({ ...SubjectFields, role: schema.identifier("role") }),
    ]),
});

/** A share link's secret. */
export const ShareLink = schema.object({
    /** The secret. */
    secret: schema.sensitive(schema.string()),
});

/** The field selecting one relationship. */
export const RelationshipFields = {
    /** The relationship's identifier. */
    relationshipId: schema.string().min(1),
};
