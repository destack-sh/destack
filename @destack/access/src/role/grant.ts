import { PermissionReference } from "../declare/permission.ts";
import { Role, type RolePermission } from "./role.ts";

/** What a role grants: all but reserved permissions, or those of it and its included roles. */
export interface RoleGrant {
    /** Whether the role is the owner role or includes it, granting all but reserved permissions. */
    readonly isOwner: boolean;
    /** The permissions the role and the roles it includes grant, at their approvals. */
    readonly permissions: readonly RolePermission[];
}

/** Role grants: each role's permissions with those of the roles it includes. */
export const RoleGrant = {
    /** Grant each role its permissions and its included roles', within its chain. */
    of(
        roles: readonly Pick<Role, "id" | "permissions">[],
        includes: readonly { readonly role: string; readonly included: string }[],
    ): Map<string, RoleGrant> {
        // index the defined roles and their inclusions
        const defined = new Map<string, (typeof roles)[number]>(
            roles.map((role) => [role.id, role]),
        );
        const included = new Map<string, string[]>();
        for (const entry of includes) {
            included.set(entry.role, [...(included.get(entry.role) ?? []), entry.included]);
        }

        // gather each role's permissions through its inclusions, each role once
        const grants = new Map<string, RoleGrant>();
        for (const role of roles) {
            const permissions = new Map<string, RolePermission>();
            const visited = new Set<string>();
            let isOwner = false;
            const pending: string[] = [role.id];
            for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
                // visit each defined role once
                const next = defined.get(id);
                if (next === undefined || visited.has(next.id)) {
                    continue;
                }
                visited.add(next.id);

                // take its permissions at their fewest approvals and follow its inclusions
                isOwner ||= next.id === Role.OWNER;
                for (const permission of next.permissions) {
                    const key = PermissionReference.key(permission);
                    const known = permissions.get(key);
                    if (
                        known === undefined ||
                        (permission.approvals ?? 0) < (known.approvals ?? 0)
                    ) {
                        permissions.set(key, permission);
                    }
                }
                pending.push(...(included.get(next.id) ?? []));
            }
            grants.set(role.id, { isOwner, permissions: [...permissions.values()] });
        }

        return grants;
    },
};
