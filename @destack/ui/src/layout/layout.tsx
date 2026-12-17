import { t } from "@destack/locale";
import type { Layout } from "@destack/object";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import {
    Overflow,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "../overflow/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";

/** The properties of a choice between a type's layouts. */
export interface LayoutChoiceProperties {
    /** The layouts, in order. */
    readonly layouts: readonly Layout[];
    /** The name of the layout shown. */
    readonly value: string;
    /** Show another layout, by its name. */
    readonly onValueChange: (name: string) => void;
}

/** Render a type's layouts as tabs, for a route's bar. */
export function LayoutTabs(properties: LayoutChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Tabs
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
        >
            {/* Layouts, those that do not fit in a menu after them */}
            <Overflow>
                <TabsList
                    variant="subtle"
                    aria-label={locale().render(t.context("label")`Layouts`)}
                >
                    <For each={properties.layouts} keyed={(each) => each.name}>
                        {(each) => (
                            <TabsTrigger value={each().name}>
                                <Show when={each().icon}>{(icon) => <Icon icon={icon()} />}</Show>
                                {locale().render(each().title)}
                            </TabsTrigger>
                        )}
                    </For>
                </TabsList>
                <OverflowMenu>
                    <OverflowMenuTrigger aria-label={locale().render(t.context("label")`Layouts`)}>
                        <Icon icon="chevron-down" />
                    </OverflowMenuTrigger>
                    <OverflowMenuContent />
                </OverflowMenu>
            </Overflow>
        </Tabs>
    );
}

/** Render a type's layouts as a picker, for a section's heading. */
export function LayoutPicker(properties: LayoutChoiceProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Select
            size="sm"
            variant="ghost"
            aria-label={locale().render(t.context("label")`Layouts`)}
            value={properties.value}
            onValueChange={(name: string) => properties.onValueChange(name)}
        >
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <For each={properties.layouts} keyed={(each) => each.name}>
                    {(each) => (
                        <SelectItem value={each().name}>{locale().render(each().title)}</SelectItem>
                    )}
                </For>
            </SelectContent>
        </Select>
    );
}
