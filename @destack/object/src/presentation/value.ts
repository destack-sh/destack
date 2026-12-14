import { ObjectReference } from "@destack/sync";
import { type JsonObject, JsonValue, PlainDate, present, schema } from "@destack/schema";
import {
    type Field,
    type FieldType,
    StateMachine,
    type StateStage,
    TimeUnit,
} from "../field/field.ts";
import { type Localization, Message, type NumberFormat } from "@destack/locale";
import type { ObjectType } from "../object/object.ts";
import { Choice } from "./choice.ts";
import { TextSpan } from "../sequence/mark.ts";
import { TextList } from "../field/list.ts";
import { EventTime } from "@destack/event";

/** A field's value with what it means for drawing it, by its field's type. */
export type ObjectValue =
    | { readonly kind: "absent" }
    | { readonly kind: "text"; readonly value: string }
    | {
          readonly kind: "number";
          readonly value: number;
          /** How people read it, as a plain number when absent. */
          readonly format: NumberFormat | undefined;
      }
    | { readonly kind: "boolean"; readonly value: boolean }
    | {
          readonly kind: "time";
          /** The instant, in Unix milliseconds. */
          readonly value: number;
          /** How precise it is: a record's to the minute, an event's to the millisecond. */
          readonly precision: "minute" | "millisecond";
      }
    | { readonly kind: "date"; readonly value: PlainDate }
    | {
          readonly kind: "duration";
          /** The length, in milliseconds. */
          readonly value: number;
      }
    | (Choice & { readonly kind: "choice"; readonly value: string | number })
    | (Choice & { readonly kind: "state"; readonly value: string; readonly stage: StateStage })
    | { readonly kind: "reference"; readonly value: ObjectReference }
    | { readonly kind: "subject"; readonly value: ObjectReference }
    | { readonly kind: "texts"; readonly value: TextList }
    | { readonly kind: "json"; readonly value: JsonValue };

/** The kind of value each field type stores, besides absence. */
const KINDS: Readonly<Record<FieldType, Exclude<ObjectValue["kind"], "absent">>> = {
    string: "text",
    text: "text",
    bigint: "text",
    fractionalIndex: "text",
    integer: "number",
    number: "number",
    rollup: "number",
    boolean: "boolean",
    time: "time",
    date: "date",
    duration: "duration",
    enum: "choice",
    state: "state",
    reference: "reference",
    binary: "json",
    json: "json",
    message: "text",
    subject: "subject",
    type: "json",
    file: "json",
    blob: "json",
    blobs: "json",
    blobMap: "json",
    position: "json",
    struct: "json",
    variant: "json",
};

/** A field's value with what it means for drawing it. */
export const ObjectValue = {
    /** Read a row's stored value by its field's name or path, as `properties.size`. */
    at(row: JsonObject, name: string): JsonValue | undefined {
        return name
            .split(".")
            .reduce<JsonValue | undefined>(
                (value, key) =>
                    value !== undefined && JsonValue.isObject(value) ? value[key] : undefined,
                row,
            );
    },

    /** Read a field's or a property's stored value in a locale, refusing what it cannot store. */
    of(
        type: ObjectType,
        name: string,
        value: JsonValue | undefined,
        localization: Localization,
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectValue {
        // read absence, an event's time, a record's time, then a column by its JSON type
        const field = type.field(name, properties);
        if (value === undefined || value === null) {
            return { kind: "absent" };
        }
        // read an event's time in microseconds as an instant to the millisecond
        else if (type.storage === "events" && name === "time") {
            const time = schema.number().parse(value);

            return { kind: "time", value: EventTime.milliseconds(time), precision: "millisecond" };
        }
        // read a record's time, such as when it was created, as a time
        else if (field === undefined && type.isRecordTime(name)) {
            return { kind: "time", value: schema.number().parse(value), precision: "minute" };
        }
        // read a text column as text
        else if (field === undefined && typeof value === "string") {
            return { kind: "text", value };
        }
        // read a number column as a number
        else if (field === undefined && typeof value === "number") {
            return { kind: "number", value, format: undefined };
        }
        // read any other column as JSON
        else if (field === undefined) {
            return { kind: "json", value };
        }

        // read the value by its field's kind
        const kind =
            field.choices !== undefined && field.type === "integer" ? "choice" : KINDS[field.type];
        const machine = field.machine;
        if (kind === "number") {
            return { kind, value: schema.number().parse(value), format: field.format };
        } else if (kind === "time") {
            return { kind, value: schema.number().parse(value), precision: "minute" };
        } else if (kind === "date") {
            return { kind, value: PlainDate.parse(value) };
        } else if (kind === "duration") {
            const count = schema.number().parse(value);

            return { kind, value: TimeUnit.milliseconds(count, present(field.unit, "the unit")) };
        } else if (kind === "boolean") {
            return { kind, value: schema.boolean().parse(value) };
        } else if (kind === "state" && machine !== undefined) {
            const state = schema.string().parse(value);
            const stage = StateMachine.stage(machine, state);

            return { ...field.choice(state, localization), kind, value: state, stage };
        } else if (kind === "reference" || kind === "subject") {
            return { kind, value: ObjectReference.parse(value) };
        } else if (kind === "choice") {
            const chosen = schema.union([schema.string(), schema.number()]).parse(value);

            return { ...field.choice(chosen, localization), kind, value: chosen };
        } else if (kind === "text" && field.type === "message") {
            return { kind: "text", value: localization.render(Message.parse(value)) };
        } else if (kind === "text" && field.type === "text") {
            const spans = schema.array(TextSpan).parse(value);
            const lines = present(field.textSchema, `the text field '${name}'`).split(spans);

            return {
                kind: "text",
                value: lines.map((line) => TextSpan.plain(line.spans)).join("\n"),
            };
        } else if (kind === "text") {
            return { kind: "text", value: schema.string().parse(value) };
        } else if (field.source.builder === "json" && field.source.arguments[0] === TextList) {
            return { kind: "texts", value: TextList.parse(value) };
        }

        return { kind: "json", value };
    },
};
