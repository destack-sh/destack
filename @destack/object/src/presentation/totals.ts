import type { Scalar } from "@destack/db";
import type { Localization } from "@destack/locale";
import { present } from "@destack/schema";
import type { ObjectAggregateGroup } from "../client/collection.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectValue } from "./value.ts";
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
    value(name: string, localization: Localization, group?: ObjectGroup): ObjectValue {
        // read a count or an average as a plain number, else as the measured field's value
        const measure = present(this.view.totals?.[name], `the total '${name}'`);
        const value = this.of(group)?.[name];
        if (value === undefined || value === null) {
            return { kind: "absent" };
        } else if (measure.function === "count" || measure.function === "avg") {
            return { kind: "number", value: Number(value), format: undefined };
        }

        return ObjectValue.of(this.object, measure.column, value, localization);
    }
}
