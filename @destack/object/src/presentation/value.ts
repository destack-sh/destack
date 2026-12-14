import { type Localization, Message } from "@destack/locale";
import { type JsonObject, JsonValue, schema, toJsonSchema } from "@destack/schema";
import { FieldChoice } from "../field/choice.ts";
import { StateMachine, type StateStage } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import type { NumberInput } from "../declare/number.ts";
import type { ObjectType } from "../object/object.ts";
import { TextSpan } from "../sequence/mark.ts";
import type { TextSchema } from "../sequence/schema.ts";
import { Choice } from "./choice.ts";

/** What a value is: its kind, and what reading, drawing and taking one need. */
export type ValueType =
    | { readonly kind: "text"; readonly form: "plain" }
    | { readonly kind: "text"; readonly form: "spans"; readonly schema: TextSchema }
    | { readonly kind: "message" }
    | { readonly kind: "boolean" }
    | { readonly kind: "date" }
    | { readonly kind: "person" }
    | (NumberInput & { readonly kind: "number" })
    | {
          readonly kind: "time";
          /** The unit the value counts in. */
          readonly unit: TimeUnit;
          /** How precise it is: a record's to the minute, an event's to the millisecond. */
          readonly precision: "minute" | "millisecond";
      }
    | {
          readonly kind: "duration";
          /** The unit the value counts in. */
          readonly unit: TimeUnit;
      }
    | {
          readonly kind: "choice";
          /** The values it takes, with how each looks. */
          readonly choices: readonly FieldChoice[];
          /** The state machine whose states the choices are, none for a plain choice. */
          readonly machine: StateMachine | undefined;
      }
    | {
          readonly kind: "object";
          /** The types the objects are of, any type for a reference that names none. */
          readonly types: readonly ObjectType[] | "any";
      }
    | {
          readonly kind: "json";
          /** The JSON Schema the value meets, whose name, such as a color's, picks its input. */
          readonly schema: JsonObject;
      };

/** What a value is, and how its stored form reads. */
export const ValueType = {
    /** Any JSON value, the type of a field or column of no schema of its own. */
    any: {
        kind: "json",
        schema: JsonValue.object(toJsonSchema(schema.json())),
    } as const satisfies ValueType,

    /** Read a text or a message as plain text: spans line by line, a message in a locale. */
    text(
        type: Extract<ValueType, { readonly kind: "text" | "message" }>,
        value: JsonValue,
        localization: Localization,
    ): string {
        // render a message, join a text's lines, and take plain text as it is
        if (type.kind === "message") {
            return localization.render(Message.parse(value));
        } else if (type.form === "spans") {
            const lines = type.schema.split(schema.array(TextSpan).parse(value));

            return lines.map((line) => TextSpan.plain(line.spans)).join("\n");
        }

        return schema.string().parse(value);
    },

    /** Read a time in whole milliseconds, or a duration in milliseconds. */
    milliseconds(
        type: Extract<ValueType, { readonly kind: "time" | "duration" }>,
        value: JsonValue,
    ): number {
        const milliseconds = TimeUnit.milliseconds(schema.number().parse(value), type.unit);

        return type.kind === "time" ? Math.floor(milliseconds) : milliseconds;
    },

    /** Read a choice as it looks in a locale, titled as stored where it is listed no more. */
    choice(
        type: Extract<ValueType, { readonly kind: "choice" }>,
        value: JsonValue,
        localization: Localization,
    ): Choice {
        const chosen = schema.union([schema.string(), schema.number()]).parse(value);
        const listed = type.choices.find((each) => each.value === chosen);

        return Choice.of(listed ?? { value: chosen }, localization);
    },

    /** Read the stage of a state, none for a plain choice. */
    stage(
        type: Extract<ValueType, { readonly kind: "choice" }>,
        value: JsonValue,
    ): StateStage | undefined {
        return type.machine === undefined
            ? undefined
            : StateMachine.stage(type.machine, schema.string().parse(value));
    },
};
