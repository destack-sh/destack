import type { FilterOptions, FilterWords, JsonCondition } from "@destack/db";
import type { JsonValue } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import type { ActionInput } from "../declare/input.ts";
import type { ValueType } from "../presentation/value.ts";
import { Comparison } from "./comparison.ts";

/** The words for types of objects, such as `package:task`. */
const TYPE_WORDS: FilterWords = {
    read: (word) => {
        const end = word.lastIndexOf(":");
        const type = { packageId: word.slice(0, Math.max(end, 0)), type: word.slice(end + 1) };

        return ObjectTypeReference.safeParse(type).data;
    },
    write: (condition) => {
        const type = ObjectTypeReference.safeParse(condition).data;

        return type === undefined ? undefined : ObjectTypeReference.key(type);
    },
};

/** A field people filter objects by: what they compare it with, and how. */
export class FilterField {
    /** What people compare the field with: its name, label and kind of value. */
    readonly input: ActionInput;
    /** How it compares, the first the default. */
    readonly comparisons: readonly Comparison[];

    /** Create a filter, comparing as its kind of value does unless told otherwise. */
    constructor(
        input: ActionInput,
        comparisons: readonly Comparison[] = Comparison.of(input.type),
    ) {
        this.input = input;
        this.comparisons = comparisons;
    }

    /** Find how the text of a filter writes some fields. */
    static options(
        inputs: readonly { readonly name: string; readonly type: ValueType }[],
    ): Required<Pick<FilterOptions, "references" | "words" | "comparisons" | "texts">> {
        return {
            references: new Set(
                inputs.flatMap(({ name, type }) => (type.kind === "object" ? [name] : [])),
            ),
            words: new Map(
                inputs.flatMap(({ name, type }) =>
                    type.kind === "object" && type.types === "any"
                        ? [[name, TYPE_WORDS] as const]
                        : [],
                ),
            ),
            comparisons: new Map(
                inputs.map(({ name, type }) => [name, Comparison.named(type)] as const),
            ),
            texts: new Set(
                inputs.flatMap(({ name, type }) =>
                    type.kind === "text" && type.form !== "identifier" ? [name] : [],
                ),
            ),
        };
    }

    /** Write the condition matching some values by the default comparison, absent for none. */
    where(values: readonly JsonValue[]): JsonCondition | undefined {
        const [comparison] = this.comparisons;
        const written = comparison?.write(values);

        return written === undefined ? undefined : { [this.input.name]: written };
    }
}
