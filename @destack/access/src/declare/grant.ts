import { schema } from "@destack/schema";
import type { GrantPermission } from "../grant/permission.ts";
import { Permission } from "./policy.ts";

/** A scope relative to a delegator's context: its space, account, universe, or a user's home. */
export const PermissionScope = schema.enum(["space", "account", "universe", "home"]);
/** A scope relative to a delegator's context. */
export type PermissionScope = schema.Infer<typeof PermissionScope>;

/** The wildcard for every permission the delegator has. */
export const WILDCARD = "*";

/** The permissions a set asks for in one scope: a list, or the wildcard. */
const ScopePermissions = schema.union([schema.array(Permission), schema.literal(WILDCARD)]);
/** The permissions a set asks for in one scope. */
type ScopePermissions = schema.Infer<typeof ScopePermissions>;

/** The schema of a permission set: permissions by the scope they apply in. */
const permissionSetSchema = schema
    .object({
        /** The permissions in the partition the code runs in: its space, machine or device. */
        space: ScopePermissions.exactOptional(),
        /** The permissions in the account of that space. */
        account: ScopePermissions.exactOptional(),
        /** The permissions on the universe's objects, such as users and clients. */
        universe: schema.array(Permission).exactOptional(),
        /** The permissions in a user's home: their personal scope and their home space. */
        home: ScopePermissions.exactOptional(),
    })
    .strict();

/** Permissions by the scope they apply in, relative to the delegator's context. */
export const PermissionSet = Object.assign(permissionSetSchema, {
    /** Grant a set's permissions in the context's scopes, each with its scope in the set. */
    grant(set: PermissionSet, context: GrantContext): PermissionEntry[] {
        return PermissionScope.options.flatMap((within): PermissionEntry[] => {
            // grant the universe's permissions in every scope of the delegator
            if (within === "universe") {
                return (set.universe ?? []).map((permission) => ({
                    within,
                    permission: { permission },
                }));
            }

            // grant the set's permissions or wildcard in each scope of the context
            const named = context[within];
            const each = named === undefined ? [] : typeof named === "string" ? [named] : named;
            const permissions = set[within] ?? [];

            return each.flatMap((scope): PermissionEntry[] =>
                permissions === WILDCARD
                    ? [{ within, permission: { permission: WILDCARD, scope } }]
                    : permissions.map((permission) => ({
                          within,
                          permission: { permission, scope },
                      })),
            );
        });
    },
});
/** Permissions by the scope they apply in. */
export type PermissionSet = schema.Infer<typeof permissionSetSchema>;

/** A permission granted from a set, with the set's scope it came from. */
export interface PermissionEntry {
    /** The set's scope: the space, the person's home, the account, or the universe. */
    readonly within: PermissionScope;
    /** The permission, granted in a scope of the context. */
    readonly permission: GrantPermission;
}

/** The scopes of a delegator's context a permission set is granted in. */
export interface GrantContext {
    /** The space. */
    readonly space: string;
    /** The person's home scopes: their user and their home space. */
    readonly home: readonly string[];
    /** The space's account, absent when unknown. */
    readonly account: string | undefined;
}

/** What a space grants an installation at install, as lists. */
export const SpaceSet = schema
    .object({
        /** The permissions in the space. */
        space: schema.array(Permission).exactOptional(),
        /** The permissions in the account of the space. */
        account: schema.array(Permission).exactOptional(),
        /** The permissions on the universe's objects. */
        universe: schema.array(Permission).exactOptional(),
    })
    .strict();
/** What a space grants an installation at install. */
export type SpaceSet = schema.Infer<typeof SpaceSet>;

/** What a package or its capability may be granted by each delegator, at install or on use. */
const grantDeclaration = schema
    .object({
        /** What the installation's space grants it at install. */
        space: SpaceSet.exactOptional(),
        /** What each user grants it on use, as when they open its view or start its agent. */
        user: permissionSetSchema.exactOptional(),
        /** What each user grants it on a permission's first use (Chrome's optional permissions). */
        optional: permissionSetSchema.exactOptional(),
    })
    .strict();
/** What a package may be granted by each delegator, and how declarations of it combine. */
export const GrantDeclaration = Object.assign(grantDeclaration, {
    /** Combine declarations into one asking for each permission once, per delegator and scope. */
    merge(declarations: readonly GrantDeclaration[]): GrantDeclaration {
        // take the delegators and scopes any declaration names
        const delegators = ["space", "user", "optional"] as const;
        const scopes = ["space", "account", "universe", "home"] as const;
        const merged: Record<string, Record<string, ScopePermissions>> = {};
        for (const delegator of delegators) {
            for (const scope of scopes) {
                // read each declaration's permissions of the scope
                const lists = declarations.map((each) => {
                    const set: PermissionSet = each[delegator] ?? {};

                    return set[scope] ?? [];
                });
                const asked = lists.flatMap((list) => (list === WILDCARD ? [] : list));
                const unique = [
                    ...new Map(
                        asked.map((permission) => [JSON.stringify(permission), permission]),
                    ).values(),
                ];

                // ask for the wildcard once any declaration does
                if (lists.includes(WILDCARD)) {
                    merged[delegator] = { ...merged[delegator], [scope]: WILDCARD };
                }
                // else list each permission once, in the order first asked
                else if (unique.length > 0) {
                    merged[delegator] = { ...merged[delegator], [scope]: unique };
                }
            }
        }

        return grantDeclaration.parse(merged);
    },
});
/** What a package may be granted, by delegator. */
export type GrantDeclaration = schema.Infer<typeof GrantDeclaration>;
