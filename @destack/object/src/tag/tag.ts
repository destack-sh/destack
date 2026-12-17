import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { archivable, authored, nested, presentable, searchable } from "../trait/index.ts";

/** The longest tag name, as long as a short phrase such as Waiting on Ines. */
const NAME_LENGTH = 100;

/** A label people put on objects of any type in a space, such as Q4 launch. */
export const tag = defineObject(
    {
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "tag", other: "tags" })}`,
        scope: [principal.space],
        fields: {
            /** The tag's name. */
            name: field
                .string(schema.string().min(1).max(NAME_LENGTH))
                .labeled(t.context("label")`name`),
        },
        constraints: {
            once: { kind: "index", on: ["scope", "name"], unique: true },
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            authored({ by: "write" }),
            presentable({ icon: true, color: true }),
            nested({ in: "self", optional: true, add: "write" }),
            searchable({ text: ["name"], sort: ["name"] }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New tag` }),
        update: method.update(),
    }),
).implement({
    methods: {
        create: {
            handle: (call, next) => {
                // store the hue its id picks when the caller picks no color
                const color = call.input.color ?? Hue.of(call.id);

                return next(call.with({ input: { ...call.input, color } }));
            },
        },
    },
});
