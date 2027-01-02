import { argument, type Localization, t } from "@destack/locale";
import {
    Layout,
    LayoutArrangement,
    ObjectDisplay,
    type ObjectType,
    type ScreenSize,
} from "@destack/object";
import { type Accessor, createMemo, mapArray, useClient, useLocale, useQuery } from "@destack/view";
import type { WidgetPreset } from "@destack/view/declare";
import { useFrame } from "../../frame/context.ts";
import type { ListingSource } from "./widget.ts";

/** The size of a total: a title, large text, a trend and a small chart. */
const TOTAL: ScreenSize = { columns: 3, rows: 4 };

/** The size of a chart: a title over some four bars. */
const CHART: ScreenSize = { columns: 6, rows: 5 };

/** The size of a display with a grid of days or columns. */
const WIDE: ScreenSize = { columns: 8, rows: 9 };

/** The displays that need the wide size. */
const WIDE_KINDS: ReadonlySet<ObjectDisplay["kind"]> = new Set(["board", "calendar", "timeline"]);

/** Follow the lists of the app that a person adds. */
export default function useAppListingPresets(): Accessor<readonly WidgetPreset[]> {
    const view = useFrame();

    return useListingPresets(() => view.collections);
}

/** Follow what a person adds of some types: the layouts, then the charts and the total. */
export function useListingPresets(
    types: Accessor<readonly ObjectType[]>,
    sourceOf?: (type: ObjectType) => WidgetPreset["source"],
): Accessor<readonly WidgetPreset[]> {
    // offer one list of a type without an object to show
    const locale = useLocale();
    const listed = mapArray(types, (type) => {
        // read whether the type has any object
        const client = useClient({ objects: type });
        const first = useQuery(() => client.objects.findFirst({}));
        const all = createMemo(() => {
            // filter by the type itself without another source
            const title = titleOf(type, locale());
            const { icon = "shapes" } = type.declared;
            const source = sourceOf?.(type) ?? { title, icon: { icon } };

            return presetsOf(type, locale()).map((preset) => ({ ...preset, source }));
        });

        return createMemo(() =>
            first.status() === "complete" && first() === undefined ? all().slice(0, 1) : all(),
        );
    });

    return createMemo(() => listed().flatMap((presets) => presets()));
}

/** Write what a person calls the objects of a type. */
function titleOf(type: ObjectType, locale: Localization): string {
    return locale.capitalize(locale.render(type.declared.title, { count: 2 }));
}

/** List the layouts of a type, a chart for each group and the total. */
function presetsOf(type: ObjectType, locale: Localization): readonly WidgetPreset[] {
    // show each layout as declared
    const object = type.typeReference;
    const layouts = type.layouts.filter(({ name }) => name !== Layout.tree.name);
    const listed = layouts.map(({ name, title, display }) => ({
        title,
        keywords: [ObjectDisplay.titles[display.kind]],
        ...(WIDE_KINDS.has(display.kind) ? { size: WIDE } : {}),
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

    // group the presets below the type's title
    const group = titleOf(type, locale);
    const sources = [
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
                          keywords: [ObjectDisplay.titles.chart],
                          size: CHART,
                          source: charted({
                              groupBy: [{ field, by: "value" }],
                              display: { kind: "chart", form: "bar" },
                          }),
                      },
                  ];
        }),
        {
            title: locale.render(t.context("title")`Total`),
            keywords: [ObjectDisplay.titles.chart],
            size: TOTAL,
            source: charted({ display: { kind: "chart", form: "number" } }),
        },
    ];

    return sources.map(({ source, ...preset }) => ({
        ...preset,
        group,
        properties: { source },
    }));
}
