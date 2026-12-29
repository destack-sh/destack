import { type JsonValue, schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import type { ObjectAggregateGroup } from "../client/collection.ts";
import type { ObjectType } from "../object/object.ts";
import type { Layout } from "./layout.ts";

/** One value of a facet: what a filter compares, how rows store it, and its count. */
export interface ObjectFacetValue {
    /** The value a filter compares: the field's, an object's identifier or type, null for none. */
    readonly value: JsonValue;
    /** The value as rows store it, such as a person's reference. */
    readonly stored: JsonValue;
    /** How many objects have it. */
    readonly count: number;
}

/** A field's values with how many objects have each, the objects without one first. */
export class ObjectFacet {
    /** The type of the objects counted, whose field labels the facet and titles its values. */
    readonly object: ObjectType;
    /** The field. */
    readonly name: string;
    /** The values: none first, then in the field's choice order, else the most common first. */
    readonly values: readonly ObjectFacetValue[];

    /** Read a field's values from its measured groups, each counted. */
    constructor(
        object: ObjectType,
        layout: Layout,
        name: string,
        groups: readonly ObjectAggregateGroup[],
    ) {
        // read each group's value as a filter compares it and as rows store it
        const typeColumns = object.typeColumns(name);
        const counted = groups.map((each) => {
            const count = schema.number().parse(each.values["count"]);

            // the type of an object
            if (typeColumns !== undefined) {
                const type = ObjectTypeReference.safeParse({
                    packageId: each.group[typeColumns.packageId],
                    type: each.group[typeColumns.type],
                }).data;

                return { value: type ?? null, stored: type ?? null, count };
            }
            // the value of the field
            else {
                const value = schema.json().parse(object.grouped(layout, name, each.group) ?? null);

                return { value, stored: each.group[name] ?? null, count };
            }
        });

        // rank a value by its place among the field's choices, else by how common it is
        const choices: readonly JsonValue[] = (object.field(name)?.choices ?? []).map(
            (choice) => choice.value,
        );
        const rank = (each: ObjectFacetValue): number =>
            choices.length > 0 ? choices.indexOf(each.value) : -each.count;

        // put the objects without a value first, then the others by rank
        this.object = object;
        this.name = name;
        this.values = counted.toSorted((left, right) =>
            left.value === null || right.value === null
                ? Number(right.value === null) - Number(left.value === null)
                : rank(left) - rank(right),
        );
    }

    /** Count every object the facet counts, whatever its value. */
    get total(): number {
        return this.values.reduce((sum, each) => sum + each.count, 0);
    }
}
