import { principal, relation, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import type { SelectRecord } from "@destack/db";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";

/** The longest text of a status, in characters: a line beside a name. */
const TEXT_LENGTH = 80;

/** Whether a principal says the members of a space can reach them, as people set a status. */
export const availability = defineObject(
    {
        name: "availability",
        plural: "availabilities",
        title: t`${plural(argument("count"), { one: "status", other: "statuses" })}`,
        scope: [principal.space],
        fields: {
            /** The principal. */
            owner: field.subject().caller(),
            /** Whether others reach them now. */
            kind: field
                .enum({
                    available: {
                        title: t.context("option")`Available`,
                        icon: "fill/circle-check",
                        color: "green",
                    },
                    busy: {
                        title: t.context("option")`Do not disturb`,
                        icon: "fill/circle-minus",
                        color: "red",
                    },
                    away: { title: t.context("option")`Away`, icon: "fill/moon", color: "yellow" },
                })
                .labeled(t.context("label")`status`),
            /** What they do, in their own words, empty without any. */
            text: field
                .string(schema.string().max(TEXT_LENGTH))
                .default("")
                .labeled(t.context("label")`text`),
            /** When they are available again, never by itself without a time. */
            until: field
                .time()
                .optional()
                .labeled(t.context("label")`until`),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner"] },
        },
        access: {
            permissions: { read: through("scope", "read"), write: relation("owner") },
            reserved: ["write"],
        },
    },
    (method) => ({
        /** Set the caller's status in the space, replacing the one before. */
        set: method.create({
            title: t.context("action")`Set status`,
            onConflict: { key: "owner", update: ["kind", "text", "until"] },
        }),
        list: method.list(),
    }),
).implement({
    methods: {
        set: {
            // clear the earlier text and end where the new status has none
            handle: async (call, next) =>
                await next(call.with({ input: { text: "", until: null, ...call.input } })),
        },
    },
});
/** A stored availability. */
export type Availability = SelectRecord<typeof availability.table>;
