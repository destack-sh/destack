import * as access from "@destack/access";
import {
    accessRole,
    accessRolePermission,
    Role,
    RoleDeclaration,
    RoleRequest,
} from "@destack/access";
import { Empty } from "../method/procedure.ts";
import { JsonValue, present, schema } from "@destack/schema";
import { defineMethod } from "../method/method.ts";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { Layout } from "../presentation/layout.ts";
import { Orderable, orderable, presentable, propagated } from "../trait/index.ts";
import { ObjectPolicy } from "../object/access.ts";
import type { MethodCall } from "../method/call.ts";
import { type Select } from "@destack/db";
import { argument, plural, t } from "@destack/locale";

/** A role a declaration applies, with the declaration managing it. */
const ManagedRole = RoleDeclaration.extend({
    /** The stack declaration managing the role and its bindings. */
    manager: access.Manager.schema,
});

/** The permissions the roles of a scope grant, changed through their role. */
export const rolePermission = defineObject(
    {
        name: "role-permission",
        plural: "role-permissions",
        title: t`${plural(argument("count"), { one: "permission", other: "permissions" })}`,
        mapping: ObjectPolicy.readMapping(accessRolePermission),
        access: {
            represents: access.rolePermission,
            permissions: access.rolePermission.definition.permissions,
        },
    },
    (method: MethodBuilder<typeof accessRolePermission>) => ({ list: method.list() }),
);

/** The roles of a scope, over the access role table. */
export const role = defineObject(
    {
        name: "role",
        plural: "roles",
        title: t`${plural(argument("count"), { one: "role", other: "roles" })}`,
        description: t`Everyone with a role gets its permissions.`,
        icon: "shield",
        mapping: ObjectPolicy.readMapping(accessRole),
        fields: {
            /** The name, unique within the scope. */
            name: field.string().labeled(t.context("label")`name`),
            /** What the role is for. */
            description: field.string().labeled(t.context("label")`description`),
        },
        traits: [
            presentable({
                title: "name",
                titles: {
                    [Role.OWNER.id]: t.context("title")`Owner`,
                    [Role.EDITOR.id]: t.context("title")`Editor`,
                    [Role.COMMENTER.id]: t.context("title")`Commenter`,
                    [Role.VIEWER.id]: t.context("title")`Viewer`,
                },
                subtitle: "description",
                icon: true,
                color: true,
                properties: [],
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`Roles`,
                        icon: "shield",
                        orderBy: { position: "asc" },
                        display: { kind: "table" },
                        fields: ["description"],
                    }),
                ],
            }),
            orderable({}),
            propagated({}),
        ],
        access: {
            represents: access.role,
            attributes: access.role.definition.attributes,
            permissions: access.role.definition.permissions,
        },
    },
    (method: MethodBuilder<typeof accessRole>) => ({
        list: method.list(),
        get: defineMethod<{
            kind: "custom";
            permission: "read";
            input: typeof Empty;
            output: typeof access.Role.schema;
            mutates: false;
            target: "object";
            table: typeof accessRole;
        }>({
            title: t.context("action")`Get`,
            kind: "custom",
            permission: "read",
            input: Empty,
            output: access.Role.schema,
            mutates: false,
            target: "object",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "GET", path: "/{id}" },
                input: schemas.target,
                output: access.Role.schema,
            }),
            handler: async (context) => {
                // read the role with the permissions it grants
                const { transaction } = context;
                const { id, scope, name, description, revision } = context.target;
                const permissions = await Role.permissions(transaction, id);

                return { id, scope, name, description, permissions, revision };
            },
        }),
        create: method
            .create({
                title: t.context("action")`New role`,
                fields: ["name", "description", "icon", "color"],
                input: schema.object({ permissions: RoleRequest.shape.permissions.default([]) }),
                isPredicted: false,
            })
            .replace(async (call) => {
                // create the role through the access role API
                const { name, description = "", permissions } = call.input;
                const place = JsonValue.object(call.input);
                const position = await Orderable.at(
                    call.object,
                    { scope: call.scope },
                    place,
                    call,
                );
                const created = await Role.create(
                    await ObjectPolicy.scopeObject(call),
                    {
                        name,
                        description,
                        permissions,
                        ...Role.appearance(call.input),
                        position,
                    },
                    call.authorization,
                );

                return readRole(call, created.id);
            }),
        update: method
            .update({
                fields: ["name", "description", "icon", "color"],
                input: schema.object({
                    permissions: RoleRequest.shape.permissions.exactOptional(),
                }),
                isPredicted: false,
            })
            .replace(async (call) => {
                // change the given values at the loaded revision
                const { name, description, permissions } = call.input;
                await Role.update(
                    await ObjectPolicy.scopeObject(call),
                    call.target.id,
                    {
                        ...(name === undefined ? {} : { name }),
                        ...(description === undefined ? {} : { description }),
                        ...(permissions === undefined ? {} : { permissions }),
                        ...Role.appearance(call.input),
                        revision: call.target.revision,
                    },
                    call.authorization,
                );

                return readRole(call, call.target.id);
            }),
        declare: defineMethod<{
            kind: "custom";
            permission: "write";
            input: typeof ManagedRole;
            output: typeof Empty;
            mutates: true;
            target: "scope";
            table: typeof accessRole;
        }>({
            title: t.context("action")`Declare`,
            kind: "custom",
            permission: "write",
            input: ManagedRole,
            output: Empty,
            mutates: true,
            target: "scope",
            result: "value",
            isPredicted: false,
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/declare" },
                input: schemas.scope.extend({ ...schemas.replay, ...ManagedRole.shape }),
                output: Empty,
            }),
            handler: async (context) => {
                // declare the role
                const { manager, ...declaration } = ManagedRole.parse(context.input);
                await Role.declare(
                    await ObjectPolicy.scopeObject(context),
                    declaration,
                    context.authorization.applying(manager),
                );

                return {};
            },
        }),
        delete: method.delete({ isPredicted: false }).replace(async (call) => {
            // delete the unbound role at the loaded revision
            await Role.delete(
                await ObjectPolicy.scopeObject(call),
                call.target.id,
                call.target.revision,
                call.authorization,
            );

            return {};
        }),
    }),
);

/** Read one role row as a method's result. */
async function readRole(
    call: MethodCall,
    id: Select<typeof accessRole>["id"],
): Promise<Select<typeof accessRole>> {
    return present(
        await call.transaction.read(accessRole).findFirst({ where: { id } }),
        `role ${id}`,
    );
}
