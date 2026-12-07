import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { LazyIcon } from "../icon/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";

/** The properties of a choice between a type's views. */
export interface ObjectViewChoiceProperties {
    /** The views, in order. */
    readonly views: readonly ObjectView[];
    /** The name of the view shown. */
    readonly value: string;
    /** Show another view, by its name. */
    readonly onValueChange: (name: string) => void;
}

/** Render a type's views as tabs, for a screen's bar. */
export function ObjectViewTabs(properties: ObjectViewChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Tabs
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
        >
            <TabsList variant="subtle" aria-label={locale.render(t.context("label")`Views`)}>
                <For each={properties.views} keyed={(each) => each.name}>
                    {(each) => (
                        <TabsTrigger value={each().name}>
                            <Show when={each().icon}>{(icon) => <LazyIcon name={icon()} />}</Show>
                            {locale.render(each().title)}
                        </TabsTrigger>
                    )}
                </For>
            </TabsList>
        </Tabs>
    );
}

/** Render a type's views as a picker, for a section's heading. */
export function ObjectViewPicker(properties: ObjectViewChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Select
            size="sm"
            variant="ghost"
            aria-label={locale.render(t.context("label")`Views`)}
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
        >
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <For each={properties.views} keyed={(each) => each.name}>
                    {(each) => (
                        <SelectItem value={each().name}>{locale.render(each().title)}</SelectItem>
                    )}
                </For>
            </SelectContent>
        </Select>
    );
}
