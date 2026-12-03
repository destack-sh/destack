import type { JsonCondition } from "@destack/db";
import type { JsonValue } from "@destack/schema";
import type { ActionInput } from "../declare/input.ts";
import { Comparison } from "./comparison.ts";

/** A field people filter objects by: what they compare it with, and how. */
export class ObjectFilter {
    /** What people compare the field with: its name, label and kind of value. */
    readonly input: ActionInput;
    /** How it compares, the first the default. */
    readonly comparisons: readonly Comparison[];

    /** Create a filter, comparing as its kind of value does unless told otherwise. */
    constructor(
        input: ActionInput,
        comparisons: readonly Comparison[] = Comparison.of(input.value),
    ) {
        this.input = input;
        this.comparisons = comparisons;
    }

    /** Write the condition matching some values by the default comparison, absent for none. */
    where(values: readonly JsonValue[]): JsonCondition | undefined {
        const [comparison] = this.comparisons;
        const written = comparison?.write(values);

        return written === undefined ? undefined : { [this.input.name]: written };
    }
}
