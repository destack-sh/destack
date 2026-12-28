import * as access from "@destack/access";
import { accessGrant, Grant } from "@destack/access";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { ObjectPolicy } from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";

/** The grants of a scope: what its principal lets delegates do for it. */
export const grant = defineObject(
    {
        name: "grant",
        plural: "grants",
        title: t`${plural(argument("count"), { one: "grant", other: "grants" })}`,
        mapping: ObjectPolicy.readMapping(accessGrant),
        access: {
            represents: access.grant,
            permissions: access.grant.definition.permissions,
            reserved: present(access.grant.definition.reserved, "the reserved grant permissions"),
        },
    },
    (method: MethodBuilder<typeof accessGrant>) => ({
        create: method
            .create({ fields: [], input: Grant.input, isPredicted: false })
            .replace(async (call) =>
                Grant.create(
                    await ObjectPolicy.scopeObject(call),
                    schema.identifier("grant").parse(call.id),
                    call.input,
                    call.authorization,
                ),
            ),
        merge: method
            .create({ fields: [], input: Grant.input, isPredicted: false })
            .replace(async (call) =>
                Grant.merge(
                    await ObjectPolicy.scopeObject(call),
                    schema.identifier("grant").parse(call.id),
                    call.input,
                    call.authorization,
                ),
            ),
        revoke: method
            .delete({
                permission: "revoke",
                isPredicted: false,
                title: t.context("action")`Remove access`,
            })
            .replace(async (call) => {
                // revoke the grant as its delegator
                await Grant.revoke(
                    await ObjectPolicy.scopeObject(call),
                    call.target.id,
                    call.authorization,
                );

                return {};
            }),
    }),
);
