import { intersection, principal, relation, through } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { TextSelection } from "../sequence/anchor.ts";
import { schema } from "@destack/schema";
import { nested } from "../trait/nested.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";

/** What a present principal does, typing being editing with keystrokes now. */
export const PRESENCE_STATES = ["viewing", "editing", "typing", "idle"] as const;

/** The most bytes of a principal's place outside text, 32 canvas cursors' coordinates in JSON. */
export const LOCATION_BYTES = 1024;

/** One writer's presence on an object, stored in memory. */
export const presence = defineObject(
    {
        name: "presence",
        plural: "presences",
        title: t`${plural(argument("count"), { one: "presence", other: "presences" })}`,
        scope: [principal.space],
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
                read: through("parent", "join"),
                write: intersection(relation("principal"), through("parent", "join")),
            },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "join" })],
    },
    (method) => ({
        /** Show where the caller's writer is on the object. */
        create: method.create(),
        /** Move the writer's presence on the object. */
        update: method.update(),
        /** Leave the object. */
        delete: method.delete(),
        /** Show where the caller's writer is on the object, replacing what it showed before. */
        set: method.create({
            onConflict: { key: "writer", update: ["status", "selection", "location"] },
        }),
    }),
).implement({
    methods: {
        create: { handle: (call, next) => next(requireLocation(call, call.input.location)) },
        update: { handle: (call, next) => next(requireLocation(call, call.input.location)) },
        set: { handle: (call, next) => next(requireLocation(call, call.input.location)) },
    },
});

/** Refuse a place outside text past its bytes, returning the call unchanged. */
function requireLocation<Call>(call: Call, location: unknown): Call {
    const bytes = new TextEncoder().encode(JSON.stringify(location ?? null)).length;
    if (bytes > LOCATION_BYTES) {
        throw ObjectError.of(
            "LOCATION_INVALID",
            `presence location is invalid: must take at most ${LOCATION_BYTES} bytes`,
        );
    }

    return call;
}
