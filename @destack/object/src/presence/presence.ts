import { intersection, principal, relation, through } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { schema } from "@destack/schema";
import { nested } from "../trait/nested.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";

/** What a present principal does, typing being editing with keystrokes now. */
export const PRESENCE_STATES = ["viewing", "editing", "typing", "idle"] as const;

/** The most bytes of a place: about 20 selected objects' references at 150 bytes each. */
export const PLACE_BYTES = 4096;

/** The values of a principal's place others see, by place key. */
export const PresencePlace = schema.record(schema.string(), schema.json());
/** The values of a principal's place others see, by place key. */
export type PresencePlace = schema.Infer<typeof PresencePlace>;

/** The presence of one party of a writer on an object, stored in memory. */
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
            /** The party of the writer that is on the object, such as one tab of a browser. */
            party: field.string().default(""),
            /** What the principal does. */
            status: field.enum(PRESENCE_STATES),
            /** The values of the principal's place others see, such as their pointer. */
            place: field.json(PresencePlace).default({}),
        },
        constraints: {
            writer: {
                kind: "unique",
                on: ["parent", "principal", "writerId", "party"],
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
            onConflict: { key: "writer", update: ["status", "place"] },
        }),
    }),
).implement({
    methods: {
        create: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
        update: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
        set: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
    },
});

/** Refuse a place past its bytes, returning the call unchanged. */
function requirePlace<Call>(call: Call, place: unknown): Call {
    const bytes = new TextEncoder().encode(JSON.stringify(place ?? null)).length;
    if (bytes > PLACE_BYTES) {
        throw ObjectError.of(
            "PRESENCE_INVALID",
            `presence place is invalid: must take at most ${PLACE_BYTES} bytes`,
        );
    }

    return call;
}
