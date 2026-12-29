import {
    defineTable,
    identifier,
    index,
    integer,
    json,
    text,
    textEnum,
    unique,
    uniqueIndex,
} from "@destack/db";
import { PERMISSION_MODES } from "../declare/permission.ts";
import { schema } from "@destack/schema";
import { nameCheck } from "../declare/expression.ts";
import { role } from "../declare/principal.ts";
import { Manager } from "../manager/manager.ts";

/** A role's icon: one of an icon set by its name, or an emoji of at most 15 UTF-16 units. */
export const RoleIcon = schema.union([
    schema.object({
        /** The icon's name in its set, such as `crown` or `app/tasks`. */
        icon: schema
            .string()
            .max(64)
            .regex(/^[a-z0-9]+([-/][a-z0-9]+)*$/u),
    }),
    schema.object({
        /** The emoji. */
        emoji: schema.emoji().max(15),
    }),
]);

/** The hue of a role's icon by its name, such as `yellow`. */
export const RoleColor = schema
    .string()
    .max(32)
    .regex(/^[a-z]+$/u);

/** The one owner role, bound in each scope to its owners: every permission but reserved ones. */
export const OWNER_ROLE = {
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000001"),
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    ...Manager.values(null),
    scope: "universe",
    name: "Owner",
    description: "Can do everything, including managing access",
    icon: { icon: "crown" },
    color: "yellow",
    position: "Zz",
} as const;

/** The role reading what it is given on. */
export const VIEWER_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000002"),
    name: "Viewer",
    description: "Can view",
    icon: { icon: "eye" },
    color: "gray",
    position: "b02",
} as const;

/** The viewer role that also comments. */
export const COMMENTER_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000003"),
    name: "Commenter",
    description: "Can view and comment",
    icon: { icon: "message-circle" },
    color: "green",
    position: "b01",
} as const;

/** The commenter role that also edits. */
export const EDITOR_ROLE = {
    ...OWNER_ROLE,
    id: schema.identifier("role").parse("role-00000000-0000-7000-8000-000000000004"),
    name: "Editor",
    description: "Can view, comment and edit",
    icon: { icon: "pencil" },
    color: "blue",
    position: "b00",
} as const;

/** The verbs of the types that take the share roles, lowest first. */
export const SHARE_PERMISSIONS = ["read", "comment", "write", "share", "manage"] as const;

/** A verb of the types that take the share roles. */
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];

/** The permissions each predefined share role below owner gives. */
const SHARE_VERBS: {
    readonly [Role in (typeof SHARE_ROLES)[number]["name"]]: readonly SharePermission[];
} = {
    Viewer: ["read"],
    Commenter: ["read", "comment"],
    Editor: ["read", "comment", "write"],
} as const;

/** The predefined share roles below owner, lowest first. */
export const SHARE_ROLES = [VIEWER_ROLE, COMMENTER_ROLE, EDITOR_ROLE] as const;

/** The roles every database predefines, owner first. */
export const PREDEFINED_ROLES = [OWNER_ROLE, ...SHARE_ROLES] as const;

/** The name of a predefined role. */
export type RoleName = (typeof PREDEFINED_ROLES)[number]["name"];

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
        description: text("description").notNull().default(""),
        /** The icon, as a glyph. */
        icon: json("icon", RoleIcon),
        /** The hue of its icon. */
        color: text("color").validate(RoleColor),
        /** The place among the scope's roles, for lists alone. */
        position: text("position").notNull().default("a0"),
    },
    {
        log: { retention: "history" },
        tags: role.tags,
        constraints: (columns) => [
            ...Manager.constraints("role", columns),
            unique("role_scope_name").on(columns.scope, columns.name),
        ],
        predefined: [...PREDEFINED_ROLES],
    },
);

/** The wildcard permissions of the predefined share roles, identical in every database. */
const SHARE_ROLE_PERMISSIONS = SHARE_ROLES.flatMap((share, position) =>
    SHARE_VERBS[share.name].map((name, offset) => ({
        id: schema
            .identifier("role-permission")
            .parse(
                `role-permission-00000000-0000-7000-8000-${String(position * 16 + offset + 1).padStart(12, "0")}`,
            ),
        roleId: share.id,
        scope: share.scope,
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
        /** Whether it holds at once, or once the scope's managers approve a request. */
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
