import { PlainDate } from "@destack/schema";
import { type JSX, Show } from "@destack/view";
import { Calendar, type CalendarProperties } from "../calendar/index.ts";
import { useEventCalendar } from "./state.ts";

/** The properties of a calendar's navigator: a month's look, its date the calendar's. */
export type EventCalendarNavigatorProperties = Omit<
    CalendarProperties,
    "mode" | "selected" | "defaultSelected" | "onSelect" | "defaultMonth" | "today"
>;

/** Render a month that moves the calendar to the day pressed. */
export function EventCalendarNavigator(properties: EventCalendarNavigatorProperties): JSX.Element {
    // show the month of the calendar's date, again whenever the date leaves it
    const state = useEventCalendar();
    const month = () => PlainDate.with(state.date(), { day: 1 });

    return (
        <Show when={month()} keyed>
            {(shown) => (
                <Calendar
                    data-slot="event-calendar-navigator"
                    showWeekNumber={state.options.weekNumbers === true}
                    {...properties}
                    defaultMonth={shown}
                    selected={state.date()}
                    onSelect={(day) => state.setDate(day)}
                    {...todayOf(state.today())}
                />
            )}
        </Show>
    );
}

/** Read the navigator's today, none until the calendar knows it. */
function todayOf(today: PlainDate | undefined): { readonly today?: PlainDate } {
    return today === undefined ? {} : { today };
}
