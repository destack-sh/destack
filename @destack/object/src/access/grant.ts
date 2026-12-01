import * as access from "@destack/access";
import { accessGrant, Grant } from "@destack/access";
import { type MethodBuilder } from "../method/builder.ts";
import { defineObject } from "../object/object.ts";
import { Execution } from "../method/execution.ts";
import { ObjectPolicy } from "../object/access.ts";
import { argument, plural, t } from "@destack/locale";

/** The grants of a scope: what its principal lets delegates do for it. */
export const grant = defineObject(
    {
        name: "grant",
        plural: "grants",
        title: t`${plural(argument("count"), { one: "Grant", other: "Grants" })}`,
        mapping: ObjectPolicy.readMapping(accessGrant),
        access: {
            represents: access.grant,
            permissions: access.grant.definition.permissions,
        },
    },
    (method: MethodBuilder<typeof accessGrant>) => ({
        create: Execution.handle(
            method.create("create", { fields: [], input: Grant.input, isPredicted: false }),
            async (call, execution) =>
                Grant.create(
                    await ObjectPolicy.scopeObject(call, execution),
                    call.input,
                    Execution.store(execution, call).authorization,
                ),
        ),
        revoke: Execution.handle(
            method.delete("revoke", { isPredicted: false }),
            async (call, execution) => {
                // revoke the grant as its delegator
                await Grant.revoke(
                    await ObjectPolicy.scopeObject(call, execution),
                    call.target.id,
                    Execution.store(execution, call).authorization,
                );

                return {};
            },
        ),
    }),
);
