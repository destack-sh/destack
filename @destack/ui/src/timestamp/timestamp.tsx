import * as style from "@destack/style";
import { type JSX, omit, useLocale, useNow } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** How the moment is written in full, on hover. */
const FULL: Intl.DateTimeFormatOptions = { dateStyle: "full", timeStyle: "short" };

/** The styles of a timestamp. */
const styles = style.create({
    time: {
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
});

/** The properties of a timestamp, the native element's attributes included. */
export type TimestampProperties = Omit<
    JSX.TimeHTMLAttributes<HTMLTimeElement>,
    "class" | "datetime" | "children"
> &
    ElementProperties & {
        /** The moment, in milliseconds. */
        readonly value: number;
    };

/** Render a moment by its clock time today, its weekday this week, else its date. */
export function Timestamp(properties: TimestampProperties): JSX.Element {
    // write the date before the clock is read
    const locale = useLocale();
    const now = useNow({ minutes: 1 });
    const words = (): string => {
        const current = now();

        return current === undefined
            ? locale().date(properties.value, { dateStyle: "medium" })
            : locale().timestamp(properties.value, current);
    };

    return renderElement("time", "timestamp", omit(properties, "value"), styles.time, {
        get datetime() {
            return new Date(properties.value).toISOString();
        },
        get title() {
            return locale().date(properties.value, FULL);
        },
        get children() {
            return words();
        },
    });
}
