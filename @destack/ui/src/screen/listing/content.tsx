import type { ObjectDisplay, ObjectRow, ObjectType, ScreenSize } from "@destack/object";
import {
    createMemo,
    createSignal,
    type JSX,
    LayoutQuery,
    Match,
    Switch,
    useAppearance,
    Show,
    untrack,
    useLayoutSource,
    useLink,
    useLocale,
} from "@destack/view";
import type { ViewQuery } from "@destack/view/declare";
import { useFrame } from "../../frame/context.ts";
import { ObjectChart } from "../../object-chart/index.ts";
import { ObjectLayoutDisplay } from "../../object-layout/index.ts";
import { ObjectRowIcon } from "../../avatar/index.ts";
import {
    useWidgetSize,
    WidgetBleed,
    WidgetEmpty,
    WidgetFlow,
    WidgetGroup,
    WidgetHeader,
    WidgetLine,
    WidgetLineMedia,
    WidgetLineTitle,
    WidgetLink,
    WidgetTitle,
} from "../../widget/index.ts";
import { useListingCatalog } from "./catalog.ts";
import { ListingSource } from "./widget.ts";

/** The lines for each row of the grid: a row with its gap is 52 pixels, a line is 40. */
const LINES = 2;

/** The fewest columns with room for groups and fields: 5 columns are some 450 pixels. */
const WIDE = 5;

/** The smallest size of each display: lines replace a list or a table in fewer columns. */
const SMALLEST: Readonly<Record<ObjectDisplay["kind"], ScreenSize>> = {
    list: { columns: 2, rows: 3 },
    table: { columns: 2, rows: 3 },
    feed: { columns: 3, rows: 4 },
    gallery: { columns: 3, rows: 4 },
    board: { columns: 4, rows: 5 },
    timeline: { columns: 4, rows: 5 },
    calendar: { columns: 4, rows: 7 },
    chart: { columns: 2, rows: 3 },
};

/** The properties of a listing widget. */
export interface ListingProperties {
    /** Whether the title shows. */
    readonly title: boolean;
    /** The objects to show, absent for the first list of the app. */
    readonly source?: ListingSource | undefined;
}

/** Render the objects that a person chose for a widget of an app. */
export default function AppListing(properties: ListingProperties): JSX.Element {
    const view = useFrame();

    return <Listing {...properties} types={view.collections} />;
}

/** Render the objects that a person chose, of one of some types. */
export function Listing(
    properties: ListingProperties & {
        /** The types a person can choose, the first by default. */
        readonly types: readonly ObjectType[];
    },
): JSX.Element {
    // find the chosen type
    const shown = createMemo(() => ListingSource.type(properties.source, properties.types));

    return (
        <Show when={shown()} keyed>
            {(type) => (
                <ListingContent
                    type={type}
                    source={properties.source}
                    isTitled={properties.title}
                />
            )}
        </Show>
    );
}

/** Render the title, then the objects of a type in a layout. */
function ListingContent(properties: {
    /** The type. */
    readonly type: ObjectType;
    /** The layout with the arrangement and the filter of the widget, undefined for the first. */
    readonly source: ListingSource | undefined;
    /** Whether the title shows. */
    readonly isTitled: boolean;
}): JSX.Element {
    // read the objects in the layout, on the day a person moved to
    const type = untrack(() => properties.type);
    const [moved, setMoved] = createSignal<Pick<ViewQuery, "day">>({});
    const catalog = useListingCatalog(type, () => properties.source);
    const query = new LayoutQuery(useLayoutSource(type), {
        catalog,
        get within() {
            return properties.source?.where ?? {};
        },
        // show the chosen layout, and move a calendar without the page
        location: {
            query: () => {
                const layout = properties.source?.layout;

                return { ...(layout === undefined ? {} : { layout }), ...moved() };
            },
            navigate: ({ day }) => void setMoved(day === undefined ? {} : { day }),
        },
    });

    // title the widget as the sidebar titles the layout
    const view = useFrame();
    const link = useLink(view);
    const locale = useLocale();
    const plural = () => locale().capitalize(locale().render(type.declared.title, { count: 2 }));
    const title = () => {
        const layout = catalog.title(properties.source?.layout);

        return layout === undefined ? plural() : locale().render(layout);
    };

    // draw lines where the display lacks room, as on a phone
    const smallest = () => SMALLEST[query.layout().display.kind];
    const size = useWidgetSize({ smallest });
    const isShort = () => {
        // compare the size with the needs of the display
        const { columns, rows } = size();
        const { kind } = query.layout().display;
        const isNarrow = (kind === "list" || kind === "table") && columns < WIDE;

        return isNarrow || columns < smallest().columns || rows < smallest().rows;
    };

    // draw a chart in line with the title, without the room of a page
    const chart = () => {
        const { display } = query.layout();

        return display.kind === "chart" ? display : undefined;
    };

    return (
        <>
            <Show when={view.listing(type)}>
                {(route) => (
                    <WidgetLink
                        {...link({
                            route: route(),
                            parameters: {},
                            query: { layout: properties.source?.layout, phase: undefined },
                        })}
                        aria-label={title()}
                    />
                )}
            </Show>
            <Show when={properties.isTitled}>
                <WidgetHeader>
                    <WidgetTitle>{title()}</WidgetTitle>
                </WidgetHeader>
            </Show>
            <Show
                when={!query.isEmpty()}
                fallback={
                    <WidgetEmpty icon={type.declared.icon ?? "list"} status={query.groups.status()}>
                        {plural()}
                    </WidgetEmpty>
                }
            >
                <Switch>
                    <Match when={isShort() && chart() === undefined}>
                        <ListingLines query={query} />
                    </Match>
                    <Match when={chart()}>
                        {(display) => <ObjectChart query={query} display={display()} />}
                    </Match>
                    <Match when={true}>
                        <WidgetBleed>
                            <ObjectLayoutDisplay query={query} />
                        </WidgetBleed>
                    </Match>
                </Switch>
            </Show>
        </>
    );
}

/** Render the first objects of a query as one line each, as many as the widget has room for. */
function ListingLines(properties: {
    /** The query. */
    readonly query: LayoutQuery<ObjectRow>;
}): JSX.Element {
    // list the objects of all groups
    const { type } = untrack(() => properties.query.catalog);
    const appearance = useAppearance(type);
    const size = useWidgetSize();
    const rows = () =>
        properties.query
            .groups()
            .flatMap((group) => group.leaves())
            .flatMap((group) => group.rows)
            .slice(0, LINES * size().rows);

    return (
        <WidgetFlow isLimited>
            <WidgetGroup each={rows()} keyed={({ id }) => id}>
                {(row) => (
                    <WidgetLine object={type.reference(row().scope, row().id)}>
                        <WidgetLineMedia>
                            <ObjectRowIcon object={type} row={row()} />
                        </WidgetLineMedia>
                        <WidgetLineTitle>{appearance(row()).title}</WidgetLineTitle>
                    </WidgetLine>
                )}
            </WidgetGroup>
        </WidgetFlow>
    );
}
