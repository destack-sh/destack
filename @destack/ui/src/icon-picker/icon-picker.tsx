import { field } from "@destack/object";
import { schema } from "@destack/schema";
import { Search } from "@destack/db";
import type { IconName } from "@destack/icon";
import { LazyIcon } from "@destack/ui/icon";
import { type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, size, space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createMemo,
    type JSX,
    Loading,
    omit,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import {
    AutocompleteContext,
    AutocompleteControl,
    AutocompleteInput,
    type AutocompleteInputProperties,
    type AutocompleteValueProperties,
    useAutocomplete,
} from "../autocomplete/index.ts";
import type { CollectionSection } from "../collection/index.ts";
import {
    GridList,
    GridListCell,
    type GridListCellProperties,
    GridListControl,
    ColumnFit,
    type GridListElementProperties,
    GridListEmpty,
    GridListLoading,
    GridListProvider,
    GridListViewport,
} from "../grid-list/index.ts";
import { contentOr, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The icons in each row of a picker's grid by default. */
const COLUMNS = 9;

/** The categories icons are grouped under, by the first one each belongs to, with their labels. */
const CATEGORIES = [
    { key: "arrows", label: t.context("title")`Arrows` },
    { key: "brands", label: t.context("title")`Brands` },
    { key: "commerce", label: t.context("title")`Commerce` },
    { key: "communications", label: t.context("title")`Communications` },
    { key: "design", label: t.context("title")`Design` },
    { key: "editor", label: t.context("title")`Editor` },
    { key: "finances", label: t.context("title")`Finances` },
    { key: "games", label: t.context("title")`Games` },
    { key: "health & wellness", label: t`Health and wellness` },
    { key: "maps & travel", label: t`Maps and travel` },
    { key: "media", label: t.context("title")`Media` },
    { key: "nature", label: t.context("title")`Nature` },
    { key: "objects", label: t.context("title")`Objects` },
    { key: "office", label: t.context("title")`Office` },
    { key: "people", label: t.context("title")`People` },
    { key: "system", label: t.context("title")`System` },
    { key: "technology & development", label: t`Technology and development` },
    { key: "weather", label: t.context("title")`Weather` },
] as const;

/** An icon of the icon set with its categories and the words that find it. */
interface IconData {
    /** The icon's name. */
    readonly name: IconName;
    /** The categories it belongs to, the first one grouping it. */
    readonly categories: readonly string[];
    /** The words that find it. */
    readonly tags: readonly string[];
}

/** The styles of an icon picker's own parts. */
const styles = style.create({
    picker: {
        display: "flex",
        flexDirection: "column",
        rowGap: space[2],
    },
    footer: {
        display: "flex",
        alignItems: "center",
        columnGap: space[2],
        minHeight: size[2],
    },
    icon: {
        color: color.foreground,
    },
    active: {
        display: "flex",
        flexGrow: 1,
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
        color: color.foreground,
    },
    // keep the footer's height whatever a name's length
    words: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    placeholder: {
        color: color.mutedForeground,
    },
});

/** The grid an icon picker's parts share. */
export interface IconPickerControl {
    /** The grid of the icons the search finds. */
    readonly grid: GridListControl<IconName>;
    /** Render a cell of the grid. */
    readonly cell: (properties: GridListCellProperties<IconName>) => JSX.Element;
    /** Render the active icon where the footer shows it. */
    readonly activeCell: (icon: IconName | undefined) => JSX.Element;
}

/** The nearest icon picker's grid, null outside one. */
const IconPickerContext = createContext<IconPickerControl | null>(null);

/** The properties people change in an icon picker's controls and inspector. */
const ICON_PICKER_PROPERTIES = {
    columns: field
        .integer(schema.number().int().min(4).max(12))
        .labeled(t.context("label")`Columns`)
        .described(t`The icons in each row of the grid.`)
        .default(COLUMNS),
};

/** The properties of an icon picker besides its declared ones: its handlers and cells. */
export interface IconPickerAttributes extends GridListElementProperties<
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "onChange">
> {
    /** Report the icon a person picked with a click or Enter. */
    readonly onIconSelect: (icon: IconName) => void;
    /** Render an icon of the grid, the picker's own by default. */
    readonly cell?: (properties: GridListCellProperties<IconName>) => JSX.Element;
    /** Render the active icon where the footer shows it, undefined while none is. */
    readonly activeCell?: (icon: IconName | undefined) => JSX.Element;
}

/** Render a picker of the icon set's icons around its parts. */
export const IconPicker = defineComponent({
    name: "iconPicker",
    properties: ICON_PICKER_PROPERTIES,
    render(
        properties: RenderProperties<IconPickerAttributes, typeof ICON_PICKER_PROPERTIES>,
    ): JSX.Element {
        // load the icons once and lay out the ones the search finds by category
        const locale = useLocale();
        const rest = omit(properties, "onIconSelect", "columns", "cell", "activeCell");
        const autocomplete = new AutocompleteControl({});
        const icons = createMemo(async () => await loadIcons());
        const fit = new ColumnFit(() => properties.columns);
        const grid = new GridListControl<IconName>({
            sections: () => layOutIcons(icons(), autocomplete.value().trim().toLowerCase(), locale),
            key: (icon) => icon,
            text: (icon) => icon,
            columns: fit.columns,
            autocomplete,
            onAction: (icon) => properties.onIconSelect(icon),
        });
        const control: IconPickerControl = {
            grid,
            cell: (cell) => (properties.cell ?? IconPickerIcon)(cell),
            activeCell: (icon) =>
                properties.activeCell === undefined ? (
                    <ActiveIcon icon={icon} />
                ) : (
                    properties.activeCell(icon)
                ),
        };

        return (
            <IconPickerContext value={control}>
                <AutocompleteContext value={autocomplete}>
                    <GridListProvider control={grid}>
                        {renderElement(
                            "div",
                            "icon-picker",
                            omit(rest, "children"),
                            () => [styles.picker, fit.style()],
                            {
                                ref: fit.measure,
                                // hold the parts behind one note until the icons load
                                get children() {
                                    return (
                                        <Loading
                                            fallback={
                                                <GridListLoading data-slot="icon-picker-loading">
                                                    {locale.render(
                                                        t.context("option")`Loading icons…`,
                                                    )}
                                                </GridListLoading>
                                            }
                                        >
                                            {properties.children}
                                        </Loading>
                                    );
                                },
                            },
                        )}
                        {fit.render()}
                    </GridListProvider>
                </AutocompleteContext>
            </IconPickerContext>
        );
    },
});

/** The properties of an icon picker, its grid's attributes included. */
export type IconPickerProperties = ComponentProperties<typeof IconPicker>;

/** Render the search of the nearest icon picker. */
export function IconPickerSearch(
    properties: AutocompleteInputProperties & AutocompleteValueProperties,
): JSX.Element {
    // set the picker's search from the field, as frimousse's search does
    const locale = useLocale();
    useAutocomplete().follow(properties);
    const rest = omit(properties, "value", "defaultValue", "onValueChange");

    return (
        <AutocompleteInput
            aria-haspopup="grid"
            data-slot="icon-picker-search"
            placeholder={locale.render(t.context("label")`Search icons`)}
            aria-label={locale.render(t.context("label")`Search icons`)}
            {...rest}
        />
    );
}

/** Render the icons of the nearest icon picker by category. */
export function IconPickerContent(
    properties: Omit<GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>, "children">,
): JSX.Element {
    const picker = useIconPicker();
    const locale = useLocale();

    return (
        <GridListViewport data-slot="icon-picker-content" {...properties}>
            <GridListEmpty data-slot="icon-picker-empty">
                {locale.render(t`No icon found`)}
            </GridListEmpty>
            <GridList
                control={picker.grid}
                aria-label={locale.render(t.context("title")`Icons`)}
                data-slot="icon-picker-list"
                label={(icon) => icon}
            >
                {picker.cell}
            </GridList>
        </GridListViewport>
    );
}

/** Render the row below the nearest icon picker's content. */
export function IconPickerFooter(
    properties: GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const picker = useIconPicker();
    const rest = omit(properties, "children");

    return renderElement("div", "icon-picker-footer", rest, styles.footer, {
        get children() {
            return (
                <>
                    {picker.activeCell(picker.grid.active())}
                    {properties.children}
                </>
            );
        },
    });
}

/** Render one icon of an icon picker's grid, marked while active. */
export function IconPickerIcon(properties: GridListCellProperties<IconName>): JSX.Element {
    const rest = omit(properties, "item", "xstyle", "children");

    return (
        <GridListCell
            data-slot="icon-picker-icon"
            {...rest}
            xstyle={[styles.icon, properties.xstyle]}
        >
            {contentOr(properties, () => (
                <LazyIcon name={properties.item} />
            ))}
        </GridListCell>
    );
}

/** Render the active icon and its name, or a prompt to pick one while none is active. */
function ActiveIcon(properties: {
    /** The active icon, undefined while none is. */
    readonly icon: IconName | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.icon}
            fallback={
                <span {...style.attrs(styles.words, styles.placeholder)}>
                    {locale.render(t`Pick an icon…`)}
                </span>
            }
        >
            {(icon) => (
                <span data-slot="icon-picker-active-icon" {...style.attrs(styles.active)}>
                    <LazyIcon name={icon()} />
                    <span title={icon()} {...style.attrs(styles.words)}>
                        {icon()}
                    </span>
                </span>
            )}
        </Show>
    );
}

/** Lay out the icons whose name or words match a search by the first category each belongs to. */
function layOutIcons(
    all: readonly IconData[],
    search: string,
    locale: Localization,
): CollectionSection<IconName>[] {
    // find the icons whose name or words match the search
    const found = Search.of(search).rank(all, (icon) => [icon.name, ...icon.tags]);

    // group them by their first category
    return CATEGORIES.map((category) => ({
        key: category.key,
        label: locale.render(category.label),
        items: found.filter((icon) => icon.categories[0] === category.key).map((icon) => icon.name),
    }));
}

/** Read the nearest icon picker, refusing a part outside one. */
export function useIconPicker(): IconPickerControl {
    const picker = useContext(IconPickerContext);
    if (picker === null) {
        throw new TypeError("an icon picker part needs an icon picker around it");
    }

    return picker;
}

/** Load the icons with their categories and the words that find them. */
async function loadIcons(): Promise<readonly IconData[]> {
    // load the icon set
    const { ICONS } = await import("@destack/icon/icons");

    // require each icon's first category among the listed ones, which group it
    const listed = new Set<string>(CATEGORIES.map((category) => category.key));
    const unlisted = ICONS.find((icon) => !listed.has(icon.categories[0] ?? ""));
    if (unlisted !== undefined) {
        throw new TypeError(`icon '${unlisted.name}' is in no listed category`);
    }

    return ICONS;
}
