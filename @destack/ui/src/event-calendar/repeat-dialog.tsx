import { t } from "@destack/locale";
import { type JSX, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../dialog/index.ts";
import { CalendarEvent } from "./event.ts";
import { CalendarRepeatChange, type CalendarRepeatRemoval } from "./repeat.ts";

/** How many repeats a change takes: one, it and the later ones, or all. */
export type CalendarRepeatExtent = "one" | "following" | "all";

/** The properties of the question of how many repeats a change takes. */
export interface EventCalendarRepeatDialogProperties<
    Change extends CalendarRepeatChange | CalendarRepeatRemoval = CalendarRepeatChange,
> {
    /** The changed or removed repeat, absent while there is no question. */
    readonly change: Change | undefined;
    /** The time zone the times are written in. */
    readonly timeZone: string;
    /** Handle the person choosing how many repeats change. */
    readonly onChoose: (extent: CalendarRepeatExtent, change: Change) => void;
    /** Handle the person leaving the repeat as it was. */
    readonly onCancel: () => void;
}

/** Ask how many repeats a change or a removal takes, with the event's title and times. */
export function EventCalendarRepeatDialog<
    Change extends CalendarRepeatChange | CalendarRepeatRemoval,
>(properties: EventCalendarRepeatDialogProperties<Change>): JSX.Element {
    // write the times of a repeat, with its day
    const locale = useLocale();
    const day = { weekday: "short", month: "short", day: "numeric" } as const;
    const times = (event: CalendarEvent) =>
        CalendarEvent.isTimed(event)
            ? locale().dateRange(event.start, event.end, {
                  ...day,
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: properties.timeZone,
              })
            : locale().plainDateRange(event.start, event.end, day);

    // say what happens to the repeat
    const title = (change: Change) => {
        if (!(change instanceof CalendarRepeatChange)) {
            return t.context("title")`Delete “${change.event.title}”?`;
        } else if (change.kind === "resize") {
            return t.context("title")`Resize “${change.event.title}”?`;
        } else if (change.kind === "move") {
            return t.context("title")`Move “${change.event.title}”?`;
        } else {
            return t.context("title")`Change “${change.event.title}”?`;
        }
    };
    const span = (change: Change) => {
        // write both times of a repeat that takes place at another one
        const before = times(change.repeat);
        const after = change instanceof CalendarRepeatChange ? times(change.moved) : before;

        return before === after ? before : `${before} → ${after}`;
    };

    return (
        <Dialog
            open={properties.change !== undefined}
            onOpenChange={(open) => open || properties.onCancel()}
        >
            <DialogContent>
                <Show when={properties.change}>
                    {(change) => (
                        <>
                            {/* The event and its times */}
                            <DialogHeader>
                                <DialogTitle>{locale().render(title(change()))}</DialogTitle>
                                <DialogDescription>{span(change())}</DialogDescription>
                            </DialogHeader>

                            {/* How many repeats change */}
                            <DialogFooter>
                                <Button
                                    variant="outline"
                                    onClick={() => properties.onChoose("all", change())}
                                >
                                    {locale().render(t.context("option")`All`)}
                                </Button>
                                <Show when={!change().isFirst}>
                                    <Button
                                        variant="outline"
                                        onClick={() => properties.onChoose("following", change())}
                                    >
                                        {locale().render(t.context("option")`This and following`)}
                                    </Button>
                                </Show>
                                <Button
                                    autofocus
                                    onClick={() => properties.onChoose("one", change())}
                                >
                                    {locale().render(t.context("option")`This one`)}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </Show>
            </DialogContent>
        </Dialog>
    );
}
