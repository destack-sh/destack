import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, verifiable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { ObjectVerification, ObjectVerificationBadge } from "./object-verification.tsx";

/** The person who verified or flagged the guides. */
const AUTHOR = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000001",
    type: "user",
    scope: Scope.universe.id,
    id: "user-01996ab0-0000-7000-8000-000000000101",
});

/** A guide its owners vouch for until a time, and readers flag as outdated. */
const guide = defineObject(
    {
        name: "guide",
        plural: "guides",
        title: t`${plural(argument("count"), { one: "guide", other: "guides" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the guide is called. */
            title: field.string(schema.string()).labeled(t.context("label")`title`),
        },
        access: { permissions: { manage: none(), read: none() } },
        traits: [verifiable({ by: "manage", flag: "read" })],
    },
    () => ({}),
);

/** A guide, verified or not as each scenario sets it. */
const row = {
    id: "guide-01996ab0-0000-7000-8000-000000000001",
    scope: Scope.universe.id,
    title: "Onboarding",
};

/** A guide nobody verified yet, offering to verify it. */
export const objectVerificationUnverified = defineScenario({
    of: ObjectVerification,
    name: "unverified",
    description: t`A guide nobody verified yet, offering to verify it.`,
    render: () => (
        <ObjectVerification
            object={guide}
            row={{ ...row, verifiedBy: null, verifiedUntil: null, flaggedBy: null }}
        />
    ),
});

/** A guide verified until the start of 2099. */
export const objectVerificationVerified = defineScenario({
    of: ObjectVerification,
    name: "verified",
    description: t`A guide verified until the start of 2099.`,
    render: () => (
        <ObjectVerification
            object={guide}
            row={{
                ...row,
                verifiedBy: AUTHOR,
                verifiedUntil: Date.UTC(2099, 0, 1),
                flaggedBy: null,
            }}
        />
    ),
});

/** A guide whose verification ran out at the start of 2020. */
export const objectVerificationExpired = defineScenario({
    of: ObjectVerification,
    name: "expired",
    description: t`A guide whose verification ran out at the start of 2020.`,
    render: () => (
        <ObjectVerification
            object={guide}
            row={{
                ...row,
                verifiedBy: AUTHOR,
                verifiedUntil: Date.UTC(2020, 0, 1),
                flaggedBy: null,
            }}
        />
    ),
});

/** A guide a reader flagged as outdated. */
export const objectVerificationFlagged = defineScenario({
    of: ObjectVerification,
    name: "flagged",
    description: t`A guide a reader flagged as outdated.`,
    render: () => (
        <ObjectVerification
            object={guide}
            row={{ ...row, verifiedBy: null, verifiedUntil: null, flaggedBy: AUTHOR }}
        />
    ),
});

/** The badge of a guide flagged as outdated, as a row of pages to review shows it. */
export const objectVerificationBadgeFlagged = defineScenario({
    of: ObjectVerificationBadge,
    name: "flagged",
    description: t`The badge of a guide flagged as outdated, as a row of pages to review shows it.`,
    render: () => (
        <ObjectVerificationBadge
            row={{ verifiedBy: null, verifiedUntil: null, flaggedBy: AUTHOR }}
        />
    ),
});
