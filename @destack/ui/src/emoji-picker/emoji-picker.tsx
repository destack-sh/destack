import { field } from "@destack/object";
import { schema } from "@destack/schema";
import { Search } from "@destack/db";
import type { IconDrawing } from "@destack/icon";
import airplaneIcon from "@destack/icon/phosphor/airplane";
import carrotIcon from "@destack/icon/phosphor/carrot";
import checkCircleIcon from "@destack/icon/phosphor/check-circle";
import flagIcon from "@destack/icon/phosphor/flag";
import handWavingIcon from "@destack/icon/phosphor/hand-waving";
import leafIcon from "@destack/icon/phosphor/leaf";
import lightbulbIcon from "@destack/icon/phosphor/lightbulb";
import smileyIcon from "@destack/icon/phosphor/smiley";
import soccerBallIcon from "@destack/icon/phosphor/soccer-ball";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { Locale, type LocaleTag, type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, radius, size, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createMemo,
    For,
    type JSX,
    Loading,
    omit,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import type { Network } from "@destack/environment";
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
import { Icon } from "../icon/index.ts";
import { contentOr, renderElement } from "../render/index.ts";
import { RadioGroup, RadioGroupItem } from "../radio-group/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The emoji in each row of a picker's grid by default. */
const COLUMNS = 9;

/** The skin tones emoji take, the default first. */
const SKIN_TONES = ["none", "light", "medium-light", "medium", "medium-dark", "dark"] as const;

/** The skin tone after each one, the last wrapping to the default. */
const NEXT_TONES = {
    none: "light",
    light: "medium-light",
    "medium-light": "medium",
    medium: "medium-dark",
    "medium-dark": "dark",
    dark: "none",
} as const;

/** The hand drawn for each skin tone. */
const TONE_HANDS = {
    none: "✋",
    light: "✋🏻",
    "medium-light": "✋🏼",
    medium: "✋🏽",
    "medium-dark": "✋🏾",
    dark: "✋🏿",
} as const;

/** The name of each skin tone. */
const TONE_NAMES = {
    none: t`Default skin tone`,
    light: t`Light skin tone`,
    "medium-light": t`Medium-light skin tone`,
    medium: t`Medium skin tone`,
    "medium-dark": t`Medium-dark skin tone`,
    dark: t`Dark skin tone`,
} as const;

/** The groups of the emoji data people pick from, in order, with their labels and icons. */
const CATEGORIES = [
    { group: 0, label: t`Smileys and emotion`, icon: smileyIcon },
    { group: 1, label: t`People and body`, icon: handWavingIcon },
    { group: 3, label: t`Animals and nature`, icon: leafIcon },
    { group: 4, label: t`Food and drink`, icon: carrotIcon },
    { group: 5, label: t`Travel and places`, icon: airplaneIcon },
    { group: 6, label: t.context("title")`Activities`, icon: soccerBallIcon },
    { group: 7, label: t.context("title")`Objects`, icon: lightbulbIcon },
    { group: 8, label: t.context("title")`Symbols`, icon: checkCircleIcon },
    { group: 9, label: t.context("title")`Flags`, icon: flagIcon },
] as const;

/** The emoji data file of each locale, by language tag. */
const EMOJI_LOCALES: Readonly<Record<string, URL>> = {
    bn: new URL("./data/bn.json", import.meta.url),
    da: new URL("./data/da.json", import.meta.url),
    de: new URL("./data/de.json", import.meta.url),
    en: new URL("./data/en.json", import.meta.url),
    "en-GB": new URL("./data/en-GB.json", import.meta.url),
    es: new URL("./data/es.json", import.meta.url),
    "es-MX": new URL("./data/es-MX.json", import.meta.url),
    et: new URL("./data/et.json", import.meta.url),
    fi: new URL("./data/fi.json", import.meta.url),
    fr: new URL("./data/fr.json", import.meta.url),
    hi: new URL("./data/hi.json", import.meta.url),
    hu: new URL("./data/hu.json", import.meta.url),
    it: new URL("./data/it.json", import.meta.url),
    ja: new URL("./data/ja.json", import.meta.url),
    ko: new URL("./data/ko.json", import.meta.url),
    lt: new URL("./data/lt.json", import.meta.url),
    ms: new URL("./data/ms.json", import.meta.url),
    nb: new URL("./data/nb.json", import.meta.url),
    nl: new URL("./data/nl.json", import.meta.url),
    pl: new URL("./data/pl.json", import.meta.url),
    pt: new URL("./data/pt.json", import.meta.url),
    ru: new URL("./data/ru.json", import.meta.url),
    sv: new URL("./data/sv.json", import.meta.url),
    th: new URL("./data/th.json", import.meta.url),
    uk: new URL("./data/uk.json", import.meta.url),
    vi: new URL("./data/vi.json", import.meta.url),
    zh: new URL("./data/zh.json", import.meta.url),
    "zh-Hant": new URL("./data/zh-Hant.json", import.meta.url),
};

/** A skin tone, none for the default yellow. */
export type SkinTone = (typeof SKIN_TONES)[number];

/** An emoji a picker offers, in the chosen skin tone. */
export interface EmojiEntry {
    /** The emoji. */
    readonly emoji: string;
    /** Its name. */
    readonly label: string;
}

/** An emoji as the compact emoji data describes it. */
const emojiData = schema.object({
    /** The emoji. */
    unicode: schema.string(),
    /** Its name. */
    label: schema.string(),
    /** The words that find it. */
    tags: schema.array(schema.string()).exactOptional(),
    /** Its group, absent for the regional indicators. */
    group: schema.number().exactOptional(),
    /** Its order within the data. */
    order: schema.number().exactOptional(),
    /** Its variants in skin tone order, from the lightest. */
    skins: schema.array(schema.object({ unicode: schema.string() })).exactOptional(),
});

/** An emoji as the compact emoji data describes it. */
type EmojiData = schema.Infer<typeof emojiData>;

/** An emoji people pick: one in a group, which the data orders. */
type PickableEmoji = EmojiData & { readonly group: number; readonly order: number };

/** The skin tone and grid an emoji picker's parts share. */
export interface EmojiPickerControl {
    /** The chosen skin tone. */
    readonly skinTone: Accessor<SkinTone>;
    /** Choose a skin tone. */
    readonly setSkinTone: (skinTone: SkinTone) => void;
    /** The grid of the emoji the search finds. */
    readonly grid: GridListControl<EmojiEntry>;
    /** Render a cell of the grid. */
    readonly cell: (properties: GridListCellProperties<EmojiEntry>) => JSX.Element;
}

/** The nearest emoji picker's skin tone, null outside one. */
const EmojiPickerContext = createContext<EmojiPickerControl | null>(null);

/** The styles of an emoji picker's own parts. */
const styles = style.create({
    emoji: {
        fontSize: `calc(${size[2]} * 0.6)`,
        userSelect: "none",
    },
    active: {
        display: "flex",
        flexGrow: 1,
        alignItems: "center",
        columnGap: space[2],
        minWidth: 0,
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
    tones: {
        display: "flex",
        columnGap: space[1],
    },
    tone: {
        width: size[2],
        height: size[2],
        borderRadius: radius[1],
        fontSize: `calc(${size[2]} * 0.6)`,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":is([aria-checked=true])": color.selected,
        },
        boxShadow: "none",
    },
    selector: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size[2],
        height: size[2],
        borderRadius: radius[1],
        fontSize: `calc(${size[2]} * 0.6)`,
        cursor: "pointer",
    },
});

/** The properties people change in an emoji picker's controls and inspector. */
const EMOJI_PICKER_PROPERTIES = {
    columns: field
        .integer(schema.number().int().min(4).max(12))
        .labeled(t.context("label")`Columns`)
        .described(t`The emoji in each row of the grid.`)
        .default(COLUMNS),
};

/** The properties of an emoji picker besides its declared ones: its handlers and cells. */
export interface EmojiPickerAttributes extends GridListElementProperties<
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "onChange">
> {
    /** Report the emoji a person picked with a click or Enter. */
    readonly onEmojiSelect: (entry: EmojiEntry) => void;
    /** Render an emoji of the grid, the picker's own by default. */
    readonly cell?: (properties: GridListCellProperties<EmojiEntry>) => JSX.Element;
    /** The skin tone, which makes it controlled. */
    readonly skinTone?: SkinTone;
    /** The skin tone at first while uncontrolled, the default yellow by default. */
    readonly defaultSkinTone?: SkinTone;
    /** Handle each change of the skin tone. */
    readonly onSkinToneChange?: (skinTone: SkinTone) => void;
}

/** The styles of an emoji picker's layout. */
const layout = style.create({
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
});

/** Render a picker of emoji around its parts. */
export const EmojiPicker = defineComponent({
    name: "emojiPicker",
    properties: EMOJI_PICKER_PROPERTIES,
    render(
        properties: RenderProperties<EmojiPickerAttributes, typeof EMOJI_PICKER_PROPERTIES>,
    ): JSX.Element {
        // follow the controlled skin tone, else the picker's own
        const locale = useLocale();
        const rest = omit(
            properties,
            "onEmojiSelect",
            "columns",
            "cell",
            "skinTone",
            "defaultSkinTone",
            "onSkinToneChange",
        );
        const [skinTone, setSkinTone] = createControllableSignal<SkinTone>({
            isControlled: () => properties.skinTone !== undefined,
            value: () => properties.skinTone ?? "none",
            defaultValue: untrack(() => properties.defaultSkinTone) ?? "none",
            onChange: (next) => properties.onSkinToneChange?.(next),
        });

        // load the emoji once and lay out the ones the search finds in the chosen tone
        const autocomplete = new AutocompleteControl({});
        const { network } = useEnvironment();
        const emoji = createMemo(
            async () =>
                await loadEmoji(
                    untrack(() => locale.tag),
                    network,
                ),
        );
        const fit = new ColumnFit(() => properties.columns);
        const grid = new GridListControl<EmojiEntry>({
            sections: () =>
                layOutEmoji(emoji(), autocomplete.value().trim().toLowerCase(), skinTone(), locale),
            key: (entry) => entry.emoji,
            text: (entry) => entry.label,
            columns: fit.columns,
            autocomplete,
            onAction: (entry) => properties.onEmojiSelect(entry),
        });
        const control: EmojiPickerControl = {
            skinTone,
            setSkinTone,
            grid,
            cell: (cell) => (properties.cell ?? EmojiPickerEmoji)(cell),
        };

        return (
            <EmojiPickerContext value={control}>
                <AutocompleteContext value={autocomplete}>
                    <GridListProvider control={grid}>
                        {renderElement(
                            "div",
                            "emoji-picker",
                            omit(rest, "children"),
                            () => [layout.picker, fit.style()],
                            {
                                ref: fit.measure,
                                // hold the parts behind one note until the emoji load
                                get children() {
                                    return (
                                        <Loading
                                            fallback={
                                                <GridListLoading data-slot="emoji-picker-loading">
                                                    {locale.render(
                                                        t.context("option")`Loading emoji…`,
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
            </EmojiPickerContext>
        );
    },
});

/** The properties of an emoji picker, its grid's attributes included. */
export type EmojiPickerProperties = ComponentProperties<typeof EmojiPicker>;

/** Render the search of the nearest emoji picker. */
export function EmojiPickerSearch(
    properties: AutocompleteInputProperties & AutocompleteValueProperties,
): JSX.Element {
    // set the picker's search from the field, as frimousse's search does
    const locale = useLocale();
    useAutocomplete().follow(properties);
    const rest = omit(properties, "value", "defaultValue", "onValueChange");

    return (
        <AutocompleteInput
            aria-haspopup="grid"
            data-slot="emoji-picker-search"
            placeholder={locale.render(t.context("label")`Search emoji`)}
            aria-label={locale.render(t.context("label")`Search emoji`)}
            {...rest}
        />
    );
}

/** Render the emoji of the nearest emoji picker by category. */
export function EmojiPickerContent(
    properties: Omit<GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>, "children">,
): JSX.Element {
    const picker = useEmojiPicker();
    const locale = useLocale();

    return (
        <GridListViewport data-slot="emoji-picker-content" {...properties}>
            <GridListEmpty data-slot="emoji-picker-empty">
                {locale.render(t`No emoji found`)}
            </GridListEmpty>
            <GridList
                control={picker.grid}
                aria-label={locale.render(t.context("title")`Emoji`)}
                data-slot="emoji-picker-list"
                label={(entry) => entry.label}
            >
                {picker.cell}
            </GridList>
        </GridListViewport>
    );
}

/** Render the row below the nearest emoji picker's content. */
export function EmojiPickerFooter(
    properties: GridListElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    const rest = omit(properties, "children");

    return renderElement("div", "emoji-picker-footer", rest, layout.footer, {
        get children() {
            return contentOr(properties, () => <EmojiPickerActive />);
        },
    });
}

/** Render one emoji of an emoji picker's grid, marked while active. */
export function EmojiPickerEmoji(properties: GridListCellProperties<EmojiEntry>): JSX.Element {
    const rest = omit(properties, "item", "xstyle", "children");

    return (
        <GridListCell
            data-slot="emoji-picker-emoji"
            {...rest}
            xstyle={[styles.emoji, properties.xstyle]}
        >
            {contentOr(properties, () => properties.item.emoji)}
        </GridListCell>
    );
}

/** Render a button for each category the grid shows, which moves to its first emoji. */
export function EmojiPickerCategories(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children">,
): JSX.Element {
    const locale = useLocale();

    return (
        <GridListSections
            data-slot="emoji-picker-categories"
            aria-label={locale.render(t.context("label")`Categories`)}
            {...properties}
        >
            {(key) => <Icon icon={iconOf(key)} />}
        </GridListSections>
    );
}

/** Render the skin tones of the nearest emoji picker as a radio group. */
export function EmojiPickerSkinTone(
    properties: GridListElementProperties<
        Omit<JSX.HTMLAttributes<HTMLDivElement>, "onKeyDown" | "children">
    >,
): JSX.Element {
    // read the picker and name the group in the person's language
    const picker = useEmojiPicker();
    const locale = useLocale();
    const rest = omit(properties, "xstyle");

    return (
        <RadioGroup
            aria-label={locale.render(t.context("label")`Skin tone`)}
            data-slot="emoji-picker-skin-tone"
            orientation="horizontal"
            value={picker.skinTone()}
            onValueChange={(value) => picker.setSkinTone(skinToneOf(value))}
            {...rest}
            xstyle={[styles.tones, properties.xstyle]}
        >
            <For each={SKIN_TONES}>
                {(tone) => (
                    <RadioGroupItem
                        value={tone}
                        aria-label={locale.render(TONE_NAMES[tone])}
                        xstyle={styles.tone}
                    >
                        {TONE_HANDS[tone]}
                    </RadioGroupItem>
                )}
            </For>
        </RadioGroup>
    );
}

/** Render a button that moves the nearest emoji picker to the next skin tone. */
export function EmojiPickerSkinToneSelector(
    properties: GridListElementProperties<
        Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">
    >,
): JSX.Element {
    // read the picker and the tone after the current one
    const picker = useEmojiPicker();
    const locale = useLocale();
    const rest = omit(properties, "children");

    return renderElement(
        "button",
        "emoji-picker-skin-tone-selector",
        rest,
        [state.hover, styles.selector],
        {
            type: "button" as const,
            get "aria-label"() {
                return locale.render(t`Change the skin tone`);
            },
            onClick: () => picker.setSkinTone(NEXT_TONES[picker.skinTone()]),
            get children() {
                return contentOr(properties, () => TONE_HANDS[picker.skinTone()]);
            },
        },
    );
}

/** Render the nearest picker's active emoji and its name, or a prompt while none is active. */
export function EmojiPickerActive(): JSX.Element {
    const picker = useEmojiPicker();

    return <ActiveEmoji entry={picker.grid.active()} />;
}

/** Render an active emoji and its name, or a prompt to pick one while none is active. */
function ActiveEmoji(properties: {
    /** The active emoji, undefined while none is. */
    readonly entry: EmojiEntry | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show
            when={properties.entry}
            fallback={
                <span {...style.attrs(styles.words, styles.placeholder)}>
                    {locale.render(t`Pick an emoji…`)}
                </span>
            }
        >
            {(entry) => (
                <span data-slot="emoji-picker-active-emoji" {...style.attrs(styles.active)}>
                    <span aria-hidden="true" {...style.attrs(styles.emoji)}>
                        {entry().emoji}
                    </span>
                    <span title={entry().label} {...style.attrs(styles.words)}>
                        {entry().label}
                    </span>
                </span>
            )}
        </Show>
    );
}

/** Read the nearest emoji picker, refusing a part outside one. */
export function useEmojiPicker(): EmojiPickerControl {
    const picker = useContext(EmojiPickerContext);
    if (picker === null) {
        throw new TypeError("an emoji picker part needs an emoji picker around it");
    }

    return picker;
}

/** Read the skin tone of a radio's value, refusing a value of no tone. */
function skinToneOf(value: string): SkinTone {
    const tone = SKIN_TONES.find((entry) => entry === value);
    if (tone === undefined) {
        throw new TypeError(`no skin tone '${value}'`);
    }

    return tone;
}

/** Find the icon of a category by its key, the group's number. */
function iconOf(key: string): IconDrawing {
    const category = CATEGORIES.find((each) => String(each.group) === key);
    if (category === undefined) {
        throw new TypeError(`emoji picker category '${key}' is unknown`);
    }

    return category.icon;
}

/** Lay out the emoji whose name or words match a search by category, each in a skin tone. */
function layOutEmoji(
    all: readonly EmojiData[],
    search: string,
    tone: SkinTone,
    locale: Localization,
): CollectionSection<EmojiEntry>[] {
    // find the emoji whose name or words match the search
    const found = Search.of(search).rank(all, (entry) => [entry.label, ...(entry.tags ?? [])]);

    // group them by category, taking the tone's variant where an emoji has one
    return CATEGORIES.map((category) => ({
        key: String(category.group),
        label: locale.render(category.label),
        items: found
            .filter((entry) => entry.group === category.group)
            .map((entry) => ({
                emoji:
                    (tone === "none"
                        ? undefined
                        : entry.skins?.[SKIN_TONES.indexOf(tone) - 1]?.unicode) ?? entry.unicode,
                label: entry.label,
            })),
    }));
}

/** Load the emoji people pick, with a locale's labels and words, in the data's order. */
export async function loadEmoji(
    tag: LocaleTag,
    network: Pick<Network, "fetch">,
): Promise<readonly PickableEmoji[]> {
    // take the nearest locale the data covers, English otherwise
    const available = Object.keys(EMOJI_LOCALES).map((entry) => Locale.parse(entry));
    const chosen = Locale.negotiate([tag], available) ?? "en";
    const url = EMOJI_LOCALES[chosen];
    if (url === undefined) {
        throw new TypeError(`no emoji data in '${chosen}'`);
    }

    // fetch and read the locale's data
    const response = await network.fetch(new Request(url.href));
    if (!response.ok) {
        throw new TypeError(
            `emoji data of '${chosen}' is unavailable at '${url.href}': status '${String(response.status)}'`,
        );
    }
    const all = schema.array(emojiData).parse(await response.json());

    return all
        .filter((entry): entry is PickableEmoji => entry.group !== undefined)
        .toSorted((left, right) => left.order - right.order);
}
