import { defineInteraction, Reference } from "@destack/scenario";
import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";

/** A person by name, such as `alice`, `owner` or `member0`. */
export const Actor = schema.string().regex(/^[a-z][a-zA-Z0-9]*$/u);

/** A type and its method, such as `notebook.create`. */
const Method = schema.string().regex(/^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/u);

/** A call of an object's method, its input referring to bound outputs and people. */
export const CallStep = Object.assign(
    schema.object({
        /** Call a method: the type and method, such as `notebook.create`. */
        call: Method,
        /** The person calling, absent for the store's own calls, as its controllers make them. */
        as: Actor.exactOptional(),
        /** The input, `$name` a bound output's id or field and `@name` a person's principal. */
        input: schema.jsonObject(),
        /** The name its output binds to, in call order. */
        bind: schema
            .string()
            .regex(/^[a-z][a-zA-Z0-9]*$/u)
            .exactOptional(),
        /** What a client's call waits for: its prediction, else the home's confirmation. */
        until: schema.enum(["predicted", "confirmed"]).exactOptional(),
    }),
    {
        /** Read the type and method a call names. */
        target(method: string): {
            readonly type: string;
            readonly method: string;
        } {
            const [type, verb] = method.split(".");

            return {
                type: present(type, `the type ${method} names`),
                method: present(verb, `the method ${method} names`),
            };
        },

        /** Resolve a call's input: bound outputs to their ids or fields, people to principals. */
        input(
            input: JsonObject,
            bound: ReadonlyMap<string, readonly JsonValue[]>,
            principal: (person: string) => JsonValue,
        ): JsonObject {
            return schema.jsonObject().parse(Reference.bind(input, bound, principal));
        },

        /** Read a call's output to bind, with its object's whole reference. */
        output(object: Pick<ObjectType, "package" | "name">, answer: unknown): JsonValue {
            // keep an answer that is no object row, such as a grant's relationship
            const output = schema.json().parse(answer);
            const row = JsonValue.isObject(output) ? output : undefined;
            const id = row?.["id"];
            const scope = row?.["scope"];
            if (row === undefined || typeof id !== "string" || typeof scope !== "string") {
                return output;
            }

            // take the whole reference, which every object input takes
            const reference = ObjectReference.parse({
                packageId: object.package.id,
                type: object.name,
                scope,
                id,
            });

            return { ...row, reference };
        },
    },
);
/** A call of an object's method as a person. */
export type CallStep = schema.Infer<typeof CallStep>;

/** A query of a person's client: following a type's objects in its local replica. */
export const QueryStep = schema.object({
    /** Follow a type's objects, such as `notebook`. */
    query: schema.string().min(1),
    /** The person whose client follows. */
    as: Actor,
});
/** A query of a person's client. */
export type QueryStep = schema.Infer<typeof QueryStep>;

/** An observation of an object world: a total, the rows of a type, or a query method's answer. */
export const ObjectObservation = schema.union([
    schema.object({
        /** The number of objects of a type, such as `notebook`. */
        total: schema.string().min(1),
    }),
    schema.object({
        /** Read the rows of a type, such as `instance`, each as some fields' values. */
        rows: schema.string().min(1),
        /** The fields to read, dotted into JSON, such as `source.kind`. */
        fields: schema.array(schema.string().min(1)).min(1),
        /** The values the rows have, by field, every row when absent. */
        where: schema.jsonObject().exactOptional(),
    }),
    schema.object({
        /** Read a query method's answer: the type and method, such as `secret.read`. */
        answer: Method,
        /** The person calling. */
        as: Actor,
        /** The input, referring to bound outputs and people. */
        input: schema.jsonObject(),
    }),
]);
/** An observation of an object world. */
export type ObjectObservation = schema.Infer<typeof ObjectObservation>;

/** The interaction of object worlds: people calling the methods of the packages a store serves. */
export const objectInteraction = defineInteraction<
    CallStep,
    ObjectObservation,
    Record<never, never>
>({
    name: "object",
    step: CallStep,
    observation: ObjectObservation,
    globals: schema.object({}),
    runtime: "any",
});

/** A step of a person's client: a call it predicts and pushes, or a query of its local replica. */
export const ClientStep = schema.union([CallStep, QueryStep]);
/** A step of a person's client. */
export type ClientStep = schema.Infer<typeof ClientStep>;

/** The interaction of clients: people calling and reading objects through their own replicas. */
export const clientInteraction = defineInteraction<
    ClientStep,
    ObjectObservation,
    { readonly storage?: "memory" | "wasm" }
>({
    name: "client",
    step: ClientStep,
    observation: ObjectObservation,
    globals: schema.object({
        /** Where each client stores its replica database: in memory, or on disk via WASM SQLite. */
        storage: schema.enum(["memory", "wasm"]).exactOptional(),
    }),
    runtime: "any",
});
