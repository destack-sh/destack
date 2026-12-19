import { space } from "@destack/account/object";
import { relation } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { WORDS } from "./words.ts";

/** A greeting its owner asks to speak. */
export const greeting = defineObject(
    {
        name: "greeting",
        plural: "greetings",
        title: t`${plural(argument("count"), { one: "greeting", other: "greetings" })}`,
        scope: space,
        fields: {
            /** The principal who created the greeting. */
            owner: field.subject().caller(),
        },
        access: {
            permissions: { read: relation("owner"), manage: relation("owner") },
            reserved: ["read", "manage"],
        },
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: [] }),
        say: method.mutation({
            title: t`Say`,
            permission: "read",
            input: schema.object({}),
            output: schema.string(),
        }),
    }),
);

/** The greetings, whose words run in the viewer's sandbox. */
export const greetings = greeting.implement({
    methods: {
        say: async () => WORDS,
    },
});
