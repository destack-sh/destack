import { TimeZone } from "@destack/schema";
import { t } from "@destack/locale";
import { type JSX, useLocale } from "@destack/view";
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

/** Render the choice of a time zone among those the browser knows. */
export function TimeZoneInput(properties: ValueInputProperties): JSX.Element {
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
                <ComboboxEmpty>{locale().render(t.context("title")`No time zones`)}</ComboboxEmpty>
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
