import { permission, principal, relation } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { orderable } from "../trait/orderable.ts";
import { presentable } from "../trait/presentable.ts";
import { published } from "../trait/published.ts";
import { argument, plural, t } from "@destack/locale";

/** A principal's star on any object, in their own order, published while its object is. */
export const favorite = defineObject(
    {
        name: "favorite",
        plural: "favorites",
        title: t`${plural(argument("count"), { one: "favorite", other: "favorites" })}`,
        scope: [principal.space],
        fields: {
            /** The principal. */
            owner: field.subject().caller(),
            /** The object starred, of any type and in any space. */
            object: field.reference().inverse("favorites"),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            permissions: { write: relation("owner"), list: permission("write") },
        },
        traits: [
            orderable({ within: "owner", move: "write" }),
            presentable({ title: "object" }),
            published({ to: "universe" }),
        ],
    },
    (method) => ({
        /** Star an object, once per principal. */
        create: method.create(),
        list: method.list(),
        delete: method.delete(),
    }),
).implement({
    methods: {
        create: {
            handle: async (call, next) => {
                // answer an existing star, or star the object
                const { object } = call.input;
                const [existing] = await call.read(call.object).findMany({
                    where: {
                        object: {
                            packageId: object.packageId,
                            type: object.type,
                            scope: object.scope,
                            id: object.id,
                        },
                        owner: { id: call.caller.subject.id },
                    },
                });

                return existing ?? next(call);
            },
        },
    },
});
