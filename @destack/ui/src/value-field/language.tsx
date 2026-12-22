import { Catalog, LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { present } from "@destack/schema";
import { For, type JSX, useView } from "@destack/view";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render the choice of a language among those the view is translated into, and the value. */
export function LanguageInput(properties: ValueInputProperties): JSX.Element {
    // offer the source language, each translation and the value
    const view = useView();
    const value = () => LocaleTag.safeParse(properties.value).data;
    const languages = () => {
        const translated = view().catalogs.flatMap((path) => {
            const catalog = Catalog.at(path);

            return catalog === undefined || catalog.dependency !== undefined
                ? []
                : [catalog.locale];
        });
        const current = value();

        return [
            ...new Set([SOURCE_LOCALE, ...translated, ...(current === undefined ? [] : [current])]),
        ];
    };

    return (
        <Select
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled}
            value={value()}
            onValueChange={(next) => properties.onValueChange(LocaleTag.parse(next))}
        >
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <For each={languages()}>
                    {(each) => <SelectItem value={each}>{nameOf(each)}</SelectItem>}
                </For>
            </SelectContent>
        </Select>
    );
}

/** Read the name of a language in the language itself, such as "Deutsch". */
function nameOf(tag: string): string {
    const names = new Intl.DisplayNames([tag], { type: "language" });

    return present(names.of(tag), `the name of '${tag}'`);
}
