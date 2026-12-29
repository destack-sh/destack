import type { IconName } from "@destack/icon";
import type { Message } from "@destack/locale";
import { type JsonObject, JsonValue, nth, schema } from "@destack/schema";
import type { ChoiceDefinition, FieldChoice } from "../field/choice.ts";
import { Template } from "../declare/template.ts";

/** The kind a variant's value gives. */
const PresetKind = schema.looseObject({ kind: schema.string() });
/** The kind of a variant, as a condition matches it. */
type PresetKind = { readonly kind: string };

/** One choice of a preset: how it looks, and the values it sets. */
export interface PresetChoice<Values = JsonObject> extends Pick<
    ChoiceDefinition,
    "title" | "icon"
> {
    /** The value of each field, a variant with its kind. */
    readonly values: Values;
}

/** A choice that sets several fields at once, such as the size of a frame. */
export interface PresetDefinition<Values = JsonObject> {
    /** The preset's name as people read it. */
    readonly label: Message;
    /** The icon beside its name. */
    readonly icon?: IconName;
    /** The choices by name, each with values for the same fields. */
    readonly choices: Readonly<Record<string, PresetChoice<Values>>>;
}

/** A preset of an object type, which its objects store by the values alone. */
export class Preset {
    /** The preset's name. */
    readonly name: string;
    /** The definition. */
    readonly definition: PresetDefinition;
    /** The fields it sets. */
    readonly fields: readonly string[];
    /** The kind of each variant it sets, by field. */
    readonly kinds: Readonly<Record<string, PresetKind>>;

    /** Create a preset, refusing choices for different fields or kinds. */
    constructor(name: string, definition: PresetDefinition) {
        // read the fields and kinds of each choice
        const choices = Object.values(definition.choices);
        const shapes = choices.map(({ values }) => ({
            fields: Object.keys(values).toSorted(),
            kinds: Preset.#kindsOf(values),
        }));
        const isAlike = shapes.every((shape) => JsonValue.equals(shape, shapes[0]));
        if (shapes.length === 0 || !isAlike) {
            throw new TypeError(
                `preset '${name}' is invalid: every choice must set the same fields and kinds`,
            );
        }

        // take the definition
        const { fields, kinds } = nth(shapes, 0);
        this.name = name;
        this.definition = definition;
        this.fields = fields;
        this.kinds = kinds;
    }

    /** The choices as an input lists them. */
    get choices(): readonly FieldChoice[] {
        return Object.entries(this.definition.choices).map(([value, { values: _, ...look }]) => ({
            value,
            ...look,
        }));
    }

    /** The template of an update, each field by the choice. */
    get template(): Template {
        const { choices } = this.definition;

        return new Template(
            Object.fromEntries(
                this.fields.map((field) => [
                    field,
                    {
                        placeholder: this.name,
                        choices: Object.fromEntries(
                            Object.entries(choices).map(([choice, { values }]) => [
                                choice,
                                values[field],
                            ]),
                        ),
                    },
                ]),
            ),
        );
    }

    /** Report whether an object has the kinds the preset sets. */
    fits(row: JsonObject): boolean {
        return Object.entries(this.kinds).every(([field, kind]) =>
            Preset.#includes(row[field], kind),
        );
    }

    /** Read the choice an object's values match, absent for other values. */
    choice(row: JsonObject): string | undefined {
        return Object.entries(this.definition.choices).find(([, { values }]) =>
            Preset.#includes(row, values),
        )?.[0];
    }

    /** Read the kind of each variant among some values. */
    static #kindsOf(values: JsonObject): Record<string, PresetKind> {
        return Object.fromEntries(
            Object.entries(values).flatMap(([field, value]) => {
                const kind = PresetKind.safeParse(value).data?.kind;

                return kind === undefined ? [] : [[field, { kind }]];
            }),
        );
    }

    /** Report whether a value has every member of another, or equals it. */
    static #includes(value: JsonValue | undefined, part: JsonValue | undefined): boolean {
        // compare member by member
        if (part !== undefined && JsonValue.isObject(part)) {
            return (
                value !== undefined &&
                JsonValue.isObject(value) &&
                Object.entries(part).every(([name, each]) => Preset.#includes(value[name], each))
            );
        }

        return JsonValue.equals(value, part);
    }
}
