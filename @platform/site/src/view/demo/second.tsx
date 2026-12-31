import { t } from "@destack/locale";
import * as style from "@destack/style";
import { swatch } from "@destack/theme/tokens.stylex";
import { createEffect, createMemo, createSignal, untrack, useLocale } from "@destack/view";
import { createTimer } from "@destack/view/primitives/timer";
import { SpaceWindow } from "./browser";
import { Demo, DemoContext, useDemo } from "./demo";

/** The task that moves, open in Tasks and shown in the calendar. */
const TASK = "TASK-12";

/** The days the task is due in turn, counted from the story's Monday. */
const DAYS = { own: 2, before: 1 } as const;

/** The milliseconds between two moves, time to read the day in both apps. */
const MOVE_PERIOD = 3500;

/** The milliseconds a moved day stays lit. */
const FLASH_DURATION = 1200;

/** Draw a second window on the same space with the calendar open, a task moving in both. */
export function SecondWindow(properties: { readonly isRunning: boolean }) {
    // open the space a second time, on the calendar
    const demo = useDemo();
    const locale = useLocale();
    const second = createMemo(() => {
        const { space, story, backups } = demo();

        return untrack(() => new Demo(space, story, { app: "Calendar" }, backups()));
    });

    // move the task to its other day while the reader watches
    const due = () => demo().space.tasks.find(TASK)?.due;
    createTimer(
        () => {
            const { space, story } = demo();
            const own = story.date(DAYS.own);
            space.tasks.update(TASK, { due: due() === own ? story.date(DAYS.before) : own });
        },
        () => (properties.isRunning ? MOVE_PERIOD : false),
        "interval",
    );

    // light the day up in both apps once it changed
    const [element, setElement] = createSignal<HTMLElement>();
    createEffect(due, (next, previous) => {
        if (previous !== undefined && next !== previous) {
            untrack(element)
                ?.closest("section")
                ?.querySelectorAll<HTMLElement>(`[data-due="${TASK}"], [data-event="${TASK}"]`)
                .forEach(flash);
        }
    });

    return (
        <div
            ref={setElement}
            data-note="second-window"
            role="group"
            aria-label={locale().render(t.context("title")`Calendar`)}
            {...style.attrs(styles.window)}
        >
            <DemoContext value={second}>
                <SpaceWindow />
            </DemoContext>
        </div>
    );
}

/** Light an element up in the accent for a moment. */
function flash(element: HTMLElement): void {
    element.animate(
        [
            { borderRadius: "4px", boxShadow: `0 0 0 3px ${swatch.accentSolid}` },
            { borderRadius: "4px", boxShadow: "0 0 0 3px transparent" },
        ],
        { duration: FLASH_DURATION, easing: "ease-in" },
    );
}

/** The styles of the second window. */
const styles = style.create({
    window: { containerType: "size", display: "grid", minBlockSize: 0, minInlineSize: 0 },
});
