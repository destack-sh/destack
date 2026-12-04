import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { orderable, recoverable } from "../trait/index.ts";
import { ObjectView, ObjectViewName } from "./view.ts";

/** A view people saved in a space: one type's objects, replacing the declared view of its name. */
export const objectView = defineObject(
    {
        name: "object-view",
        plural: "objectViews",
        title: t`${plural(argument("count"), { one: "View", other: "Views" })}`,
        scope: [principal.space],
        fields: {
            /** The type whose objects the view shows. */
            of: field.type().immutable(),
            /** The view's name, which a declared view of the same name yields to. */
            name: field.string(ObjectViewName).immutable(),
            /** What the view shows and how, as a declared view of the same name writes it. */
            view: field.json(ObjectView.stored),
        },
        constraints: {
            name: { kind: "index", on: ["scope", "of", "name"], unique: true },
        },
        access: {
            // let the space's readers read its views, and its writers save them
            permissions: {
                read: through("scope", "read"),
                create: through("scope", "write"),
                update: through("scope", "write"),
                delete: through("scope", "write"),
            },
        },
        traits: [
            orderable({ within: "of", move: "update" }),
            recoverable({ within: { days: 30 }, by: "delete" }),
        ],
    },
    (method) => ({
        create: method.create("create"),
        update: method.update("update"),
    }),
).implement({
    methods: {
        // refuse a board grouping by no field, which the stored field cannot express
        create: { handle: (call, next) => next(grouped(call.input, call)) },
        update: { handle: (call, next) => next(grouped({ ...call.target, ...call.input }, call)) },
    },
});

/** Refuse a saved view whose board groups by no field, returning the call unchanged. */
function grouped<Call>(
    saved: { readonly name?: unknown; readonly view?: unknown },
    call: Call,
): Call {
    ObjectView.requireGrouped(String(saved.name), ObjectView.stored.parse(saved.view));

    return call;
}
