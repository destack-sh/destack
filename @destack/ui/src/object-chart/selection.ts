import { Choice, type ObjectGroup, type ObjectRow } from "@destack/object";
import { canonicalize, type JsonObject } from "@destack/schema";
import {
    type LayoutQuery,
    type LayoutSelection,
    useActionContext,
    useContext,
    useLocale,
} from "@destack/view";
import { ObjectFilterContext } from "../object-filter/state.ts";
import type { ObjectChartPoint } from "./plot.tsx";

/** The share of a color that is left beside a selection, in percent. */
const FADED_SHARE = 25;

/** Write a color as faint as the charts draw what is beside a selection. */
export function fade(fill: string): string {
    return `color-mix(in oklab, ${fill} ${String(FADED_SHARE)}%, transparent)`;
}

/** Select what a chart shows in the list below, nothing without a filter around. */
export function useChartSelection<Row extends ObjectRow>(query: LayoutQuery<Row>) {
    // write the conditions as the filter around does
    const filter = useContext(ObjectFilterContext);
    const locale = useLocale();
    const context = useActionContext();
    const isSelected = ({ where }: LayoutSelection) =>
        canonicalize(query.selection()?.where ?? null) === canonicalize(where);

    return {
        /** Read the objects of a group as a selection, absent where no filter finds them. */
        ofGroup: (group: ObjectGroup<JsonObject>): LayoutSelection | undefined => {
            // find them by the group's value
            const { field, value } = group;
            const where = field === null ? undefined : filter?.whereValue(field, value);
            if (field === null || where === undefined) {
                return undefined;
            }

            // title them as the group
            const { type } = query.catalog;
            const { title } = Choice.group(type, query.layout(), group, context(), locale());

            return { field, where, title };
        },
        /** Read the objects of a period as a selection, absent where no filter finds them. */
        ofPeriod: (
            field: string,
            { period, range }: Pick<ObjectChartPoint, "period" | "range">,
        ): LayoutSelection | undefined => {
            const where = filter?.whereRange(field, range);

            return where === undefined ? undefined : { field, where, title: period };
        },
        isSelected,
        /** Report whether the chart has another group or period of the field selected. */
        isBeside: (own: LayoutSelection | undefined): boolean =>
            own !== undefined && query.selection()?.field === own.field && !isSelected(own),
        /** Select the objects, or all again once they are selected. */
        toggle: (own: LayoutSelection): void => {
            query.select(isSelected(own) ? undefined : own);
        },
    };
}
