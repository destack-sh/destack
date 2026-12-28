import { Catalog, LocaleTag, Localization, SOURCE_LOCALE } from "@destack/locale";
import { TimeZone } from "@destack/schema";
import { type Accessor, For, type JSX, untrack, useView } from "@destack/view";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** List the languages the view is translated into, and the chosen one, by name. */
export function useLanguages(
    value: Accessor<LocaleTag | undefined>,
): Accessor<readonly { readonly tag: LocaleTag; readonly title: string }[]> {
    // list the source language, each translation and the value
    const view = useView();

    return () => {
        const translated = view().catalogs.flatMap(({ locale, paths }) =>
            paths.some((path) => Catalog.at(path)?.dependency === undefined) ? [locale] : [],
        );
        const current = value();

        return [
            ...new Set([SOURCE_LOCALE, ...translated, ...(current === undefined ? [] : [current])]),
        ].map((tag) => ({ tag, title: nameOf(tag) }));
    };
}

/** Render the choice of a language among those the view is translated into, and the value. */
export function LanguageInput(properties: ValueInputProperties): JSX.Element {
    const value = () => LocaleTag.safeParse(properties.value).data;
    const languages = useLanguages(value);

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
                <For each={languages()} keyed={(each) => each.tag}>
                    {(each) => (
                        <SelectItem value={untrack(() => each().tag)}>{each().title}</SelectItem>
                    )}
                </For>
            </SelectContent>
        </Select>
    );
}

/** Read the name of a language in the language itself, standing alone, such as "Français". */
function nameOf(tag: LocaleTag): string {
    const localization = Localization.of(tag, [], { timeZone: TimeZone.utc });

    return localization.capitalize(localization.language(tag));
}
