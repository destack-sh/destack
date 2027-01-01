import { argument, type Localization, t } from "@destack/locale";
import { Layout, LayoutArrangement, type ObjectType, type ScreenSize } from "@destack/object";
import { createMemo, For, type JSX, untrack, useClient, useLocale, useQuery } from "@destack/view";
import { useFrame } from "../../frame/context.ts";
import { ScreenGalleryItem, ScreenGallerySection } from "../gallery.tsx";
import type { ListingSource } from "./widget.ts";

/** The size of a number: a title, large text, a trend and a small chart. */
const NUMBER: ScreenSize = { columns: 3, rows: 4 };

/** The size of a chart: a title over some four bars. */
const CHART: ScreenSize = { columns: 6, rows: 5 };

/** A listing that a person adds. */
interface ListingEntry {
    /** The title. */
    readonly title: string;
    /** The size, the widget's by default. */
    readonly size?: ScreenSize;
    /** The objects, and how the widget shows them. */
    readonly source: ListingSource;
}

/** Render the lists of the app that a person adds. */
export default function AppListingGallery(): JSX.Element {
    const view = useFrame();

    return <ListingGallery types={view.collections} />;
}

/** Render what a person adds of some types: the layouts, then the charts and the number. */
export function ListingGallery(properties: {
    /** The types. */
    readonly types: readonly ObjectType[];
}): JSX.Element {
    return <For each={properties.types}>{(type) => <ListingGallerySection type={type} />}</For>;
}

/** Render what a person adds of a type, one list while the type has no objects to show. */
function ListingGallerySection(properties: {
    /** The type. */
    readonly type: ObjectType;
}): JSX.Element {
    // look for a first object
    const locale = useLocale();
    const type = untrack(() => properties.type);
    const client = useClient({ objects: type });
    const first = useQuery(() => client.objects.findFirst({}));
    const isEmpty = () => first.status() === "complete" && first() === undefined;
    const all = createMemo(() => entriesOf(type, locale()));
    const entries = () => (isEmpty() ? all().slice(0, 1) : all());

    return (
        <ScreenGallerySection
            title={locale().capitalize(locale().render(type.declared.title, { count: 2 }))}
        >
            <For each={entries()}>
                {({ source, ...entry }) => <ScreenGalleryItem {...entry} values={{ source }} />}
            </For>
        </ScreenGallerySection>
    );
}

/** List the layouts of a type, a chart for each group, a chart over time and the number. */
function entriesOf(type: ObjectType, locale: Localization): readonly ListingEntry[] {
    // show each layout as declared
    const object = type.typeReference;
    const layouts = type.layouts.filter(({ name }) => name !== Layout.tree.name);
    const listed = layouts.map(({ name, title }) => ({
        title: locale.render(title),
        source: { object, layout: name },
    }));

    // measure all objects of the first layout
    const { groupBy: _groupBy, orderBy: _orderBy, ...rest } = LayoutArrangement.of(type.layout);
    const charted = (arrangement: Partial<LayoutArrangement>): ListingSource => ({
        object,
        layout: type.layout.name,
        arrangement: { ...rest, ...arrangement },
    });
    const fields = [...new Set(layouts.flatMap((layout) => Layout.values(layout)))];

    return [
        ...listed,
        ...fields.flatMap((field) => {
            // leave out a field without a title
            const label = type.label(field);

            return label === undefined
                ? []
                : [
                      {
                          title: locale.render(t.context("title")`By ${argument("field")}`, {
                              field: locale.render(label),
                          }),
                          size: CHART,
                          source: charted({
                              groupBy: [{ field, by: "value" }],
                              display: { kind: "chart", form: "bar" },
                          }),
                      },
                  ];
        }),
        {
            title: locale.render(t.context("title")`New per week`),
            size: CHART,
            source: charted({
                orderBy: { createdAt: "desc" },
                groupBy: [{ field: "createdAt", by: "week" }],
                display: { kind: "chart", form: "bar" },
            }),
        },
        {
            title: locale.render(t.context("title")`Number`),
            size: NUMBER,
            source: charted({ display: { kind: "chart", form: "number" } }),
        },
    ];
}
