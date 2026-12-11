import type { PlainTime } from "@destack/schema";
import { createMemo, type JSX, omit, Show, untrack, useLocale } from "@destack/view";
import {
    DateSegmentField,
    type DateSegmentFieldProperties,
    TIME_SEGMENT_FIELD_PROPERTIES,
    TimeFormat,
} from "../date-segment/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The properties of a time field besides its declared ones: its value, limits and attributes. */
export type TimeFieldAttributes = Omit<
    DateSegmentFieldProperties<PlainTime>,
    keyof typeof TIME_SEGMENT_FIELD_PROPERTIES
>;

/** Render a time of day as one spinbutton per hour, minute and day period. */
export const TimeField = defineComponent({
    name: "timeField",
    properties: TIME_SEGMENT_FIELD_PROPERTIES,
    render(
        properties: RenderProperties<TimeFieldAttributes, typeof TIME_SEGMENT_FIELD_PROPERTIES>,
    ): JSX.Element {
        // lay out the clock in the language, again once it changes
        const hourCycle = untrack(() => properties.hourCycle);
        const locale = useLocale();
        const format = createMemo(() => new TimeFormat(locale, hourCycle));
        const rest = omit(properties, "hourCycle");

        return (
            <Show when={format()} keyed>
                {(each) => <DateSegmentField data-slot="time-field" {...rest} format={each} />}
            </Show>
        );
    },
});

/** The properties of a time field, the native element's attributes included. */
export type TimeFieldProperties = ComponentProperties<typeof TimeField>;
