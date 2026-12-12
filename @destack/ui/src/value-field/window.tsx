import { t } from "@destack/locale";
import { PlainDate, type PlainTime, Window } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, useLocale } from "@destack/view";
import { TimeField } from "../time-field/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** A Monday, which the weekdays' names are read from. */
const MONDAY = PlainDate.of(2024, 1, 1);

/** The weekdays, Monday first, as ISO 8601 numbers them. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** The styles of a window's input. */
const styles = style.create({
    window: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
    },
});

/** The days and times of a window a person gives, each absent until given. */
interface Draft {
    /** The weekdays it starts on. */
    readonly days: readonly number[];
    /** The time it starts. */
    readonly from: PlainTime | undefined;
    /** The time it ends. */
    readonly to: PlainTime | undefined;
}

/** Render a recurring span of time: its weekdays, then the times it starts and ends. */
export function WindowInput(properties: ValueInputProperties): JSX.Element {
    // track what the person gave so far, and give the window once it is whole
    const locale = useLocale();
    const [draft, setDraft] = createSignal<Draft>(() => {
        // start from the window given, again whenever another one is
        const given = Window.safeParse(properties.value).data;

        return { days: given?.days ?? [], from: given?.from, to: given?.to };
    });
    const change = (next: Partial<Draft>): void => {
        // store the change
        const changed = { ...draft(), ...next };
        setDraft(changed);

        // give the window once whole
        const whole = Window.safeParse(changed);
        if (whole.success) {
            properties.onValueChange(whole.data);
        }
    };

    // name each weekday as the reader's language does
    const dayOf = (day: number): string =>
        locale.plainDate(PlainDate.add(MONDAY, { days: day - 1 }), { weekday: "short" });

    return (
        <div {...style.attrs(styles.window)}>
            {/* Weekdays */}
            <ToggleGroup
                multiple
                variant="segmented"
                aria-label={locale.render(t.context("label")`Days`)}
                disabled={properties.disabled === true}
                value={draft().days.map(String)}
                onValueChange={(keys) =>
                    change({ days: keys.map(Number).toSorted((left, right) => left - right) })
                }
            >
                <For each={WEEKDAYS}>
                    {(day) => <ToggleGroupItem value={String(day)}>{dayOf(day)}</ToggleGroupItem>}
                </For>
            </ToggleGroup>

            {/* Start and end */}
            <TimeField
                aria-label={locale.render(t.context("label")`From`)}
                disabled={properties.disabled === true}
                value={draft().from}
                onValueChange={(from) => change({ from })}
            />
            <TimeField
                aria-label={locale.render(t.context("label")`To`)}
                disabled={properties.disabled === true}
                value={draft().to}
                onValueChange={(to) => change({ to })}
            />
        </div>
    );
}
