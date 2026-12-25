import { t } from "@destack/locale";
import { PlainDate, type PlainTime, Hours } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, useLocale } from "@destack/view";
import { TimePicker } from "../time-picker/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** A Monday to read weekday names from. */
const MONDAY = PlainDate.of(2024, 1, 1);

/** The ISO 8601 weekdays, Monday first. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** The styles of the hours input. */
const styles = style.create({
    hours: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
    },
});

/** The days and times a person gave so far. */
interface Draft {
    /** The weekdays it starts on. */
    readonly days: readonly number[];
    /** The time it starts. */
    readonly from: PlainTime | undefined;
    /** The time it ends. */
    readonly to: PlainTime | undefined;
}

/** Render a recurring span of time: its weekdays, then the times it starts and ends. */
export function HoursInput(properties: ValueInputProperties): JSX.Element {
    // track what the person gave so far, and give the hours once whole
    const locale = useLocale();
    const [draft, setDraft] = createSignal<Draft>(() => {
        // start from the given hours, and restart when they change
        const given = Hours.safeParse(properties.value).data;

        return { days: given?.days ?? [], from: given?.from, to: given?.to };
    });
    const change = (next: Partial<Draft>): void => {
        // store the change
        const changed = { ...draft(), ...next };
        setDraft(changed);

        // give the hours once whole
        const whole = Hours.safeParse(changed);
        if (whole.success) {
            properties.onValueChange(whole.data);
        }
    };

    // title each weekday in the reader's language
    const dayOf = (day: number): string =>
        locale().plainDate(PlainDate.add(MONDAY, { days: day - 1 }), { weekday: "short" });

    return (
        <div {...style.attrs(styles.hours)}>
            {/* Weekdays */}
            <ToggleGroup
                multiple
                variant="segmented"
                aria-label={locale().render(t.context("label")`Days`)}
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
            <TimePicker
                aria-label={locale().render(t.context("label")`From`)}
                disabled={properties.disabled === true}
                value={draft().from}
                onValueChange={(from) => change({ from })}
            />
            <TimePicker
                aria-label={locale().render(t.context("label")`To`)}
                disabled={properties.disabled === true}
                value={draft().to}
                onValueChange={(to) => change({ to })}
            />
        </div>
    );
}
