import type { Scalar } from "@destack/db";
import { type JsonValue, present } from "@destack/schema";
import type { ObjectAggregateGroup } from "../client/collection.ts";
import type { ObjectType } from "../object/object.ts";
import type { ValueType } from "./value.ts";
import type { ObjectGroup, Layout } from "./layout.ts";

/** The totals of a layout's groups and of all its objects, each by its name in its totals. */
export class ObjectTotals {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The layout the totals are of. */
    readonly layout: Layout;
    /** The measured groups at each depth: the whole layout's first, then by one more field each. */
    readonly levels: readonly (readonly ObjectAggregateGroup[])[];

    /** Create the totals of a layout from its measured groups at each depth. */
    constructor(
        object: ObjectType,
        layout: Layout,
        levels: readonly (readonly ObjectAggregateGroup[])[],
    ) {
        this.object = object;
        this.layout = layout;
        this.levels = levels;
    }

    /** Read the totals of a group, or of the whole layout without one. */
    of(group?: ObjectGroup): Readonly<Record<string, Scalar>> | undefined {
        // read the field and value of the group and of each group around it
        const chain = group?.chain ?? [];

        // find the measured group with each of those values, the whole layout's for none
        const level = present(this.levels[chain.length], `the totals at depth ${chain.length}`);
        const found = level.find((measured) =>
            chain.every(
                (each) =>
                    this.object.grouped(
                        this.layout,
                        present(each.by, "a group's field"),
                        measured.group,
                    ) === (each.value ?? null),
            ),
        );

        return found?.values;
    }

    /** Read a total of a group, or of the whole layout without one, as its field's value. */
    value(name: string, group?: ObjectGroup): JsonValue | undefined {
        // read the total of the group by its name
        const measure = present(this.layout.totals?.[name], `the total '${name}'`);
        const value = this.of(group)?.[name] ?? undefined;

        // read a count or an average as a number
        const isCounted = measure.function === "count" || measure.function === "avg";

        return isCounted && value !== undefined ? Number(value) : value;
    }

    /** Read what a total is: a count or an average a number, else the measured field's type. */
    type(name: string): ValueType {
        const measure = present(this.layout.totals?.[name], `the total '${name}'`);

        return measure.function === "count" || measure.function === "avg"
            ? { kind: "number" }
            : this.object.valueType(measure.column);
    }
}
