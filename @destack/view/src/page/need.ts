import type { ObjectType } from "@destack/object";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import { present } from "@destack/schema";

/** A permission a person needs before a page offers something, on an object or on a new one. */
export interface PermissionNeed {
    /** The type of the object. */
    readonly type: ObjectTypeReference;
    /** The scope the object is in, or goes in. */
    readonly scope: string;
    /** The scope that decides on it: a scope itself for its own access, else the one it is in. */
    readonly governing: string;
    /** The object's identifier, null for a new object. */
    readonly id: string | null;
    /** The permission on it. */
    readonly permission: string;
}

/** A permission a person needs before a page offers something, on an object or on a new one. */
export const PermissionNeed = {
    /** Need a permission on an object, decided in its scope by default. */
    on(
        { packageId, type, scope, id }: ObjectReference,
        permission: string,
        governing: string = scope,
    ): PermissionNeed {
        return { type: { packageId, type }, scope, governing, id, permission };
    },

    /** Need what adding an object of a type under a parent takes. */
    under(parent: ObjectReference, object: ObjectType): PermissionNeed {
        const { add } = present(object.parent, `the parents of '${object.name}'`);

        return PermissionNeed.on(parent, add);
    },

    /** Need the permission of a type's creating method on a new object in a scope. */
    creating(object: ObjectType, method: string, scope: string): PermissionNeed {
        const { permission } = object.method(method);

        return { type: object.typeReference, scope, governing: scope, id: null, permission };
    },

    /** Report whether two lists have the same needs in order. */
    isSame(
        one: readonly PermissionNeed[] | undefined,
        other: readonly PermissionNeed[] | undefined,
    ): boolean {
        // compare those not known yet by themselves
        if (one === undefined || other === undefined) {
            return one === other;
        }

        return (
            one.length === other.length &&
            one.every((need, index) => {
                const { type, scope, governing, id, permission } = present(
                    other[index],
                    "the other need",
                );

                return (
                    need.type.packageId === type.packageId &&
                    need.type.type === type.type &&
                    need.scope === scope &&
                    need.governing === governing &&
                    need.id === id &&
                    need.permission === permission
                );
            })
        );
    },
};
