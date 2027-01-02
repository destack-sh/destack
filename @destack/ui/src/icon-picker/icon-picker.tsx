import { field } from "@destack/object";
import { present, schema } from "@destack/schema";
import { Search } from "@destack/db";
import { CatalogIconName, type IconName } from "@destack/icon";
import type { IconCategoryKey, IconEntry } from "@destack/icon/icons";
import { Icon } from "@destack/ui/icon";
import { type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, size, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    type JSX,
    omit,
    Show,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import {
    Autocomplete,
    AutocompleteState,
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
    GridListState,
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

/** The prefix of the name of a logo or a flag. */
const LAST_PREFIX = /^(?:logo|flag)\//u;

/** The icons in each row of a picker's grid by default. */
const COLUMNS = 9;

/** The sections of an icon picker in the order it lists them, each with its label and icon. */
const SECTIONS = [
    { key: "people", label: t.context("title")`People`, icon: "person-arms-spread" },
    { key: "nature", label: t`Nature and weather`, icon: "leaf" },
    { key: "objects", label: t`Objects and work`, icon: "box" },
    { key: "health", label: t`Health, science and sports`, icon: "heart-pulse" },
    { key: "travel", label: t`Maps and travel`, icon: "plane" },
    { key: "activities", label: t.context("title")`Activities`, icon: "gamepad" },
    { key: "media", label: t`Photo, video and sound`, icon: "camera" },
    { key: "design", label: t`Design and drawing`, icon: "pencil-ruler" },
    { key: "shapes", label: t.context("title")`Shapes`, icon: "shapes" },
    { key: "documents", label: t`Text and files`, icon: "file-text" },
    { key: "communication", label: t.context("title")`Communication`, icon: "message-circle" },
    { key: "technology", label: t`Technology and development`, icon: "code" },
    { key: "symbols", label: t`Arrows and interface`, icon: "move" },
    { key: "brands", label: t.context("title")`Brands`, icon: "badge" },
    { key: "flags", label: t.context("title")`Flags`, icon: "flag" },
] as const;

/** The section each icon category lists its icons in, by the icon's first category. */
const SECTION_OF: Record<IconCategoryKey, (typeof SECTIONS)[number]["key"]> = {
    people: "people",
    emoji: "people",
    social: "people",
    animals: "nature",
    nature: "nature",
    garden: "nature",
    weather: "nature",
    sustainability: "nature",
    home: "objects",
    "food-beverage": "objects",
    shopping: "objects",
    finance: "objects",
    tools: "objects",
    buildings: "objects",
    medical: "health",
    science: "health",
    sports: "health",
    travel: "travel",
    transportation: "travel",
    navigation: "travel",
    celebrations: "activities",
    religion: "activities",
    government: "activities",
    gaming: "activities",
    photography: "media",
    video: "media",
    audio: "media",
    music: "media",
    multimedia: "media",
    design: "design",
    vector: "design",
    rendering: "design",
    modeling: "design",
    layout: "design",
    shapes: "shapes",
    text: "documents",
    files: "documents",
    charts: "documents",
    communication: "communication",
    mail: "communication",
    notifications: "communication",
    engine: "technology",
    infrastructure: "technology",
    development: "technology",
    devices: "technology",
    electronics: "technology",
    connectivity: "technology",
    security: "technology",
    time: "technology",
    math: "technology",
    interface: "symbols",
    arrows: "symbols",
    cursors: "symbols",
    brands: "brands",
    flags: "flags",
};

/** The key of the one section a search lists its icons in, best match first. */
const RESULTS = "results";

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
export interface IconPickerState {
    /** The grid of the icons the search finds. */
    readonly grid: GridListState<IconEntry["name"]>;
    /** Report whether the icons still load, the grid empty meanwhile. */
    readonly isLoading: () => boolean;
    /** Render a cell of the grid. */
    readonly cell: (properties: GridListCellProperties<IconEntry["name"]>) => JSX.Element;
}

/** The nearest icon picker's grid, null outside one. */
const IconPickerContext = createContext<IconPickerState | null>(null);

/** The properties people change in an icon picker's controls and inspector. */
const ICON_PICKER_PROPERTIES = {
    columns: field
        .integer(schema.number().int().min(4).max(12))
        .labeled(t.context("label")`columns`)
        .described(t`The icons in each row of the grid.`)
        .default(COLUMNS),
};

/** The properties of an icon picker besides its declared ones: its handlers and cells. */
export interface IconPickerAttributes extends GridListElementProperties<
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "onChange">
> {
    /** Report the icon a person picked with a click or Enter. */
    readonly onIconSelect: (icon: IconEntry["name"]) => void;
    /** Render an icon of the grid, the picker's own by default. */
    readonly cell?: (properties: GridListCellProperties<IconEntry["name"]>) => JSX.Element;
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
        const autocomplete = new AutocompleteState({});
        const { scheduler } = useEnvironment();
        const icons = createMemo<readonly IconEntry[] | null>(
            async () => await scheduler.run(loadIcons),
            { loadingValue: null },
        );
        const fit = new ColumnFit(() => properties.columns);
        const grid = new GridListState<IconEntry["name"]>({
            sections: () => {
                // lay out none until the icons load
                const loaded = icons();

                return loaded === null
                    ? []
                    : layOutIcons(loaded, autocomplete.value().trim().toLowerCase(), locale());
            },
            key: (icon) => icon,
            text: (icon) => icon,
            columns: fit.columns,
            autocomplete,
            onAction: (icon) => properties.onIconSelect(icon),
        });
        const state: IconPickerState = {
            grid,
            isLoading: () => icons() === null,
            cell: (cell) => (properties.cell ?? IconPickerIcon)(cell),
        };

        return (
            <IconPickerContext value={state}>
                <Autocomplete state={autocomplete}>
                    <GridListProvider state={grid}>
                        {renderElement(
                            "div",
                            "icon-picker",
                            rest,
                            () => [styles.picker, fit.style()],
                            {
                                ref: fit.measure,
                            },
                        )}
                        {fit.render()}
                    </GridListProvider>
                </Autocomplete>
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
            placeholder={locale().render(t.context("label")`Search icons`)}
            aria-label={locale().render(t.context("label")`Search icons`)}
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
            {/* Spinner while the icons load, once they take a while */}
            <Show
                when={!picker.isLoading()}
                fallback={
                    <span data-slot="loading" aria-busy="true" style={{ display: "contents" }}>
                        <GridListLoading data-slot="icon-picker-loading" />
                    </span>
                }
            >
                <GridListEmpty data-slot="icon-picker-empty">
                    {locale().render(t`No icon found`)}
                </GridListEmpty>
                <GridList
                    state={picker.grid}
                    aria-label={locale().render(t.context("title")`Icons`)}
                    data-slot="icon-picker-list"
                    label={(icon) => icon}
                >
                    {picker.cell}
                </GridList>
            </Show>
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
export function IconPickerIcon(properties: GridListCellProperties<IconEntry["name"]>): JSX.Element {
    const rest = omit(properties, "item", "xstyle", "children");

    return (
        <GridListCell
            data-slot="icon-picker-icon"
            {...rest}
            xstyle={[styles.icon, properties.xstyle]}
        >
            {contentOr(properties, () => (
                <Icon icon={properties.item} />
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
            aria-label={locale().render(t.context("label")`Categories`)}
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
    readonly icon: IconEntry["name"] | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.icon}
            fallback={
                <span {...style.attrs(styles.words, styles.placeholder)}>
                    {locale().render(t.context("label")`Pick an icon`)}
                </span>
            }
        >
            {(icon) => (
                <span data-slot="icon-picker-active-icon" {...style.attrs(styles.active)}>
                    <Icon icon={icon()} />
                    <span {...style.attrs(styles.words)}>{CatalogIconName.words(icon())}</span>
                </span>
            )}
        </Show>
    );
}

/** Find the icon of a section by its key. */
function iconOf(key: string): IconName {
    const section = SECTIONS.find((each) => each.key === key);
    if (section === undefined) {
        throw new TypeError(`icon picker section '${key}' is unknown`);
    }

    return section.icon;
}

/** Lay out the icons whose name or words match a search by the first category each belongs to. */
function layOutIcons(
    all: readonly IconEntry[],
    search: string,
    locale: Localization,
): CollectionSection<IconEntry["name"]>[] {
    // find the icons whose name or words match the search
    const found = rankIcons(all, search);

    // list a search's icons best match first, else group them by their first category
    if (search !== "") {
        return [{ key: RESULTS, items: found.map((icon) => icon.name) }];
    }

    return SECTIONS.map((section) => ({
        key: section.key,
        label: locale.render(section.label),
        items: found
            .filter(
                (icon) =>
                    SECTION_OF[present(icon.categories[0], `the category of '${icon.name}'`)] ===
                    section.key,
            )
            .map((icon) => icon.name),
    }));
}

/** Read the nearest icon picker, refusing a part outside one. */
export function useIconPicker(): IconPickerState {
    const picker = useContext(IconPickerContext);
    if (picker === null) {
        throw new TypeError("an icon picker part needs an icon picker around it");
    }

    return picker;
}

/** Find the icons a search matches best, logos and flags last, null until they load. */
export function useIconSearch(
    search: Accessor<string>,
    limit: number,
): Accessor<readonly IconEntry["name"][] | null> {
    // load the icons once
    const { scheduler } = useEnvironment();
    const icons = createMemo<readonly IconEntry[] | null>(
        async () => await scheduler.run(loadIcons),
        { loadingValue: null },
    );

    // rank them once loaded, the same list while it finds the same icons
    return createMemo(
        () => {
            const all = icons();

            return all === null
                ? null
                : rankIcons(all, search())
                      .map((icon) => icon.name)
                      .toSorted((one, other) => Number(isLast(one)) - Number(isLast(other)))
                      .slice(0, limit);
        },
        { equals: (one, other) => one?.join() === other?.join() },
    );
}

/** Report whether a search lists an icon last, as a logo or a flag. */
function isLast(icon: IconEntry["name"]): boolean {
    return LAST_PREFIX.test(icon);
}

/** Rank the icons whose name or words match a search. */
function rankIcons(all: readonly IconEntry[], search: string): IconEntry[] {
    return Search.of(search).rank(all, (icon) => [icon.name, ...icon.tags]);
}

/** Load the icons with their categories and the words that find them. */
async function loadIcons(): Promise<readonly IconEntry[]> {
    const { ICONS } = await import("@destack/icon/icons");

    return ICONS;
}
