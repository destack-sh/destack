import type { Scalar } from "@destack/db";
import { type JsonValue, present } from "@destack/schema";
import type { ObjectAggregateGroup } from "../client/collection.ts";
import type { ObjectType } from "../object/object.ts";
import type { ValueType } from "./value.ts";
import type { ObjectGroup, ObjectView } from "./view.ts";

/** The totals of a view's groups and of the whole view, each by its name in the view's totals. */
export class ObjectTotals {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The view the totals are of. */
    readonly view: ObjectView;
    /** The measured groups at each depth: the whole view's first, then by one more field each. */
    readonly levels: readonly (readonly ObjectAggregateGroup[])[];

    /** Create the totals of a view from its measured groups at each depth. */
    constructor(
        object: ObjectType,
        view: ObjectView,
        levels: readonly (readonly ObjectAggregateGroup[])[],
    ) {
        this.object = object;
        this.view = view;
        this.levels = levels;
    }

    /** Read the totals of a group, or of the whole view without one. */
    of(group?: ObjectGroup): Readonly<Record<string, Scalar>> | undefined {
        // read the field and value of the group and of each group around it
        const chain = group?.chain ?? [];

        // find the measured group with each of those values, the whole view's for none
        const level = present(this.levels[chain.length], `the totals at depth ${chain.length}`);
        const found = level.find((measured) =>
            chain.every(
                (each) =>
                    this.object.grouped(
                        this.view,
                        present(each.by, "a group's field"),
                        measured.group,
                    ) === (each.value ?? null),
            ),
        );

        return found?.values;
    }

    /** Read a total of a group, or of the whole view without one, as its field's value. */
    value(name: string, group?: ObjectGroup): JsonValue | undefined {
        // read the total of the group by its name
        const measure = present(this.view.totals?.[name], `the total '${name}'`);
        const value = this.of(group)?.[name] ?? undefined;

        // read a count or an average as a number
        const isCounted = measure.function === "count" || measure.function === "avg";

        return isCounted && value !== undefined ? Number(value) : value;
    }

    /** Read what a total is: a count or an average a number, else the measured field's type. */
    type(name: string): ValueType {
        const measure = present(this.view.totals?.[name], `the total '${name}'`);

        return measure.function === "count" || measure.function === "avg"
            ? { kind: "number" }
            : this.object.valueType(measure.column);
    }
}
