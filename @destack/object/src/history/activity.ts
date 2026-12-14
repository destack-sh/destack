import { through } from "@destack/access";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import type { ObjectTable } from "../object/table.ts";
import { defineObject, type ObjectScope } from "../object/object.ts";
import { nested } from "../trait/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The fields of an activity: one caller's session of changes to an object. */
const activityFields = {
    /** The principal whose changes the session records. */
    caller: field.subject().caller(),
    /** When the session's first change committed, in UTC epoch milliseconds. */
    startedAt: field.time(),
    /** When its latest change committed, in UTC epoch milliseconds. */
    endedAt: field.time(),
    /** The log position before the session. */
    from: field.position(),
    /** The fields the session changed. */
    fields: field.json(schema.array(schema.string())),
    /** The methods the session ran, each once, in the order first run. */
    methods: field.json(schema.array(schema.string())),
    /** How many changes the session records. */
    changes: field.integer(),
};

/** The table of activities, nested under the objects whose changes they record. */
export type ActivityTable = ObjectTable<
    "activity",
    ObjectScope,
    typeof activityFields,
    { readonly nested: { readonly in: "any"; readonly add: "activity" } }
>;

/** The activities of a scope, one per caller's session of changes to an object. */
export const activity = defineObject({
    name: "activity",
    plural: "activities",
    title: t`${plural(argument("count"), { one: "Activity", other: "Activities" })}`,
    fields: activityFields,
    constraints: {
        session: {
            kind: "index",
            on: ["parent", "caller", "endedAt"],
        },
    },
    access: {
        permissions: { read: through("parent", "read") },
    },
    traits: [nested({ in: "any", add: "activity" })],
});
