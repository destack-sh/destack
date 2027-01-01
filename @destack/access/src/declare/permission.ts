import { schema } from "@destack/schema";
import { PackageId } from "@destack/package";
import { AccessName, type ObjectReference, type Subject } from "@destack/sync";

/** When a granted permission holds: at once, or once its delegator approves a request. */
export const PERMISSION_MODES = ["allowed", "approval"] as const;

/** How a granted permission's uses run. */
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** A stable reference to a declared permission, independent of a package version. */
const permissionReference = schema.object({
    /** The package that declares the permission. */
    packageId: PackageId,
    /** The declaration-local object type name. */
    type: AccessName,
    /** The permission name within that object type. */
    name: AccessName,
});
/** A stable reference to a declared permission, independent of a package version. */
export type PermissionReference = schema.Infer<typeof permissionReference>;

/** The permission to see and find each readable object by its presentation, on every type. */
export const PRESENT = "present";

/** The wildcard for every permission the delegator has. */
export const WILDCARD = "*";

/** Every permission on the objects of a package, but those to give others access. */
export const PackagePermission = schema
    .object({
        /** The package. */
        packageId: PackageId,
    })
    .strict();
/** Every permission on the objects of a package, but those to give others access. */
export type PackagePermission = schema.Infer<typeof PackagePermission>;

/** What a refusal names: a stored object, a new one, or a type's objects in a scope. */
export type RefusedTarget =
    | Pick<ObjectReference, "type" | "scope" | "id">
    | {
          /** The type's name. */
          readonly type: string;
          /** The type's plural, naming its objects in a scope. */
          readonly plural: string;
          /** The scope the call acts in. */
          readonly scope: string;
          /** A new object a creation writes, or the objects a scoped call acts on. */
          readonly state: "new" | "scope";
      };

/** A permission of an object type, and its key. */
export const PermissionReference = Object.assign(permissionReference, {
    /** Write the refusal of a caller without a permission on an object, a new one, or a scope's. */
    forbidden(
        permission: Pick<PermissionReference, "type" | "name">,
        object: RefusedTarget,
        caller: Pick<Subject, "type" | "scope" | "id"> | undefined,
    ): string {
        // name the permission, the caller and the object, quoting each value
        const denied = `${permission.type}.${permission.name}`;
        const who =
            caller === undefined
                ? "an anonymous caller"
                : `${caller.type} '${caller.scope}/${caller.id}'`;
        const on =
            "id" in object
                ? `${object.type} '${object.scope}/${object.id}'`
                : object.state === "new"
                  ? `a new ${object.type} in '${object.scope}'`
                  : `${object.plural} in '${object.scope}'`;

        return `permission '${denied}' is forbidden: ${who} cannot ${permission.name} ${on}`;
    },

    /** Describe a refusal for its data: the permission, and where it was refused. */
    denial(permission: PermissionReference, object: RefusedTarget): Denial {
        return {
            permission: {
                packageId: permission.packageId,
                type: permission.type,
                name: permission.name,
            },
            scope: object.scope,
            objectId: "id" in object ? object.id : null,
        };
    },

    /** Read the object a refusal says exists but the caller cannot read, absent for another. */
    unreadable(refusal: {
        /** The failure's stable cause. */
        readonly reason?: string | undefined;
        /** The failure's data. */
        readonly data?: unknown;
    }): ObjectReference | undefined {
        // leave out other failures, and refusals of another permission or on a scope
        const denial = Denial.safeParse(refusal.data).data;
        if (
            refusal.reason !== "PERMISSION_DENIED" ||
            denial === undefined ||
            denial.objectId === null ||
            denial.permission.name !== "read"
        ) {
            return undefined;
        }
        const { permission, scope, objectId } = denial;

        return { packageId: permission.packageId, type: permission.type, scope, id: objectId };
    },

    /** Key a permission without collisions. */
    key(permission: Pick<PermissionReference, "packageId" | "type" | "name">): string {
        return `${permission.packageId}:${permission.type}:${permission.name}`;
    },
});

/** A permission a policy declares, branded by `Policy.permission`'s parse. */
export const Permission = permissionReference.brand<"permission">();

/** A permission of a policy, produced by `Policy.permission`. */
export type Permission = schema.Infer<typeof Permission>;

/** A refusal's data: the permission, and the scope and object it was refused on. */
export const Denial = schema.object({
    /** The refused permission. */
    permission: permissionReference,
    /** The scope of the call. */
    scope: schema.string(),
    /** The object of the call, null for a new object or a call on the scope. */
    objectId: schema.string().nullable(),
});
/** A refusal's data. */
export type Denial = schema.Infer<typeof Denial>;
