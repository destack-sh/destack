import { t } from "@destack/locale";
import { field } from "@destack/object";
import type { PartialDate } from "@destack/schema";
import { createMemo, type JSX, omit, Show, useLocale } from "@destack/view";
import {
    DateFormat,
    DateSegmentField,
    type DateSegmentFieldProperties,
    SEGMENT_FIELD_PROPERTIES,
} from "../date-segment/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The properties people change in a date field's controls and inspector. */
const PROPERTIES = {
    ...SEGMENT_FIELD_PROPERTIES,
    isYearOptional: field
        .boolean()
        .labeled(t.context("label")`year optional`)
        .described(t`Takes a day without its year, such as a birthday, while the year is empty.`)
        .default(false),
};

/** The properties of a date field besides its declared ones: its value, limits and attributes. */
export type DateFieldAttributes = Omit<
    DateSegmentFieldProperties<PartialDate>,
    keyof typeof PROPERTIES
>;

/** Render a date as one spinbutton per year, month and day in the locale's order. */
export const DateField = defineComponent({
    name: "dateField",
    properties: PROPERTIES,
    render(properties: RenderProperties<DateFieldAttributes, typeof PROPERTIES>): JSX.Element {
        // lay out the segments in the language
        const locale = useLocale();
        const format = createMemo(() => new DateFormat(locale(), properties.isYearOptional));
        const rest = omit(properties, "isYearOptional");

        return (
            <Show when={format()} keyed>
                {(each) => <DateSegmentField data-slot="date-field" {...rest} format={each} />}
            </Show>
        );
    },
});

/** The properties of a date field, the native element's attributes included. */
export type DateFieldProperties = ComponentProperties<typeof DateField>;
