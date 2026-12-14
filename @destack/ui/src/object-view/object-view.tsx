import { t } from "@destack/locale";
import type { ObjectView } from "@destack/object";
import { For, type JSX, Show, useLocale } from "@destack/view";
import * as style from "@destack/style";
import { Icon } from "../icon/index.ts";
import { Overflow, OverflowMenu } from "../overflow/index.ts";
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

/** The styles of a type's views as tabs. */
const styles = style.create({
    // take only the room the bar has left, so the title and actions keep theirs
    tabs: {
        flex: "1 1 0",
        minWidth: 0,
    },
});

/** Render a type's views as tabs, for a screen's bar, folding those that do not fit into a menu. */
export function ObjectViewTabs(properties: ObjectViewChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Tabs
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
            xstyle={styles.tabs}
        >
            <Overflow>
                <TabsList variant="subtle" aria-label={locale().render(t.context("label")`Views`)}>
                    <For each={properties.views} keyed={(each) => each.name}>
                        {(each) => (
                            <TabsTrigger value={each().name}>
                                <Show when={each().icon}>{(icon) => <Icon icon={icon()} />}</Show>
                                {locale().render(each().title)}
                            </TabsTrigger>
                        )}
                    </For>
                </TabsList>
                <OverflowMenu />
            </Overflow>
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
            aria-label={locale().render(t.context("label")`Views`)}
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
        >
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <For each={properties.views} keyed={(each) => each.name}>
                    {(each) => (
                        <SelectItem value={each().name}>{locale().render(each().title)}</SelectItem>
                    )}
                </For>
            </SelectContent>
        </Select>
    );
}
