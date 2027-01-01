import { Condition, type JsonCondition } from "@destack/db";
import type { PackageId } from "@destack/package";
import { canonicalize, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import type { GrantPermission } from "../grant/permission.ts";
import { PackagePermission, PRESENT, Permission, PermissionReference } from "./permission.ts";
import { OWN_OBJECT } from "./principal.ts";

/** A scope relative to a delegator's context: its space, account, universe, or a user's home. */
export const PermissionScope = schema.enum(["space", "account", "universe", "home"]);
/** A scope relative to a delegator's context. */
export type PermissionScope = schema.Infer<typeof PermissionScope>;

/** The wildcard for every permission the delegator has. */
export const WILDCARD = "*";

/** The placeholders a grant condition may read. */
export const GRANT_PLACEHOLDERS = ["installation", "package"] as const;

/** A permission on the objects that meet a condition. */
export const ConditionalPermission = schema
    .object({
        /** The permission. */
        permission: Permission,
        /** The condition. */
        where: Condition.schema,
    })
    .strict();
/** A permission on the objects that meet a condition. */
export type ConditionalPermission = schema.Infer<typeof ConditionalPermission>;

/** The permissions that read a type's objects: its list method's and its get method's. */
export const READING_PERMISSIONS = ["list", "read"] as const;

/** A permission a set requests: one type's, with or without a condition, a package's or PRESENT. */
type SetPermission = Permission | ConditionalPermission | PackagePermission | typeof PRESENT;

/** The permissions a set asks for in one scope: a list, or the wildcard. */
const ScopePermissions = schema.union([
    schema.array(
        schema.union([
            Permission,
            ConditionalPermission,
            PackagePermission,
            schema.literal(PRESENT),
        ]),
    ),
    schema.literal(WILDCARD),
]);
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
                    : permissions.map((entry) => ({
                          within,
                          permission: PermissionSet.bind(entry, scope, context),
                      })),
            );
        });
    },

    /** Read a set's entries of one permission, with every condition, in each scope asking it. */
    only(set: PermissionSet, permission: PermissionReference): PermissionSet {
        // match an entry of the permission or of its package, PRESENT never
        const keys = new Set([
            PermissionSet.key(permission),
            PermissionSet.key({ packageId: permission.packageId }),
        ]);
        const isAsked = (each: SetPermission) =>
            each !== PRESENT && keys.has(PermissionSet.key(PermissionSet.permission(each)));

        return Object.fromEntries(
            PermissionScope.options.flatMap((scope) => {
                // read the scope's entries of the permission, none of a wildcard
                const listed = set[scope] ?? [];
                const entries = (listed === WILDCARD ? [] : listed).filter(isAsked);

                return entries.length === 0 ? [] : [[scope, entries]];
            }),
        );
    },

    /** Leave out each type's PRESENT whose whole read and list are asked too, as they give it. */
    simplify<Entry extends SetPermission>(entries: readonly Entry[]): Entry[] {
        const asked = new Set(entries.map((each) => PermissionSet.key(each)));

        return entries.filter((each) => {
            // pass PRESENT on every type
            if (each === PRESENT) {
                return true;
            }
            const permission = PermissionSet.permission(each);

            return (
                !("type" in permission) ||
                permission.name !== PRESENT ||
                !READING_PERMISSIONS.every((name) =>
                    asked.has(PermissionReference.key({ ...permission, name })),
                )
            );
        });
    },

    /** Read a set entry's key, including its condition. */
    key(entry: SetPermission): string {
        // key PRESENT
        if (entry === PRESENT) {
            return `${WILDCARD}.${PRESENT}`;
        }
        const permission = PermissionSet.permission(entry);
        const key =
            "type" in permission
                ? PermissionReference.key(permission)
                : `${permission.packageId}.${WILDCARD}`;

        return "where" in entry ? `${key} ${canonicalize(entry.where)}` : key;
    },

    /** Read a set entry's permission. */
    permission(
        entry: Permission | ConditionalPermission | PackagePermission,
    ): Permission | PackagePermission {
        return "where" in entry ? entry.permission : entry;
    },

    /** Bind an entry's placeholders to the context. */
    bind(entry: SetPermission, scope: string, context: GrantContext): GrantPermission {
        // refuse every permission of another package
        if (
            entry !== PRESENT &&
            "packageId" in entry &&
            !("type" in entry) &&
            entry.packageId !== context.package
        ) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `permission '${PermissionSet.key(entry)}' is invalid: must be of package '${context.package}'`,
            );
        }
        // grant a permission without a condition
        else if (entry === PRESENT || !("where" in entry)) {
            return { permission: entry, scope };
        }

        // bind placeholders to the installation and package
        const where: JsonCondition = Condition.bind(entry.where, (name) => {
            const isKnown = GRANT_PLACEHOLDERS.some((known) => known === name);
            if (!isKnown) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `placeholder '${name}' is invalid: must be 'installation' or 'package'`,
                );
            }

            return name === "installation" ? context.installation : context.package;
        });

        return { permission: entry.permission, scope, where };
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
    /** The installation the set is granted to. */
    readonly installation: string;
    /** The installation's package. */
    readonly package: PackageId;
}

/** What a space grants an installation at install, as lists. */
const spaceSet = schema
    .object({
        /** The permissions in the space. */
        space: schema.array(Permission).exactOptional(),
        /** The permissions in the account of the space. */
        account: schema.array(Permission).exactOptional(),
        /** The permissions on the universe's objects. */
        universe: schema.array(Permission).exactOptional(),
    })
    .strict();
/** What a package or capability asks for. */
const grantDeclaration = schema
    .object({
        /** What it asks to act as itself. */
        space: spaceSet.exactOptional(),
        /** What it asks to act for each person. */
        user: permissionSetSchema.exactOptional(),
    })
    .strict();
/** What a package may be granted by each delegator, and how declarations of it combine. */
export const GrantDeclaration = Object.assign(grantDeclaration, {
    /** Combine declarations into one asking for each permission once, per delegator and scope. */
    merge(declarations: readonly GrantDeclaration[]): GrantDeclaration {
        // take the delegators and scopes any declaration names
        const delegators = ["space", "user"] as const;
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

    /** Read what the space approves for a package. */
    approval(declaration: GrantDeclaration, packageId: string): GrantDeclaration {
        // find the permissions on the package's own objects and on what refers to them
        const isOwn = (each: Permission | ConditionalPermission | PackagePermission) =>
            PermissionSet.permission(each).packageId === packageId ||
            ("where" in each && canonicalize(each.where) === canonicalize(OWN_OBJECT));

        // simplify what it asks of each scope
        const asked = Object.fromEntries(
            Object.entries(declaration.space ?? {}).map(([scope, each]) => [
                scope,
                PermissionSet.simplify(each),
            ]),
        );

        // take the person permissions on everything else
        const granted = (set: PermissionSet | undefined): PermissionSet =>
            set?.space === undefined
                ? {}
                : {
                      space:
                          set.space === WILDCARD
                              ? WILDCARD
                              : PermissionSet.simplify(
                                    set.space.filter((each) => each === PRESENT || !isOwn(each)),
                                ),
                  };

        return GrantDeclaration.merge([{ space: asked }, { user: granted(declaration.user) }]);
    },
});
/** What a package may be granted, by delegator. */
export type GrantDeclaration = schema.Infer<typeof grantDeclaration>;
