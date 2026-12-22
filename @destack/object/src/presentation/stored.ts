import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { JsonValue, MergePatch } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { authored, orderable } from "../trait/index.ts";
import { Layout, LayoutName } from "./layout.ts";

/** A layout people saved in a space, replacing the declared layout of its name. */
export const layout = defineObject(
    {
        name: "layout",
        plural: "layouts",
        title: t`${plural(argument("count"), { one: "layout", other: "layouts" })}`,
        scope: [principal.space],
        fields: {
            /** The type whose objects the layout shows. */
            of: field.type().immutable().hidden(),
            /** The layout's name, which a declared layout of the same name yields to. */
            name: field.string(LayoutName).immutable().hidden(),
            /** The layout's title, as people read it. */
            title: field.message().labeled(t.context("label")`title`),
            /** What the layout shows and how, as a declared layout of the same name writes it. */
            layout: field.json(Layout.stored),
        },
        constraints: {
            name: { kind: "index", on: ["scope", "of", "name"], unique: true },
        },
        access: {
            permissions: {
                read: through("scope", "read"),
                write: through("scope", "write"),
            },
        },
        traits: [orderable({ within: "of", move: "write" }), authored({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
).implement({
    methods: {
        // refuse a board grouping by no field, which the stored field cannot express
        create: { handle: (call, next) => next(grouped(call.input, call)) },
        update: {
            handle: (call, next) => {
                // check the stored layout as the update patches it
                const { target, input } = call;
                const patched = MergePatch.apply(
                    JsonValue.of(target.layout),
                    JsonValue.of(input.layout ?? {}),
                );

                return next(grouped({ name: target.name, layout: patched }, call));
            },
        },
    },
});

/** Refuse a saved layout whose board groups by no field, returning the call unchanged. */
function grouped<Call>(
    saved: { readonly name?: unknown; readonly layout?: unknown },
    call: Call,
): Call {
    Layout.requireGrouped(String(saved.name), Layout.stored.parse(saved.layout));

    return call;
}
