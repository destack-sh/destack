import { Condition, type JsonCondition } from "@destack/db";
import { canonicalize, schema } from "@destack/schema";
import { WILDCARD } from "../declare/grant.ts";
import { PermissionReference } from "../declare/policy.ts";

/** How a grant permission's uses run: at once, or each once its delegator approves the call. */
export const GRANT_MODES = ["allowed", "approval"] as const;

/** How a grant permission's uses run. */
export type GrantMode = (typeof GRANT_MODES)[number];

/** The schema of a grant permission: a permission or the wildcard, with what narrows it. */
const grantPermissionSchema = schema
    .object({
        /** The permission, or the wildcard. */
        permission: schema.union([PermissionReference, schema.literal(WILDCARD)]),
        /** The scope the permission applies in, absent for every scope of the delegator. */
        scope: schema.string().min(1).exactOptional(),
        /** The one object the permission applies to, absent for every object of the scope. */
        objectId: schema.string().min(1).exactOptional(),
        /** The one method the permission is used through, absent for every method. */
        method: schema.string().min(1).exactOptional(),
        /** How each use runs: at once by default, or once its delegator approves the call. */
        mode: schema.enum(GRANT_MODES).exactOptional(),
        /** The condition the objects meet, absent for all objects. */
        where: Condition.schema.exactOptional(),
    })
    .strict();
/** A permission a grant gives, in the shape of an RFC 9396 authorization detail. */
export type GrantPermission = schema.Infer<typeof grantPermissionSchema>;

/** A grant permission: its schema and the objects and methods it allows. */
export const GrantPermission = {
    /** The schema of a grant permission. */
    schema: grantPermissionSchema,

    /** Report whether an entry gives a permission. */
    matches(entry: GrantPermission, permission: PermissionReference): boolean {
        return (
            entry.permission === WILDCARD ||
            PermissionReference.key(entry.permission) === PermissionReference.key(permission)
        );
    },

    /** Report whether grant permissions allow a permission on an object, all when absent. */
    allows(
        permission: PermissionReference,
        object: GrantObject,
        permissions: readonly GrantPermission[] | undefined,
    ): boolean {
        return (
            permissions === undefined ||
            permissions.some(
                (entry) =>
                    GrantPermission.gives(entry, permission, object.scope) &&
                    GrantPermission.overlaps(entry.objectId, object.id) &&
                    GrantPermission.meets(entry, object),
            )
        );
    },

    /** Read an entry's condition as canonical JSON. */
    condition(entry: GrantPermission): string | undefined {
        return entry.where === undefined ? undefined : canonicalize(entry.where);
    },

    /** Report whether an object meets an entry's condition. */
    meets(entry: GrantPermission, object: GrantObject): boolean {
        return (
            entry.where === undefined ||
            (object.matches !== undefined && object.matches(entry.where))
        );
    },

    /** List the objects grant permissions select for a permission in a scope, or all. */
    select(
        permission: PermissionReference,
        scope: string,
        permissions: readonly GrantPermission[] | undefined,
    ): readonly string[] | "every" {
        // select every object without grant permissions
        if (permissions === undefined) {
            return "every";
        }

        // collect the objects of the entries giving the permission in the scope
        const selected: string[] = [];
        for (const entry of permissions) {
            if (GrantPermission.gives(entry, permission, scope)) {
                if (entry.objectId === undefined) {
                    return "every";
                }
                selected.push(entry.objectId);
            }
        }

        return selected;
    },

    /** Intersect the permissions two grants give, absent when neither limits. */
    intersect(
        left: readonly GrantPermission[] | undefined,
        right: readonly GrantPermission[] | undefined,
    ): GrantPermission[] | undefined {
        // take the other side when one side gives everything
        if (left === undefined || right === undefined) {
            return left === undefined ? right?.slice() : left.slice();
        }

        // take each permission both give, in the narrower scope, object and method
        return left.flatMap((entry) =>
            right.flatMap((other) => {
                const both = GrantPermission.narrow(entry, other);

                return both === undefined ? [] : [both];
            }),
        );
    },

    /** Take what two entries both give, or undefined when disjoint. */
    narrow(entry: GrantPermission, other: GrantPermission): GrantPermission | undefined {
        // take the narrower permission
        const permission =
            entry.permission === WILDCARD
                ? other.permission
                : GrantPermission.matches(other, entry.permission)
                  ? entry.permission
                  : undefined;

        // give nothing for two disjoint entries
        if (
            permission === undefined ||
            !GrantPermission.overlaps(entry.scope, other.scope) ||
            !GrantPermission.overlaps(entry.objectId, other.objectId) ||
            !GrantPermission.overlaps(entry.method, other.method)
        ) {
            return undefined;
        }

        // take the narrower selection, and approval if either asks for it
        const scope = entry.scope ?? other.scope;
        const objectId = entry.objectId ?? other.objectId;
        const method = entry.method ?? other.method;
        const isOnApproval =
            GrantPermission.isOnApproval(entry) || GrantPermission.isOnApproval(other);

        // intersect both conditions
        const where =
            entry.where === undefined || other.where === undefined
                ? (entry.where ?? other.where)
                : { AND: [entry.where, other.where] };

        return {
            permission,
            ...(scope === undefined ? {} : { scope }),
            ...(objectId === undefined ? {} : { objectId }),
            ...(method === undefined ? {} : { method }),
            ...(isOnApproval ? { mode: "approval" as const } : {}),
            ...(where === undefined ? {} : { where }),
        };
    },

    /** Report whether given grant permissions include every wanted one, at least as wide. */
    includes(given: readonly GrantPermission[], wanted: readonly GrantPermission[]): boolean {
        return wanted.every((entry) =>
            given.some((other) => GrantPermission.contains(other, entry)),
        );
    },

    /** Merge wanted grant permissions into given ones, adding each the given do not include. */
    merge(
        given: readonly GrantPermission[],
        wanted: readonly GrantPermission[],
    ): GrantPermission[] {
        // add each wanted permission the given ones and the earlier added ones do not include
        const merged = [...given];
        for (const entry of wanted) {
            if (!merged.some((other) => GrantPermission.contains(other, entry))) {
                merged.push(entry);
            }
        }

        return merged;
    },

    /** Report whether an entry gives everything another does: the same or a wider selection. */
    contains(entry: GrantPermission, other: GrantPermission): boolean {
        // contain the other's permission: a wildcard only within a wildcard
        const isContained =
            other.permission === WILDCARD
                ? entry.permission === WILDCARD
                : GrantPermission.matches(entry, other.permission);

        return (
            isContained &&
            GrantPermission.spans(entry.scope, other.scope) &&
            GrantPermission.spans(entry.objectId, other.objectId) &&
            GrantPermission.spans(entry.method, other.method) &&
            GrantPermission.spans(
                GrantPermission.condition(entry),
                GrantPermission.condition(other),
            ) &&
            (!GrantPermission.isOnApproval(entry) || GrantPermission.isOnApproval(other))
        );
    },

    /** Report whether grant permissions allow a method of a type in a scope. */
    allowsMethod(
        type: Pick<PermissionReference, "packageId" | "type">,
        scope: string,
        method: string,
        permissions: readonly GrantPermission[] | undefined,
    ): boolean {
        // list the entries for the type in the scope, wildcards too
        const entries = (permissions ?? []).filter(
            (entry) =>
                (entry.permission === WILDCARD ||
                    (entry.permission.packageId === type.packageId &&
                        entry.permission.type === type.type)) &&
                GrantPermission.overlaps(entry.scope, scope),
        );

        // allow every method of a type when no entry binds methods, else the bound and unbound ones
        return (
            entries.every((entry) => entry.method === undefined) ||
            entries.some((entry) => GrantPermission.overlaps(entry.method, method))
        );
    },

    /** Report whether grant permissions give a permission on an object, each use once approved. */
    allowsOnApproval(
        permission: PermissionReference,
        object: GrantObject,
        permissions: readonly GrantPermission[] | undefined,
    ): boolean {
        return (permissions ?? []).some(
            (entry) =>
                GrantPermission.isOnApproval(entry) &&
                GrantPermission.covers(entry, permission, object.scope) &&
                GrantPermission.overlaps(entry.objectId, object.id) &&
                GrantPermission.meets(entry, object),
        );
    },

    /** Drop an entry's approval mode. */
    approved(entry: GrantPermission): GrantPermission {
        const { mode: _mode, ...given } = entry;

        return given;
    },

    /** Report whether an entry's uses each wait for its delegator's approval. */
    isOnApproval(entry: GrantPermission): boolean {
        return entry.mode === "approval";
    },

    /** Report whether an entry gives a permission in a scope at once, without approval. */
    gives(entry: GrantPermission, permission: PermissionReference, scope: string): boolean {
        return (
            !GrantPermission.isOnApproval(entry) && GrantPermission.covers(entry, permission, scope)
        );
    },

    /** Report whether an entry has a permission in a scope, whatever its mode. */
    covers(entry: GrantPermission, permission: PermissionReference, scope: string): boolean {
        return (
            GrantPermission.matches(entry, permission) &&
            GrantPermission.overlaps(entry.scope, scope)
        );
    },

    /** Report whether a selection spans another, an absent one selecting everything. */
    spans(selection: string | undefined, other: string | undefined): boolean {
        return selection === undefined || selection === other;
    },

    /** Report whether two selections overlap, an absent one selecting everything. */
    overlaps(left: string | undefined, right: string | undefined): boolean {
        return left === undefined || right === undefined || left === right;
    },
};

/** An object a grant is decided on. */
export interface GrantObject {
    /** The object's scope. */
    readonly scope: string;
    /** The object's id, absent for the whole scope. */
    readonly id?: string;
    /** Decide a condition on the object, absent for unknown attributes. */
    readonly matches?: (where: JsonCondition) => boolean;
}
