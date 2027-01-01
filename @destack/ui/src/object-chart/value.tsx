import type { ObjectChartDisplay, ObjectGroup, ObjectRow } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { type JSX, type LayoutQuery, Show, useLocale } from "@destack/view";
import { Value } from "../value-field/index.ts";

/** The properties of a chart of objects. */
export interface ObjectChartProperties<Row extends ObjectRow> {
    /** The objects. */
    readonly query: LayoutQuery<Row>;
    /** How the chart draws. */
    readonly display: ObjectChartDisplay;
}

/** The properties of what a chart measures. */
export interface ObjectChartMeasure<Row extends ObjectRow> extends ObjectChartProperties<Row> {
    /** The group, absent for all objects. */
    readonly group?: ObjectGroup<JsonObject> | undefined;
}

/** Render what a chart measures of a group, or of all objects. */
export function ObjectChartValue<Row extends ObjectRow>(
    properties: ObjectChartMeasure<Row>,
): JSX.Element {
    const locale = useLocale();
    const totals = () => properties.query.totals();

    return (
        <Show
            when={properties.display.total}
            fallback={<>{locale().number(totals().measure(undefined, properties.group))}</>}
        >
            {(total) => (
                <Value
                    type={totals().type(total())}
                    value={totals().value(total(), properties.group)}
                />
            )}
        </Show>
    );
}
