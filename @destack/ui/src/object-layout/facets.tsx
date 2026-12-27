import { For, type JSX, type LayoutQuery, useQuery } from "@destack/view";
import { AsyncBoundary } from "../boundary/index.ts";
import type { ObjectRow } from "@destack/object";
import { SkeletonText } from "../skeleton/index.ts";
import { Facet } from "../facet/index.ts";
import { useObjectFilter } from "../object-filter/index.ts";

/** The properties of a layout's facets. */
export interface ObjectLayoutFacetsProperties<Row extends ObjectRow> {
    /** The objects, by the layout shown. */
    readonly query: LayoutQuery<Row>;
}

/** Render each facet the layout lists, its values counted under the filter's other conditions. */
export function ObjectLayoutFacets<Row extends ObjectRow>(
    properties: ObjectLayoutFacetsProperties<Row>,
): JSX.Element {
    return (
        <For each={properties.query.layout().facets ?? []}>
            {(name) => <ObjectLayoutFacet query={properties.query} name={name} />}
        </For>
    );
}

/** The properties of a layout's facet. */
export interface ObjectLayoutFacetProperties<Row extends ObjectRow> {
    /** The objects, by the layout shown. */
    readonly query: LayoutQuery<Row>;
    /** The field. */
    readonly name: string;
}

/** Render a field's values beside the objects, counted under the filter's other conditions. */
export function ObjectLayoutFacet<Row extends ObjectRow>(
    properties: ObjectLayoutFacetProperties<Row>,
): JSX.Element {
    // count the objects within by the field, the filter's other conditions met
    const filter = useObjectFilter();
    const facet = useQuery(() =>
        properties.query.facet(properties.name, filter.without(properties.name)),
    );

    return (
        <AsyncBoundary fallback={<SkeletonText lines={3} />}>
            <Facet facet={facet()} />
        </AsyncBoundary>
    );
}
