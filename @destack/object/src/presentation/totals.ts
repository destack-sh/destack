import type { Scalar } from "@destack/db";
import { type JsonObject, type JsonValue, present } from "@destack/schema";
import type { Measure } from "@destack/sync";
import type { ObjectAggregateGroup } from "../client/collection.ts";
import type { ObjectType } from "../object/object.ts";
import type { ValueType } from "./value.ts";
import { type ObjectGroup, type ObjectGroupListing, Layout } from "./layout.ts";

/** The measure of how many objects a group has, a name no layout gives a total. */
const COUNT = "$count";

/** The count and the totals of all a layout's objects and of each of its groups. */
export class ObjectTotals {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The layout the totals are of. */
    readonly layout: Layout;
    /** The measured groups at each depth: the whole layout's first, then by one more field each. */
    readonly levels: readonly (readonly ObjectAggregateGroup[])[];
    /** The layout's outer groups, in order. */
    readonly groups: readonly ObjectGroup<JsonObject>[];
    /** The layout's groups at every depth, each with how many objects it has. */
    readonly #counts: ReadonlyMap<ObjectGroup<JsonObject>, number>;

    /** Create the totals of a layout from its measured groups at each depth and its listings. */
    constructor(
        object: ObjectType,
        layout: Layout,
        levels: readonly (readonly ObjectAggregateGroup[])[],
        listings: readonly ObjectGroupListing[],
    ) {
        // take the measured groups
        this.object = object;
        this.layout = layout;
        this.levels = levels;

        // group the measured groups as the layout groups its objects, and add up each one's counts
        this.groups = object.groups(layout, ObjectTotals.rows(levels), listings);
        const counts = new Map<JsonObject, number>(
            innermost(levels).map((measured) => [measured.group, countOf(measured)]),
        );
        this.#counts = new Map(
            this.groups
                .flatMap((group) => group.walk())
                .map((group) => [
                    group,
                    group.rows
                        .map((row) => present(counts.get(row), "the count of a measured group"))
                        .reduce((sum, count) => sum + count, 0),
                ]),
        );
    }

    /** Read what to measure of a layout: how many objects it has, and its totals. */
    static measures(layout: Layout): Readonly<Record<string, Measure>> {
        return { ...layout.totals, [COUNT]: { function: "count" } };
    }

    /** Read the measured groups at the last depth as rows, which a layout groups as its objects. */
    static rows(levels: readonly (readonly ObjectAggregateGroup[])[]): readonly JsonObject[] {
        return innermost(levels).map(({ group }) => group);
    }

    /** Count all the layout's objects. */
    count(): number {
        // take none for no measured group, as no objects make none
        const [whole] = present(this.levels[0], "the totals of the whole layout");

        return whole === undefined ? 0 : countOf(whole);
    }

    /** Count the objects of a group, absent for one it did not measure. */
    groupCount(group: ObjectGroup<JsonObject>): number | undefined {
        return group.field === null
            ? this.count()
            : this.#sum(group, (each) => each.key === group.key);
    }

    /** Count the objects of a lane across the columns, absent for one it did not measure. */
    laneCount(lane: ObjectGroup): number | undefined {
        const value = JSON.stringify(lane.value);

        return this.#sum(lane, (each) => JSON.stringify(each.value) === value);
    }

    /** Add up the counts of the groups at a group's depth that match, absent without one. */
    #sum(
        group: ObjectGroup<JsonObject>,
        matches: (each: ObjectGroup<JsonObject>) => boolean,
    ): number | undefined {
        // find the matching groups, none for a group of another layout
        const depth = group.chain.length;
        const measured = this.#isMeasured(group) ? [...this.#counts] : [];
        const counts = measured.filter(([each]) => each.chain.length === depth && matches(each));

        return counts.length === 0 ? undefined : counts.reduce((sum, [, count]) => sum + count, 0);
    }

    /** Report whether its layout groups by the fields of a group. */
    #isMeasured(group: ObjectGroup<JsonObject>): boolean {
        const values = Layout.values(this.layout);

        return group.chain.every(({ field }, level) => field === values[level]);
    }

    /** Read the totals of a group, or of the whole layout, absent for one it did not measure. */
    of(group?: ObjectGroup<JsonObject>): Readonly<Record<string, Scalar>> | undefined {
        // take none for a group of another layout
        if (group !== undefined && !this.#isMeasured(group)) {
            return undefined;
        }

        // read the field and value of the group and of each group around it
        const chain = group?.chain ?? [];

        // find the measured group with each of those values, the whole layout's for none
        const level = present(this.levels[chain.length], `the totals at depth ${chain.length}`);
        const found = level.find((measured) =>
            chain.every(
                (each) =>
                    this.object.grouped(
                        this.layout,
                        present(each.field, "a group's field"),
                        measured.group,
                    ) === (each.value ?? null),
            ),
        );

        // leave out the count, which is none of the layout's totals
        if (found === undefined) {
            return undefined;
        }
        const { [COUNT]: _count, ...values } = found.values;

        return values;
    }

    /** Read a total of a group or of the whole layout, absent for one it did not measure. */
    value(name: string, group?: ObjectGroup<JsonObject>): JsonValue | undefined {
        // read the total of the group by its name
        const measure = this.layout.totals?.[name];
        const value = this.of(group)?.[name] ?? undefined;

        // read a count or an average as a number
        const isCounted = measure?.function === "count" || measure?.function === "avg";

        return isCounted && value !== undefined ? Number(value) : value;
    }

    /** Read a total as a number, or the count without a name, zero for a group without objects. */
    measure(name: string | undefined, group?: ObjectGroup<JsonObject>): number {
        // read the total, which a group without values lacks
        if (name !== undefined) {
            return Number(this.value(name, group) ?? 0);
        }

        return group === undefined ? this.count() : (this.groupCount(group) ?? 0);
    }

    /** Read what a total is: a count or an average a number, else the measured field's type. */
    type(name: string): ValueType {
        const measure = present(this.layout.totals?.[name], `the total '${name}'`);

        return measure.function === "count" || measure.function === "avg"
            ? { kind: "number" }
            : this.object.valueType(measure.column);
    }
}

/** Read the measured groups at the last depth. */
function innermost(
    levels: readonly (readonly ObjectAggregateGroup[])[],
): readonly ObjectAggregateGroup[] {
    return present(levels.at(-1), "the totals of the innermost groups");
}

/** Read how many objects a measured group has. */
function countOf(measured: ObjectAggregateGroup): number {
    return Number(present(measured.values[COUNT], "the count of a measured group"));
}
