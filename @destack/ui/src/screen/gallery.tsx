import { Search } from "@destack/db";
import { argument, t } from "@destack/locale";
import type { ScreenSize } from "@destack/object";
import { isSameList } from "@destack/schema";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { SearchContext } from "../highlight/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderActions, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { Inspector } from "../inspector/index.ts";
import { isRenderedAtOnce, onNear } from "../near/near.ts";
import { SearchField } from "../search-field/index.ts";
import { Tabs, TabsList, TabsTrigger } from "../tabs/index.ts";
import {
    WidgetContent,
    WidgetFailure,
    WidgetGallery,
    WidgetGalleryItem,
    WidgetPreview,
} from "../widget/index.ts";
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    mapArray,
    Show,
    untrack,
    useLocale,
} from "@destack/view";
import type { Widget, WidgetPreset } from "@destack/view/declare";
import type { ScreenArrangement } from "./arrangement.ts";
import { useWidgetPresets } from "./preset.ts";

/** The cells of every preview: few columns, so the text stays readable at half a panel's width. */
const PREVIEW: ScreenSize = { columns: 3, rows: 4 };
/** The cells of a wide preset's preview, in the same proportions. */
const WIDE_PREVIEW: ScreenSize = { columns: 6, rows: 8 };
/** The fewest columns of a wide preset, such as a calendar. */
const WIDE_COLUMNS = 8;

/** The value of the filter that shows the widgets of every app and type. */
const EVERY = "*";

/** A widget and a preset that a person adds. */
interface ScreenGalleryEntry {
    /** The widget. */
    readonly widget: Widget;
    /** The preset. */
    readonly preset: WidgetPreset;
}

/** The styles of a gallery. */
const styles = style.create({
    // stretch a section across the gallery
    section: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        gridColumn: "1 / -1",
        marginBlockStart: space[4],
    },
    empty: { color: color.mutedForeground, margin: 0 },
    heading: { color: color.foreground, fontWeight: weight.medium },
});

/** Render the widgets a person adds, each as on the screen. */
export function ScreenGallery(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widgets. */
    readonly widgets: readonly Widget[];
}): JSX.Element {
    // edit one screen
    const locale = useLocale();
    const arrangement = untrack(() => properties.arrangement);

    // read the presets of the widgets, those that fit an area first
    const presets = mapArray(
        () => properties.widgets,
        (widget) => {
            const list = useWidgetPresets(widget);

            return createMemo(() => list().map((preset) => ({ widget, preset })));
        },
    );
    const entries = createMemo(() => {
        const area = arrangement.draft()?.area;
        const isFitting = ({ widget: { sizes } }: ScreenGalleryEntry) =>
            area === undefined ||
            (sizes.smallest.columns <= area.columns && sizes.smallest.rows <= area.rows);

        return presets()
            .flatMap((list) => list())
            .toSorted((one, other) => Number(isFitting(other)) - Number(isFitting(one)));
    });

    // filter by an app or a type, once there are several
    const [choice, choose] = createSignal(EVERY);
    const sources = createMemo(
        () => [
            ...new Map(
                entries().flatMap(({ preset: { source } }) =>
                    source === undefined ? [] : [[source.title, source] as const],
                ),
            ).values(),
        ],
        { equals: isSameList },
    );
    const source = () => (sources().some(({ title }) => title === choice()) ? choice() : EVERY);

    // rank what the person searches for, the best first
    const [text, setText] = createSignal("");
    const textsOf = ({ widget, preset }: ScreenGalleryEntry) => [
        locale().render(preset.title ?? widget.title),
        ...[preset.group, preset.source?.title, widget.title, ...(preset.keywords ?? [])].flatMap(
            (word) => (word === undefined ? [] : [locale().render(word)]),
        ),
    ];
    const search = createMemo(() => correct(Search.of(text()), entries().map(textsOf)));
    const results = createMemo(() => {
        const candidates = entries().filter(
            ({ preset }) => source() === EVERY || preset.source?.title === source(),
        );

        return search().rank(candidates, textsOf);
    });
    const groups = createMemo(() => [...Map.groupBy(results(), ({ preset }) => preset.group)]);

    // search from the keys once a person draws an area
    let input: HTMLInputElement | undefined;
    createEffect(
        () => arrangement.draft() !== undefined,
        (isDrafting) => {
            if (isDrafting) {
                input?.focus({ preventScroll: true });
            }
        },
    );

    return (
        <>
            <FrameHeader>
                <HeaderTitle>{locale().render(t.context("title")`Widgets`)}</HeaderTitle>
                <HeaderActions>
                    {/* The screen that code defines */}
                    <Show when={arrangement.isChanged()}>
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale().render(t.context("action")`Reset screen`)}
                            onClick={arrangement.reset}
                        >
                            <Icon icon="rotate-ccw" />
                        </Button>
                    </Show>
                </HeaderActions>
            </FrameHeader>
            <Inspector
                onKeyDown={({ key, defaultPrevented }) => {
                    // drop the area
                    if (key === "Escape" && !defaultPrevented) {
                        arrangement.select([]);
                    }
                }}
            >
                <SearchField
                    ref={(element) => (input = element)}
                    value={text()}
                    onValueChange={setText}
                    onKeyDown={({ key }) => {
                        // add the best match
                        const [best] = results();
                        if (key === "Enter" && best !== undefined && !search().isEmpty) {
                            addEntry(arrangement, best);
                        }
                    }}
                />
                <Show when={sources().length > 1}>
                    <Tabs value={source()} onValueChange={choose}>
                        <TabsList aria-label={locale().render(t.context("label")`Filter`)}>
                            <TabsTrigger value={EVERY}>
                                {locale().render(t.context("label")`All`)}
                            </TabsTrigger>
                            <For each={sources()} keyed={({ title }) => title}>
                                {(each) => (
                                    <TabsTrigger value={each().title}>
                                        <ChoiceIcon
                                            choice={{
                                                value: each().title,
                                                title: each().title,
                                                icon: each().icon,
                                            }}
                                        />
                                        {each().title}
                                    </TabsTrigger>
                                )}
                            </For>
                        </TabsList>
                    </Tabs>
                </Show>
                <Show when={entries().length > 0 && results().length === 0}>
                    <p {...style.attrs(styles.empty)}>
                        {locale().render(t.context("title")`No results`)}
                    </p>
                </Show>
                <SearchContext value={search}>
                    <WidgetGallery>
                        <For each={groups()} keyed={([group]) => group}>
                            {(each) => (
                                <ScreenGalleryGroup title={each()[0]}>
                                    <For each={each()[1]} keyed={({ preset }) => preset}>
                                        {(entry) => (
                                            <ScreenGalleryItem
                                                arrangement={arrangement}
                                                entry={untrack(entry)}
                                            />
                                        )}
                                    </For>
                                </ScreenGalleryGroup>
                            )}
                        </For>
                    </WidgetGallery>
                </SearchContext>
            </Inspector>
        </>
    );
}

/** Render the presets of a group under the title, or in line without one. */
function ScreenGalleryGroup(properties: {
    /** The title, none for presets without a group. */
    readonly title: string | undefined;
    /** The presets. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Show when={properties.title} fallback={properties.children}>
            {(title) => (
                <section aria-label={title()} {...style.attrs(styles.section)}>
                    <div {...style.attrs(styles.heading)}>{title()}</div>
                    <WidgetGallery>{properties.children}</WidgetGallery>
                </section>
            )}
        </Show>
    );
}

/** Render a preset that a person adds. */
function ScreenGalleryItem(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widget and the preset. */
    readonly entry: ScreenGalleryEntry;
}): JSX.Element {
    // describe the widget as the screen stores one
    const locale = useLocale();
    const { arrangement, entry: source } = untrack(() => properties);
    const { widget, preset } = source;
    const { component: Content } = widget;
    const name = () => locale().render(preset.title ?? widget.title);
    const entry = () => widget.entry(preset, arrangement.draft()?.area);
    const add = () => addEntry(arrangement, source);

    // draw a wide preset smaller, such as a calendar with a week
    const isWide = preset.size !== undefined && preset.size.columns >= WIDE_COLUMNS;
    const size = isWide ? WIDE_PREVIEW : PREVIEW;

    // leave the title to the name below the preview
    const values = () =>
        widget.values({
            ...entry().properties,
            ...("title" in widget.properties ? { title: false } : {}),
        });

    // draw the content once a person scrolls near
    const [element, setElement] = createSignal<HTMLElement>();
    const [isNear, setNear] = createSignal(isRenderedAtOnce(), { ownedWrite: true });
    onNear(element, () => void setNear(true));

    return (
        <WidgetGalleryItem
            title={name()}
            label={locale().render(t.context("action")`Add ${argument("widget")}`, {
                widget: name(),
            })}
            onAdd={add}
            onPoint={(isPointed) => arrangement.preview(isPointed ? entry() : undefined)}
        >
            <WidgetPreview
                size={size}
                landing={entry().size}
                widget={JSON.stringify(entry())}
                variant="card"
                onClick={add}
            >
                <Show when={isNear()} fallback={<div ref={setElement} />}>
                    <AsyncBoundary fallback={null} failure={WidgetFailure}>
                        <WidgetContent>
                            <Content {...values()} />
                        </WidgetContent>
                    </AsyncBoundary>
                </Show>
            </WidgetPreview>
        </WidgetGalleryItem>
    );
}

/** Add a widget to a screen, in the area that the person draws. */
function addEntry(arrangement: ScreenArrangement, { widget, preset }: ScreenGalleryEntry): void {
    const area = arrangement.draft()?.area;
    arrangement.add(widget.entry(preset, area), area);
}

/** Replace each word that no text has with the closest one, such as after a typo. */
function correct(search: Search, texts: readonly (readonly string[])[]): Search {
    // leave a search that finds something
    if (texts.some((each) => search.score(each) !== undefined)) {
        return search;
    }

    // count the texts of each word
    const words = texts.flatMap((each) => [...new Set(Search.of(each.join(" ")).words)]);
    const terms = [...Map.groupBy(words, (word) => word)].map(([term, { length }]) => ({
        term,
        rows: length,
    }));
    const { length } = search.words;

    return new Search(
        search.words.map(
            (word, index) => Search.closest(word, terms, index === length - 1) ?? word,
        ),
        search.phrases,
    );
}
