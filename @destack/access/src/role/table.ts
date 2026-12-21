import {
    defineTable,
    identifier,
    index,
    integer,
    text,
    textEnum,
    unique,
    uniqueIndex,
} from "@destack/db";
import { PERMISSION_MODES } from "../declare/permission.ts";
import { schema } from "@destack/schema";
import { nameCheck } from "../declare/expression.ts";
import { Manager } from "../manager/manager.ts";

/** The one owner role, bound in each scope to its owners: every permission but reserved ones. */
export const OWNER_ROLE = {
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000001"),
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    ...Manager.values(null),
    scope: "universe",
    name: "owner",
    description: "Every permission in the scope it is bound in except reserved ones",
} as const;

/** The role reading what it is given on. */
export const VIEWER_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000002"),
    name: "viewer",
    description: "Views what it is given on",
} as const;

/** The viewer role that also comments. */
export const COMMENTER_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000003"),
    name: "commenter",
    description: "Views and comments on what it is given on",
} as const;

/** The commenter role that also edits. */
export const EDITOR_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000004"),
    name: "editor",
    description: "Views, comments on and edits what it is given on",
} as const;

/** The verbs of the types that take the share roles, lowest first. */
export const SHARE_PERMISSIONS = ["read", "comment", "write", "share", "manage"] as const;

/** A verb of the types that take the share roles. */
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

/** The permissions each predefined share role below owner gives. */
const SHARE_VERBS: {
    readonly [Role in (typeof SHARE_ROLES)[number]["name"]]: readonly SharePermission[];
} = {
    viewer: ["read"],
    commenter: ["read", "comment"],
    editor: ["read", "comment", "write"],
} as const;

/** The predefined share roles below owner, lowest first. */
export const SHARE_ROLES = [VIEWER_ROLE, COMMENTER_ROLE, EDITOR_ROLE] as const;

/** The roles every database predefines, owner first. */
export const PREDEFINED_ROLES = [OWNER_ROLE, ...SHARE_ROLES] as const;

/** A role every database predefines. */
export type PredefinedRole = (typeof PREDEFINED_ROLES)[number];

/** A named set of permissions defined within a scope. */
export const accessRole = defineTable(
    "role",
    {
        /** The immutable role identifier. */
        id: identifier("id", "role").primaryKey(),
        /** Creation time in UTC epoch milliseconds. */
        createdAt: integer("created_at").notNull(),
        /** Last modification time in UTC epoch milliseconds. */
        updatedAt: integer("updated_at").notNull(),
        /** The revision that conditional updates compare against. */
        revision: integer("revision").notNull().default(1),
        ...Manager.columns(),
        /** The scope defining the role, routing its changes. */
        scope: text("scope").notNull(),
        /** The name, unique within the scope. */
        name: text("name").notNull(),
        /** The purpose shown when granting the role. */
        description: text("description").notNull(),
    },
    {
        log: { retention: "history" },
        constraints: (role) => [
            ...Manager.constraints("role", role),
            unique("role_scope_name").on(role.scope, role.name),
        ],
        predefined: [...PREDEFINED_ROLES],
    },
);

/** The wildcard permissions of the predefined share roles, identical in every database. */
const SHARE_ROLE_PERMISSIONS = SHARE_ROLES.flatMap((role, position) =>
    SHARE_VERBS[role.name].map((name, offset) => ({
        id: schema
            .identifier("role-permission")
            .parse(
                `role-permission-00000000-0000-7000-8000-${String(position * 16 + offset + 1).padStart(12, "0")}`,
            ),
        roleId: role.id,
        scope: role.scope,
        packageId: null,
        type: null,
        name,
        mode: "allowed" as const,
    })),
);

/** One permission a role grants wherever it is bound. */
export const accessRolePermission = defineTable(
    "role_permission",
    {
        /** The permission identifier. */
        id: identifier("id", "role-permission").primaryKey(),
        /** The role containing the permission. */
        roleId: identifier("role_id", "role")
            .notNull()
            .references(() => accessRole.id, { onDelete: "cascade" }),
        /** The scope defining the role, routing its changes. */
        scope: text("scope").notNull(),
        /** The package declaring the permission, every package when null. */
        packageId: identifier("package_id", "package"),
        /** The declared object type, every type of the package when null. */
        type: text("type"),
        /** The permission name within the object type. */
        name: text("name").notNull(),
        /** How each use runs: at once, or once the scope's managers approve it. */
        mode: textEnum("mode", PERMISSION_MODES).notNull().default("allowed"),
    },
    {
        log: { retention: "history" },
        predefined: SHARE_ROLE_PERMISSIONS,
        constraints: (permission) => [
            uniqueIndex("role_permission_name")
                .on(permission.roleId, permission.packageId, permission.type, permission.name)
                .nullsNotDistinct(),
            index("role_permission_scope").on(permission.scope),
            index("role_permission_reference").on(
                permission.packageId,
                permission.type,
                permission.name,
            ),
            nameCheck("role_permission_type", "type"),
            nameCheck("role_permission_name", "name"),
        ],
    },
);
