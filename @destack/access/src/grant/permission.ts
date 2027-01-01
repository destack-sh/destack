import { Condition } from "@destack/db";
import { PackageId } from "@destack/package";
import { canonicalize, Instant, schema } from "@destack/schema";
import { AuthenticationAssurance } from "../context/elevation.ts";
import { WILDCARD } from "../declare/grant.ts";
import {
    PackagePermission,
    PRESENT,
    PERMISSION_MODES,
    PermissionReference,
} from "../declare/permission.ts";

/** The schema of a grant permission: a permission or the wildcard, with what narrows it. */
const grantPermissionSchema = schema
    .object({
        /** One type's permission, everything of a package, PRESENT, or the wildcard. */
        permission: schema.union([
            PermissionReference,
            PackagePermission,
            schema.literal(PRESENT),
            schema.literal(WILDCARD),
        ]),
        /** The scope the permission applies in, absent for every scope of the delegator. */
        scope: schema.string().min(1).exactOptional(),
        /** The one object the permission applies to, absent for every object of the scope. */
        objectId: schema.string().min(1).exactOptional(),
        /** The one method the permission is used through, absent for every method. */
        method: schema.string().min(1).exactOptional(),
        /** Whether it holds at once, the default, or once its delegator approves a request. */
        mode: schema.enum(PERMISSION_MODES).exactOptional(),
        /** The package the objects are of, absent for every package. */
        packageId: PackageId.exactOptional(),
        /** When the permission lapses. */
        until: Instant.exactOptional(),
        /** How the delegator authenticated when granting it. */
        assurance: AuthenticationAssurance.exactOptional(),
        /** The condition the objects meet, absent for all objects. */
        where: Condition.schema.exactOptional(),
    })
    .strict();
/** A permission a grant gives, in the shape of an RFC 9396 authorization detail. */
export type GrantPermission = schema.Infer<typeof grantPermissionSchema>;

/** A grant permission as an access decides with it, those of a package listed by type. */
export interface AccessPermission extends Omit<GrantPermission, "permission" | "packageId"> {
    /** One type's permission, PRESENT, or the wildcard. */
    readonly permission: PermissionReference | typeof PRESENT | typeof WILDCARD;
    /** The package, which the type and the condition of a resolved permission replace. */
    readonly packageId?: never;
}

/** A grant permission: its schema and the objects and methods it allows. */
export const GrantPermission = {
    /** The schema of a grant permission. */
    schema: grantPermissionSchema,

    /** Write a permission as people read it: the wildcard, `*.describe` or `type.name`. */
    name(permission: GrantPermission["permission"]): string {
        // write the wildcard
        if (permission === WILDCARD) {
            return WILDCARD;
        }
        // write PRESENT
        else if (permission === PRESENT) {
            return `${WILDCARD}.${PRESENT}`;
        }
        // write everything of a package
        else if (!("type" in permission)) {
            return `${permission.packageId}.${WILDCARD}`;
        }
        // write one type's permission
        else {
            return `${permission.type}.${permission.name}`;
        }
    },

    /** Report whether a granted permission implies another. */
    implies(
        granted: AccessPermission["permission"],
        other: AccessPermission["permission"],
    ): boolean {
        // give everything by the wildcard
        if (granted === WILDCARD || other === WILDCARD) {
            return granted === WILDCARD;
        }
        // give PRESENT and each type's describe
        else if (granted === PRESENT) {
            return other === PRESENT || other.name === PRESENT;
        }
        // give one type's permission
        else {
            return (
                other !== PRESENT &&
                PermissionReference.key(granted) === PermissionReference.key(other)
            );
        }
    },

    /** Report whether grant permissions allow a permission on an object, all when absent. */
    allows(
        permission: PermissionReference,
        object: GrantObject,
        permissions: readonly AccessPermission[] | undefined,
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

    /** Drop the entries lapsed at a time. */
    live(entries: readonly GrantPermission[], now: number): GrantPermission[] {
        return entries.filter((entry) => entry.until === undefined || entry.until > now);
    },

    /** Read an entry's condition as canonical JSON. */
    condition(entry: GrantPermission): string | undefined {
        return entry.where === undefined ? undefined : canonicalize(entry.where);
    },

    /** Report whether an object meets an entry's condition. */
    meets(entry: GrantPermission, object: GrantObject): boolean {
        return entry.where === undefined || object.matches(entry.where);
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

    /** Narrow entries to a bound, with each entry's own sign-in assurance. */
    within(
        entries: readonly GrantPermission[],
        bound: readonly GrantPermission[],
    ): GrantPermission[] {
        return entries.flatMap((entry) =>
            bound.flatMap((other) => {
                // take what both give, with the entry's assurance
                const { assurance: _, ...limit } = other;
                const proven =
                    entry.assurance === undefined
                        ? limit
                        : { ...limit, assurance: entry.assurance };
                const both = GrantPermission.narrow(entry, proven);

                return both === undefined ? [] : [both];
            }),
        );
    },

    /** Read what an entry selects: a permission or the wildcard, and the package of the objects. */
    selection({ permission, packageId }: GrantPermission): {
        readonly permission: AccessPermission["permission"];
        readonly packageId: PackageId | undefined;
    } {
        return typeof permission === "string" || "type" in permission
            ? { permission, packageId }
            : { permission: WILDCARD, packageId: permission.packageId };
    },

    /** Take what two entries both give, or undefined when disjoint. */
    narrow(entry: GrantPermission, other: GrantPermission): GrantPermission | undefined {
        // take the narrower permission
        const selection = GrantPermission.selection(entry);
        const otherSelection = GrantPermission.selection(other);
        const permission = GrantPermission.implies(selection.permission, otherSelection.permission)
            ? otherSelection.permission
            : GrantPermission.implies(otherSelection.permission, selection.permission)
              ? selection.permission
              : undefined;

        // give nothing for two disjoint entries
        if (
            permission === undefined ||
            !GrantPermission.overlaps(selection.packageId, otherSelection.packageId) ||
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
        const packageId = selection.packageId ?? otherSelection.packageId;
        const isOnApproval =
            GrantPermission.isOnApproval(entry) || GrantPermission.isOnApproval(other);
        const assurance =
            entry.assurance === undefined || other.assurance === undefined
                ? undefined
                : {
                      level: Math.min(entry.assurance.level, other.assurance.level),
                      authenticatedAt: Math.min(
                          entry.assurance.authenticatedAt,
                          other.assurance.authenticatedAt,
                      ),
                  };
        const until =
            entry.until === undefined || other.until === undefined
                ? (entry.until ?? other.until)
                : Math.min(entry.until, other.until);

        // intersect both conditions
        const where =
            entry.where === undefined || other.where === undefined
                ? (entry.where ?? other.where)
                : { AND: [entry.where, other.where] };

        return {
            ...(packageId === undefined
                ? { permission }
                : permission === WILDCARD
                  ? { permission: { packageId } }
                  : { permission, packageId }),
            ...(scope === undefined ? {} : { scope }),
            ...(objectId === undefined ? {} : { objectId }),
            ...(method === undefined ? {} : { method }),
            ...(isOnApproval ? { mode: "approval" as const } : {}),
            ...(until === undefined ? {} : { until }),
            ...(assurance === undefined ? {} : { assurance }),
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
        // contain the other's permission
        const selection = GrantPermission.selection(entry);
        const otherSelection = GrantPermission.selection(other);
        const isContained = GrantPermission.implies(
            selection.permission,
            otherSelection.permission,
        );

        return (
            isContained &&
            GrantPermission.spans(entry.scope, other.scope) &&
            GrantPermission.spans(entry.objectId, other.objectId) &&
            GrantPermission.spans(entry.method, other.method) &&
            GrantPermission.spans(selection.packageId, otherSelection.packageId) &&
            GrantPermission.spans(
                GrantPermission.condition(entry),
                GrantPermission.condition(other),
            ) &&
            (!GrantPermission.isOnApproval(entry) || GrantPermission.isOnApproval(other)) &&
            (entry.until === undefined ||
                (other.until !== undefined && entry.until >= other.until)) &&
            (other.assurance === undefined ||
                (entry.assurance !== undefined &&
                    entry.assurance.level >= other.assurance.level &&
                    entry.assurance.authenticatedAt >= other.assurance.authenticatedAt))
        );
    },

    /** List the entries on a type in a scope, wildcards among them. */
    of(
        type: Pick<PermissionReference, "packageId" | "type">,
        scope: string,
        permissions: readonly AccessPermission[] | undefined,
    ): AccessPermission[] {
        return (permissions ?? []).filter(
            (entry) =>
                (entry.permission === WILDCARD ||
                    (entry.permission !== PRESENT &&
                        entry.permission.packageId === type.packageId &&
                        entry.permission.type === type.type)) &&
                GrantPermission.overlaps(entry.scope, scope),
        );
    },

    /** Report whether grant permissions allow a method of a type in a scope. */
    allowsMethod(
        type: Pick<PermissionReference, "packageId" | "type">,
        scope: string,
        method: string,
        permissions: readonly AccessPermission[] | undefined,
    ): boolean {
        // allow every method of a type when no entry binds methods, else the bound and unbound ones
        const entries = GrantPermission.of(type, scope, permissions);

        return (
            entries.every((entry) => entry.method === undefined) ||
            entries.some((entry) => GrantPermission.overlaps(entry.method, method))
        );
    },

    /** Report whether grant permissions give a permission on an object once approved. */
    allowsOnApproval(
        permission: PermissionReference,
        object: GrantObject,
        permissions: readonly AccessPermission[] | undefined,
    ): boolean {
        return (permissions ?? []).some(
            (entry) =>
                GrantPermission.isOnApproval(entry) &&
                GrantPermission.covers(entry, permission, object.scope) &&
                GrantPermission.overlaps(entry.objectId, object.id) &&
                GrantPermission.meets(entry, object),
        );
    },

    /** Report whether an entry waits for its delegator's approval. */
    isOnApproval(entry: GrantPermission): boolean {
        return entry.mode === "approval";
    },

    /** Report whether an entry gives a permission in a scope at once, without approval. */
    gives(entry: AccessPermission, permission: PermissionReference, scope: string): boolean {
        return (
            !GrantPermission.isOnApproval(entry) && GrantPermission.covers(entry, permission, scope)
        );
    },

    /** Report whether an entry has a permission in a scope, whatever its mode. */
    covers(entry: AccessPermission, permission: PermissionReference, scope: string): boolean {
        return (
            GrantPermission.implies(entry.permission, permission) &&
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
    /** Decide a condition on the object's row. */
    readonly matches: (where: Condition) => boolean;
}
