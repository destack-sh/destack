import { t } from "@destack/locale";
import { LayoutArrangement, type ObjectType } from "@destack/object";
import { ObjectTypeReference } from "@destack/sync";
import { createMemo, type JSX, Show, untrack, useLocale, useObjectRelations } from "@destack/view";
import type { WidgetSettingsProperties } from "@destack/view/declare";
import { useFrame } from "../../frame/context.ts";
import { ObjectFilter } from "../../object-filter/index.ts";
import {
    ObjectLayoutOptions,
    ObjectLayoutOptionsCompleted,
    ObjectLayoutOptionsDisplay,
    ObjectLayoutOptionsGrouping,
    ObjectLayoutOptionsOrdering,
    ObjectLayoutOptionsSelect,
    ObjectLayoutOptionsSubgrouping,
} from "../../object-layout-options/index.ts";
import { useListingCatalog } from "./catalog.ts";
import { ListingSource } from "./widget.ts";
import { WidgetSection, WidgetSectionHeader } from "../setting.tsx";

/** Render the lists of the app, then the layouts of the chosen one. */
export default function AppListingSettings(properties: WidgetSettingsProperties): JSX.Element {
    const view = useFrame();

    return <ListingSettings {...properties} types={view.collections} />;
}

/** Render the settings of the chosen type. */
export function ListingSettings(
    properties: WidgetSettingsProperties & {
        /** The types a person can choose, the first by default. */
        readonly types: readonly ObjectType[];
    },
): JSX.Element {
    // read the chosen type
    const source = () => ListingSource.safeParse(properties.values["source"]).data;
    const chosen = createMemo(() => ListingSource.type(source(), properties.types));
    const choose = (next: ListingSource) =>
        void properties.onValuesChange({ ...properties.values, source: next });

    return (
        <Show when={chosen()} keyed>
            {(type) => (
                <ListingLayouts
                    types={properties.types}
                    type={type}
                    source={source()}
                    onSourceChange={choose}
                />
            )}
        </Show>
    );
}

/** Render the type and the layout in one line, then the filter and the options. */
function ListingLayouts(properties: {
    /** The types a person can choose. */
    readonly types: readonly ObjectType[];
    /** The type. */
    readonly type: ObjectType;
    /** The chosen layout, undefined for the first. */
    readonly source: ListingSource | undefined;
    /** Handle the person choosing a layout, or arranging or filtering it. */
    readonly onSourceChange: (source: ListingSource) => void;
}): JSX.Element {
    // read the layout as the widget arranges it
    const locale = useLocale();
    const type = untrack(() => properties.type);
    const object = type.typeReference;
    const catalog = useListingCatalog(type, () => properties.source);
    const relations = useObjectRelations(() => type);
    const layout = () => catalog.shown(properties.source?.layout);
    const list = () => locale().render(t.context("title")`List`);
    const filter = () => locale().render(t.context("title")`Filter`);
    const display = () => locale().render(t.context("title")`Display`);

    return (
        <>
            {/* The list and the view */}
            <WidgetSection title={list()}>
                <ObjectLayoutOptionsSelect
                    icon="list"
                    title={list()}
                    value={ObjectTypeReference.key(object)}
                    choices={properties.types.map((each) => ({
                        value: ObjectTypeReference.key(each.typeReference),
                        title: locale().capitalize(
                            locale().render(each.declared.title, { count: 2 }),
                        ),
                    }))}
                    onValueChange={(value) => {
                        const next = properties.types.find(
                            (each) => ObjectTypeReference.key(each.typeReference) === value,
                        );
                        if (next !== undefined) {
                            properties.onSourceChange({ object: next.typeReference });
                        }
                    }}
                />
                <ObjectLayoutOptionsSelect
                    icon="eye"
                    title={locale().render(t.context("title")`View`)}
                    value={layout().name}
                    choices={catalog.layouts().map(({ name, title }) => ({
                        value: name,
                        title: locale().render(title),
                    }))}
                    onValueChange={(name) => properties.onSourceChange({ object, layout: name })}
                />
            </WidgetSection>

            {/* Conditions besides those of the layout */}
            <WidgetSection title={filter()}>
                <ObjectFilter
                    filters={type.filters(catalog.active(), relations())}
                    value={properties.source?.where ?? {}}
                    onValueChange={(where) =>
                        properties.onSourceChange({
                            ...(properties.source ?? { object, layout: layout().name }),
                            where,
                        })
                    }
                />
            </WidgetSection>

            {/* Display, groups and order */}
            <ObjectLayoutOptions
                object={type}
                layout={layout()}
                onLayoutChange={(next) =>
                    properties.onSourceChange({
                        ...properties.source,
                        object,
                        layout: next.name,
                        arrangement: LayoutArrangement.of(next),
                    })
                }
            >
                <WidgetSection title={display()}>
                    <WidgetSectionHeader>{display()}</WidgetSectionHeader>
                    <ObjectLayoutOptionsDisplay />
                    <ObjectLayoutOptionsGrouping />
                    <ObjectLayoutOptionsSubgrouping />
                    <ObjectLayoutOptionsOrdering />
                    <ObjectLayoutOptionsCompleted />
                </WidgetSection>
            </ObjectLayoutOptions>
        </>
    );
}
