import { field } from "@destack/object";
import { schema } from "@destack/schema";
import { Search } from "@destack/db";
import type { IconDrawing, PhosphorIconName } from "@destack/icon";
import airplaneIcon from "@destack/icon/phosphor/airplane";
import arrowsOutCardinalIcon from "@destack/icon/phosphor/arrows-out-cardinal";
import chatCircleIcon from "@destack/icon/phosphor/chat-circle";
import codeIcon from "@destack/icon/phosphor/code";
import cubeIcon from "@destack/icon/phosphor/cube";
import gameControllerIcon from "@destack/icon/phosphor/game-controller";
import heartbeatIcon from "@destack/icon/phosphor/heartbeat";
import leafIcon from "@destack/icon/phosphor/leaf";
import personIcon from "@destack/icon/phosphor/person";
import { Icon, LazyIcon } from "@destack/ui/icon";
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
    GridListSections,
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

/** The groups icons are listed under by their first category, people and nature first. */
const CATEGORIES = [
    { key: "people", label: t.context("title")`People`, icon: personIcon, of: ["people"] },
    {
        key: "nature",
        label: t`Nature and weather`,
        icon: leafIcon,
        of: ["nature", "weather"],
    },
    {
        key: "objects",
        label: t`Objects and work`,
        icon: cubeIcon,
        of: ["objects", "office", "commerce", "finances"],
    },
    {
        key: "health",
        label: t`Health and wellness`,
        icon: heartbeatIcon,
        of: ["health & wellness"],
    },
    { key: "travel", label: t`Maps and travel`, icon: airplaneIcon, of: ["maps & travel"] },
    {
        key: "activities",
        label: t`Games and media`,
        icon: gameControllerIcon,
        of: ["games", "media"],
    },
    {
        key: "communication",
        label: t`Communication and design`,
        icon: chatCircleIcon,
        of: ["communications", "design", "editor"],
    },
    {
        key: "technology",
        label: t`Technology and development`,
        icon: codeIcon,
        of: ["technology & development", "system"],
    },
    {
        key: "symbols",
        label: t`Arrows and brands`,
        icon: arrowsOutCardinalIcon,
        of: ["arrows", "brands"],
    },
] as const;

/** The key of the one section a search lists its icons in, best match first. */
const RESULTS = "results";

/** An icon of the icon set with its categories and the words that find it. */
interface IconData {
    /** The icon's name. */
    readonly name: PhosphorIconName;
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
    readonly grid: GridListControl<PhosphorIconName>;
    /** Render a cell of the grid. */
    readonly cell: (properties: GridListCellProperties<PhosphorIconName>) => JSX.Element;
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
    readonly onIconSelect: (icon: PhosphorIconName) => void;
    /** Render an icon of the grid, the picker's own by default. */
    readonly cell?: (properties: GridListCellProperties<PhosphorIconName>) => JSX.Element;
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
        const rest = omit(properties, "onIconSelect", "columns", "cell");
        const autocomplete = new AutocompleteControl({});
        const icons = createMemo(async () => await loadIcons());
        const fit = new ColumnFit(() => properties.columns);
        const grid = new GridListControl<PhosphorIconName>({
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
    const rest = omit(properties, "children");

    return renderElement("div", "icon-picker-footer", rest, styles.footer, {
        get children() {
            return contentOr(properties, () => <IconPickerActive />);
        },
    });
}

/** Render one icon of an icon picker's grid, marked while active. */
export function IconPickerIcon(properties: GridListCellProperties<PhosphorIconName>): JSX.Element {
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

/** Render a button for each category the grid shows, which moves to its first icon. */
export function IconPickerCategories(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children">,
): JSX.Element {
    const locale = useLocale();

    return (
        <GridListSections
            data-slot="icon-picker-categories"
            aria-label={locale.render(t.context("label")`Categories`)}
            {...properties}
        >
            {(key) => <Icon icon={iconOf(key)} />}
        </GridListSections>
    );
}

/** Render the nearest picker's active icon and its name, or a prompt while none is active. */
export function IconPickerActive(): JSX.Element {
    const picker = useIconPicker();

    return <ActiveIcon icon={picker.grid.active()} />;
}

/** Render an active icon and its name, or a prompt to pick one while none is active. */
function ActiveIcon(properties: {
    /** The active icon, undefined while none is. */
    readonly icon: PhosphorIconName | undefined;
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

/** Find the icon of a category by its key. */
function iconOf(key: string): IconDrawing {
    const category = CATEGORIES.find((each) => each.key === key);
    if (category === undefined) {
        throw new TypeError(`icon picker category '${key}' is unknown`);
    }

    return category.icon;
}

/** Lay out the icons whose name or words match a search by the first category each belongs to. */
function layOutIcons(
    all: readonly IconData[],
    search: string,
    locale: Localization,
): CollectionSection<PhosphorIconName>[] {
    // find the icons whose name or words match the search
    const found = Search.of(search).rank(all, (icon) => [icon.name, ...icon.tags]);

    // list a search's icons best match first, else group them by their first category
    if (search !== "") {
        return [{ key: RESULTS, items: found.map((icon) => icon.name) }];
    }

    return CATEGORIES.map((category) => ({
        key: category.key,
        label: locale.render(category.label),
        items: found
            .filter((icon) => category.of.some((each) => each === icon.categories[0]))
            .map((icon) => icon.name),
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
export async function loadIcons(): Promise<readonly IconData[]> {
    // load the icon set
    const { ICONS } = await import("@destack/icon/icons");

    // require each icon's first category among the listed ones, which group it
    const listed = new Set<string>(CATEGORIES.flatMap((category) => category.of));
    const unlisted = ICONS.find((icon) => !listed.has(icon.categories[0] ?? ""));
    if (unlisted !== undefined) {
        throw new TypeError(`icon '${unlisted.name}' is in no listed category`);
    }

    return ICONS;
}
