import type { ObjectReference } from "@destack/sync";
import { argument, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import { method } from "../method/builder.ts";
import type { InputOf } from "../method/input.ts";
import type { Method } from "../method/method.ts";
import { callableTrait, type TraitBehavior } from "./trait.ts";

/** Who verifies objects, and who flags them as outdated. */
export interface VerifiableDefinition<Permission extends string = string> {
    /** The permission whose holders verify and unverify the objects. */
    readonly by: Permission;
    /** The permission whose holders flag the objects as outdated. */
    readonly flag: Permission;
}

/** The input of verifying an object: until when it holds, absent for good. */
const VERIFY_INPUT = {
    /** The time the verification runs out, absent for one that never does. */
    until: field
        .time()
        .optional()
        .labeled(t.context("label")`until`),
};

/** The fields recording an object's verification and a flag that it is outdated. */
const VERIFICATION_FIELDS = {
    /** The subject who last verified the object, absent while unverified. */
    verifiedBy: field
        .subject()
        .optional()
        .readOnly()
        .labeled(t.context("label")`verified by`),
    /** The time the verification runs out, absent while unverified or verified for good. */
    verifiedUntil: field
        .time()
        .optional()
        .labeled(t.context("label")`verified until`),
    /** The subject who flagged the object as outdated, absent without a flag. */
    flaggedBy: field
        .subject()
        .optional()
        .readOnly()
        .labeled(t.context("label")`flagged by`),
};

/** Where an object stands: unverified, verified, past its verification, or flagged as outdated. */
export type VerificationState = "unverified" | "verified" | "expired" | "flagged";

/** The fields of an object its verification state reads. */
export interface VerificationRow {
    /** The subject who last verified the object, null while unverified. */
    readonly verifiedBy: ObjectReference | null;
    /** The time the verification runs out, null while unverified or verified for good. */
    readonly verifiedUntil: number | null;
    /** The subject who flagged the object as outdated, null without a flag. */
    readonly flaggedBy: ObjectReference | null;
}

/** The methods verifiable objects take. */
export type VerifiableMethodMap<Definition> =
    Definition extends VerifiableDefinition<infer Permission>
        ? {
              readonly verify: Method<{
                  kind: "custom";
                  permission: Permission;
                  input: InputOf<typeof VERIFY_INPUT>;
                  mutates: true;
              }>;
              readonly unverify: Method<{ kind: "custom"; permission: Permission; mutates: true }>;
              readonly flag: Method<{ kind: "custom"; permission: Permission; mutates: true }>;
          }
        : {};

/** The fields of a verifiable object, none without the trait. */
export type VerificationFieldMap<Definition> = Definition extends VerifiableDefinition
    ? typeof VERIFICATION_FIELDS
    : {};

/** Objects people vouch for until a time, and flag as outdated. */
const verifiableTrait: TraitBehavior<VerifiableDefinition> = {
    key: "verifiable",
    storages: ["durable"],
    options: (definition) => definition.verifiable,
    fields: () => VERIFICATION_FIELDS,
    columns: () => ({}),
    constraints: () => [],
    methods: (options) => ({
        verify: Verifiable.verify(options.by),
        unverify: Verifiable.unverify(options.by),
        flag: Verifiable.flag(options.flag),
    }),
};

/** Let people vouch for objects until a time, and flag them as outdated. */
export const verifiable = callableTrait("verifiable", verifiableTrait);

/** The methods between an unverified, a verified and a flagged object. */
export const Verifiable = {
    /** The fields recording the verification and the flag. */
    fields: VERIFICATION_FIELDS,

    /** Read where an object stands at a time, a verification still running at an unknown time. */
    state(row: VerificationRow, now: number | undefined): VerificationState {
        // flagged as outdated
        if (row.flaggedBy !== null) {
            return "flagged";
        }
        // never verified, or unverified since
        else if (row.verifiedBy === null) {
            return "unverified";
        }
        // past its time
        else if (now !== undefined && row.verifiedUntil !== null && row.verifiedUntil <= now) {
            return "expired";
        }
        // verified until a later time or for good
        else {
            return "verified";
        }
    },

    /** Declare verifying an object as the caller until a time, clearing its flag. */
    verify<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Verify`,
                success: t`${argument("objects")} verified`,
                failure: t`Could not verify ${argument("objects")}`,
                icon: "badge-check",
                permission,
                input: VERIFY_INPUT,
                inverse: "unverify",
                isPredicted: true,
            })
            .replace(async (call) => {
                // refuse a time already past
                const until = call.input.until ?? null;
                if (until !== null && until <= call.now) {
                    throw ObjectError.of(
                        "VERIFICATION_INVALID",
                        `verification time '${String(until)}' is invalid: it must be in the future`,
                    );
                }

                return await call.update({
                    verifiedBy: call.caller.subject,
                    verifiedUntil: until,
                    flaggedBy: null,
                });
            });
    },

    /** Declare removing an object's verification. */
    unverify<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Unverify`,
                success: t`Verification of ${argument("objects")} removed`,
                failure: t`Could not remove the verification of ${argument("objects")}`,
                icon: "badge-x",
                permission,
                where: { verifiedBy: { isNotNull: true } },
                isPredicted: true,
            })
            .replace(async (call) => await call.update({ verifiedBy: null, verifiedUntil: null }));
    },

    /** Declare flagging an object as outdated as the caller, which ends its verification. */
    flag<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Flag as outdated`,
                success: t`${argument("objects")} flagged as outdated`,
                failure: t`Could not flag ${argument("objects")} as outdated`,
                icon: "flag",
                permission,
                isPredicted: true,
            })
            .replace(
                async (call) =>
                    await call.update({
                        verifiedBy: null,
                        verifiedUntil: null,
                        flaggedBy: call.caller.subject,
                    }),
            );
    },
};
