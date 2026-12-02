import { space } from "@destack/account/object";
import { intersection, relation, through } from "@destack/access";
import { defineObject, field, TextSelection } from "@destack/object";
import { schema } from "@destack/schema";
import { nested } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** What a present principal does, typing being editing with keystrokes now. */
export const PRESENCE_STATES = ["viewing", "editing", "typing", "idle"] as const;

/** The most bytes of a principal's place outside text, 32 canvas cursors' coordinates in JSON. */
export const LOCATION_BYTES = 1024;

/** One writer's presence on an object, stored in memory. */
export const presence = defineObject(
    {
        name: "presence",
        plural: "presences",
        title: t`${plural(argument("count"), { one: "Presence", other: "Presences" })}`,
        scope: space,
        storage: "ephemeral",
        fields: {
            /** The principal. */
            principal: field.subject().caller(),
            /** What the principal does. */
            status: field.enum(PRESENCE_STATES),
            /** The principal's selection in the object's text. */
            selection: field.json(TextSelection).optional(),
            /** The principal's place outside text, such as a canvas cursor. */
            location: field.json(schema.json()).optional(),
        },
        constraints: {
            writer: {
                kind: "unique",
                on: ["parent", "principal", "writerId"],
            },
        },
        access: {
            permissions: {
                read: through("parent", "present"),
                write: intersection(relation("principal"), through("parent", "present")),
            },
        },
        traits: [nested({ in: "any", add: "present" })],
    },
    (method) => ({
        /** Show where the caller's writer is on the object. */
        create: method.create("write"),
        /** Move the writer's presence on the object. */
        update: method.update("write"),
        /** Leave the object. */
        delete: method.delete("write"),
        /** Show where the caller's writer is on the object, replacing what it showed before. */
        set: method.create("write", {
            onConflict: { key: "writer", update: ["status", "selection", "location"] },
        }),
    }),
);
