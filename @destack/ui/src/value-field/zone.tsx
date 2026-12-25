import { TimeZone } from "@destack/schema";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useLocale, useNow } from "@destack/view";
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxItems,
    ComboboxTrigger,
} from "../combobox/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of a time zone's choice. */
const styles = style.create({
    // the time now before the choice
    field: { display: "flex", alignItems: "center", gap: space[2] },
    time: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
});

/** Render the choice of a time zone among those the browser knows, with the time there now. */
export function TimeZoneInput(properties: ValueInputProperties): JSX.Element {
    // read the time in the chosen zone
    const locale = useLocale();
    const now = useNow();
    const zone = () => TimeZone.safeParse(properties.value).data;
    const shown = () => {
        const at = now();
        const timeZone = zone();

        return at === undefined || timeZone === undefined
            ? undefined
            : locale().date(at, { timeStyle: "short", timeZone });
    };

    return (
        <div {...style.attrs(styles.field)}>
            <Show when={shown()}>
                {(time) => <time {...style.attrs(styles.time)}>{time()}</time>}
            </Show>
            <TimeZoneCombobox {...properties} />
        </div>
    );
}

/** Render the search and the list of the time zones the browser knows. */
export function TimeZoneCombobox(properties: ValueInputProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Combobox
            value={TimeZone.safeParse(properties.value).data}
            onValueChange={(next) => properties.onValueChange(TimeZone.parse(next))}
        >
            <ComboboxInput
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                disabled={properties.disabled}
            >
                <ComboboxTrigger />
            </ComboboxInput>
            <ComboboxContent>
                <ComboboxEmpty status="complete">
                    {locale().render(t.context("title")`No time zones`)}
                </ComboboxEmpty>
                <ComboboxItems
                    items={Intl.supportedValuesOf("timeZone")}
                    itemValue={(each) => each}
                >
                    {(each) => <ComboboxItem value={each}>{each}</ComboboxItem>}
                </ComboboxItems>
            </ComboboxContent>
        </Combobox>
    );
}
