import { ObjectAppearance, type TimedOccurrence } from "@destack/object";
import { argument, t } from "@destack/locale";
import { type PlainDate, present, TimeZone } from "@destack/schema";
import { transition } from "@destack/theme/motion";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { media } from "@destack/style/media.stylex";
import { surface } from "@destack/theme/surface";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import {
    color,
    icon,
    radius,
    shadow,
    size,
    space,
    stroke,
    weight,
} from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    For,
    type JSX,
    LookupObject,
    omit,
    Show,
    useContext,
    useEnvironment,
    useLocale,
    useObject,
    useObjectAppearance,
} from "@destack/view";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { Button } from "../button/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { Icon } from "../icon/index.ts";
import { LineText } from "../line-text/index.ts";
import { useObjectNavigation } from "../object-chip/index.ts";
import { ObjectTitleInput } from "../object-header/index.ts";
import { ObjectCover, useObjectColors, useObjectOccurrence } from "../object-cover/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";
import {
    ObjectFieldLabel,
    ObjectPropertiesValues,
    ObjectProperty,
} from "../object-properties/index.ts";
import { ObjectSummaryFields } from "../object-summary/index.ts";
import { PanelSectionList } from "../panel/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { PopoverContext, PopoverTitle } from "../popover/index.ts";
import { ObjectFieldIcon, ObjectFieldTone, ObjectFieldValue } from "../value-field/index.ts";
import { MOMENT, RelativeTime } from "../relative-time/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import { cardMarker, plainMarker } from "./card.stylex.ts";

/** A day in milliseconds, within which a card tells how soon an object starts. */
const DAY = 24 * 60 * 60 * 1000;

/** The lines of an object's description its card shows at most. */
const DESCRIPTION_LINES = 4;

/** A card with a cover, or whose picture is drawn. */
const COVERED =
    ":has([data-slot=object-card-cover], [data-slot=object-card-picture] [data-slot=object-picture])";

/** A card whose link has no frame. */
const PLAIN = style.when.ancestor(":is(*)", plainMarker);

/** The styles of an object's card. */
const styles = style.create({
    // reach the layer's edges, then keep the same room on every side
    card: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minInlineSize: 0,
        minBlockSize: 0,
        marginBlockStart: `calc(-1 * ${inset.top})`,
        marginBlockEnd: `calc(-1 * ${inset.size})`,
        marginInline: `calc(-1 * ${inset.size})`,
        padding: { default: space[4], [PLAIN]: 0 },
    },
    // skip an unreadable object
    link: {
        display: { default: "flex", ":empty": "none" },
        flexDirection: "column",
        minInlineSize: 0,
        overflow: "hidden",
        borderRadius: radius[4],
        color: "inherit",
        textDecoration: "none",
    },
    // stand on the page as every card does
    framed: {
        boxShadow: {
            default: `0 0 0 ${stroke.border} ${color.border}, ${shadow.raised}`,
            ":hover": {
                default: null,
                [media.hover]: `0 0 0 ${stroke.border} ${color.input}, ${shadow.raised}`,
            },
        },
    },
    // lie in a card without a frame
    plain: {
        borderRadius: radius[3],
        backgroundColor: "transparent",
    },
    waiting: {
        aspectRatio: "3 / 2",
    },
    // fill the card to its edges
    cover: {
        aspectRatio: "3 / 2",
        flexShrink: 1,
        minBlockSize: 0,
        minInlineSize: 0,
        marginBlockStart: { default: `calc(-1 * ${space[4]})`, [PLAIN]: 0 },
        marginBlockEnd: { default: space[3], [PLAIN]: space[2] },
        marginInline: { default: `calc(-1 * ${space[4]})`, [PLAIN]: 0 },
        overflow: "hidden",
        borderRadius: { default: 0, [PLAIN]: radius[3] },
        backgroundColor: color.muted,
        borderBlockEndWidth: { default: stroke.border, [PLAIN]: 0 },
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
        // darken a picture alone under the pointer
        filter: {
            default: null,
            [style.when.ancestor(":hover", plainMarker)]: {
                default: null,
                [media.hover]: "brightness(0.96)",
            },
        },
    },
    // take no room without a picture, in a box that still comes near the screen
    picture: {
        aspectRatio: { default: "auto", ":has([data-slot=object-picture])": "3 / 2" },
    },
    header: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
    },
    // end the icon at the card's room, its button's padding outside
    open: {
        alignSelf: "start",
        flexShrink: 0,
        marginInlineEnd: `calc(-1 * ${space[2]})`,
    },
    // set the title over the first fact, beside the tile
    heading: {
        display: "flex",
        alignItems: "center",
        gap: space[3],
        flexGrow: 1,
        minInlineSize: 0,
    },
    lines: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        flexGrow: 1,
        minInlineSize: 0,
    },
    title: {
        minInlineSize: 0,
        fontWeight: weight.medium,
        color: color.foreground,
    },
    // write the title on one line below a picture, so every picture is as high
    words: {
        display: { default: "inline", [style.when.ancestor(COVERED, cardMarker)]: "block" },
        overflow: { default: null, [style.when.ancestor(COVERED, cardMarker)]: "hidden" },
        textOverflow: "ellipsis",
        whiteSpace: { default: null, [style.when.ancestor(COVERED, cardMarker)]: "nowrap" },
    },
    line: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
    // write what the object is below a picture, where the tile is left out
    kind: {
        display: {
            default: "none",
            [style.when.ancestor(COVERED, cardMarker)]: "flex",
        },
        alignItems: "center",
        gap: space[1],
        minInlineSize: 0,
        overflow: "hidden",
        [icons.size]: space[4],
    },
    mark: (tone: string) => ({ display: "inline-grid", color: tone }),
    // cut the first fact short before the time
    first: {
        display: {
            default: "block",
            ":empty": "none",
            [style.when.ancestor(COVERED, cardMarker)]: "none",
        },
        minInlineSize: 0,
        marginInlineEnd: "auto",
        overflowX: { default: null, ":not(:last-child)": "clip" },
        textOverflow: "ellipsis",
    },
    recency: { flexShrink: 0, marginInlineStart: "auto" },
    // set the pencil before the time
    moment: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    // start the text of the button at the title, on a line as low as plain text
    time: {
        height: "auto",
        minHeight: 0,
        paddingBlock: 0,
        marginInlineStart: `calc(-1 * ${space[2]})`,
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // leave the tile out below a picture, which shows the object already
    tile: {
        display: {
            default: "grid",
            [style.when.ancestor(COVERED, cardMarker)]: "none",
        },
        placeItems: "center",
        alignContent: "center",
        flexShrink: 0,
        boxSizing: "border-box",
        inlineSize: size[3],
        blockSize: size[3],
        borderRadius: radius[3],
        [icons.size]: icon.lg,
    },
    fill: (solid: string, label: string) => ({ backgroundColor: solid, color: label }),
    // set the month over the day, as a tear-off calendar does
    month: {
        fontWeight: weight.semibold,
        textTransform: "uppercase",
        lineHeight: 1,
        fontSize: `calc(${size[3]} / 4)`,
    },
    day: {
        fontWeight: weight.semibold,
        lineHeight: 1.1,
        fontVariantNumeric: "tabular-nums",
    },
    description: {
        display: "-webkit-box",
        overflow: "hidden",
        margin: 0,
        marginBlockStart: space[3],
        color: color.mutedForeground,
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: DESCRIPTION_LINES,
    },
    // set the facts beside each other, under a line
    facts: {
        display: "flex",
        flexWrap: "wrap",
        columnGap: space[4],
        rowGap: space[1],
        marginBlockStart: space[3],
        paddingBlockStart: space[3],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    // cut a value too long for its line
    fact: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
        maxInlineSize: "100%",
        overflow: "hidden",
    },
    // leave the last row's own room out of the card's
    fields: {
        marginBlockStart: space[2],
        marginBlockEnd: `calc(-1 * ${space[2]})`,
    },
});

/** An object as the parts of its card read it. */
interface ObjectCardState {
    /** The object's type and row. */
    readonly object: Accessor<LookupObject>;
    /** How the object looks. */
    readonly appearance: Accessor<ObjectAppearance>;
    /** The color of the object, else of its parent, else of its app. */
    readonly color: Accessor<SwatchName>;
    /** When the object takes place, absent for one without times. */
    readonly occurrence: Accessor<TimedOccurrence | undefined>;
    /** The field its first fact shows, absent where no field of its card has a value. */
    readonly first: Accessor<string | undefined>;
    /** Whether a press opened the card, which then edits the object. */
    readonly isEditable: boolean;
}

/** The nearest object card, null outside one. */
const ObjectCardContext = createContext<ObjectCardState | null>(null);

/** The properties of an object's card. */
export interface ObjectCardProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The date of the occurrence, its first by default. */
    readonly date?: PlainDate | undefined;
    /** The card's parts. */
    readonly children: JSX.Element;
}

/** Render an object at a glance once it is read, to edit in a popover and to read elsewhere. */
export function ObjectCard(properties: ObjectCardProperties): JSX.Element {
    // follow the object and how it looks
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.reference);
    const found = useObject(() => properties.reference);
    const colors = useObjectColors(() => properties.reference);
    const isEditable = useContext(PopoverContext) !== null;

    return (
        <Show when={found()}>
            {(object) => {
                // follow when it takes place
                const occurrence = useObjectOccurrence(object, () => properties.date);

                return (
                    <ObjectCardContext
                        value={{
                            object,
                            appearance: () =>
                                appearance() ?? ObjectAppearance.absent("missing", locale()),
                            color: colors.ground,
                            occurrence,
                            first: () =>
                                occurrence() === undefined
                                    ? filled(object())[0]
                                    : object().type.timed?.property,
                            isEditable,
                        }}
                    >
                        <div
                            data-slot="object-card"
                            {...style.attrs(styles.card, transition.arrival, cardMarker)}
                        >
                            {properties.children}
                        </div>
                    </ObjectCardContext>
                );
            }}
        </Show>
    );
}

/** Render the object's cover across the top of its card. */
export function ObjectCardCover(): JSX.Element {
    const card = useObjectCard();

    return (
        <div data-slot="object-card-cover" {...style.attrs(styles.cover)}>
            <ObjectCover object={card.object()} />
        </div>
    );
}

/** Render the object's picture across the top of a card that lists its fields, if it has one. */
export function ObjectCardPicture(): JSX.Element {
    const card = useObjectCard();

    return (
        <div data-slot="object-card-picture" {...style.attrs(styles.cover, styles.picture)}>
            <ObjectPicture object={card.object().type} row={card.object().row} />
        </div>
    );
}

/** The properties of an object's card that links to its page. */
export interface ObjectCardLinkProperties {
    /** Whether the link is a card of its own, as by default, or lies in one. */
    readonly variant?: "card" | "plain";
    /** The object. */
    readonly reference: ObjectReference;
    /** The card's parts. */
    readonly children: JSX.Element;
}

/** Render an object's card on a surface of its own that links to its page, named by its title. */
export function ObjectCardLink(properties: ObjectCardLinkProperties): JSX.Element {
    const navigation = useObjectNavigation();
    const appearance = useObjectAppearance(() => properties.reference);

    return (
        <a
            data-slot="object-card-link"
            {...style.attrs(
                surface.card,
                styles.link,
                properties.variant === "plain" ? [styles.plain, plainMarker] : styles.framed,
            )}
            {...navigation.link(properties.reference, appearance.object())}
            aria-label={appearance()?.title}
        >
            <AsyncBoundary fallback={<div {...style.attrs(styles.waiting)} />}>
                <ObjectCard reference={properties.reference}>{properties.children}</ObjectCard>
            </AsyncBoundary>
        </a>
    );
}

/** Render the empty surface of a card, where the objects to show are still unknown. */
export function ObjectCardSkeleton(): JSX.Element {
    return (
        <div
            data-slot="object-card-skeleton"
            aria-hidden="true"
            {...style.attrs(surface.card, styles.link, styles.framed)}
        >
            <div {...style.attrs(styles.waiting)} />
        </div>
    );
}

/** The properties of an object card's header. */
export interface ObjectCardHeaderProperties {
    /** The title, then the buttons. */
    readonly children: JSX.Element;
}

/** Render the line with the object's title and its buttons. */
export function ObjectCardHeader(properties: ObjectCardHeaderProperties): JSX.Element {
    return (
        <div data-slot="object-card-header" {...style.attrs(styles.header)}>
            {properties.children}
        </div>
    );
}

/** The properties of an object card's title. */
export interface ObjectCardTitleProperties {
    /** The styles of the title, applied after its own. */
    readonly xstyle?: style.Styles;
    /** What follows the first fact, such as when the object changed. */
    readonly children?: JSX.Element;
}

/** Render the object's tile, its title, to edit in a popover, and its first fact. */
export function ObjectCardTitle(properties: ObjectCardTitleProperties): JSX.Element {
    // read what the object is
    const card = useObjectCard();
    const locale = useLocale();
    const object = () => card.object();

    return (
        <div data-slot="object-card-title" {...style.attrs(styles.heading)}>
            <ObjectCardTile />
            <div {...style.attrs(styles.lines)}>
                <Show
                    when={card.isEditable}
                    fallback={
                        <div {...style.attrs(text.base, styles.title, properties.xstyle)}>
                            <span {...style.attrs(styles.words)}>
                                <LineText text={card.appearance().title} />
                            </span>
                        </div>
                    }
                >
                    <PopoverTitle xstyle={[text.base, styles.title]}>
                        <ObjectTitleInput object={object().type} row={object().row} />
                    </PopoverTitle>
                </Show>
                <div {...style.attrs(text.sm, styles.line)}>
                    <span data-slot="object-card-kind" {...style.attrs(styles.kind)}>
                        <span
                            aria-hidden="true"
                            {...style.attrs(styles.mark(swatches[card.color()].mark))}
                        >
                            <Icon icon={object().type.declared.icon ?? "shapes"} />
                        </span>
                        {locale().capitalize(
                            locale().render(object().type.declared.title, { count: 1 }),
                        )}
                    </span>
                    <div {...style.attrs(styles.first)}>
                        <ObjectCardLine />
                    </div>
                    {properties.children}
                </div>
            </div>
        </div>
    );
}

/** Render the object's tile: a face, the day it takes place, or its icon. */
function ObjectCardTile(): JSX.Element {
    // read the object
    const card = useObjectCard();
    const locale = useLocale();
    const reference = () => LookupObject.reference(card.object());

    // show a principal by its face
    const isFace = () => LookupObject.isPerson(card.object());

    return (
        <Show when={!isFace()} fallback={<ObjectAvatar reference={reference()} size="lg" />}>
            <span
                data-slot="object-card-tile"
                aria-hidden="true"
                {...style.attrs(styles.tile, fillOf(card.color()))}
            >
                <Show
                    when={card.occurrence()}
                    fallback={
                        <ObjectIcon
                            reference={reference()}
                            appearance={omit(card.appearance(), "color")}
                        />
                    }
                >
                    {(occurrence) => (
                        <>
                            <span {...style.attrs(styles.month)}>
                                {locale().plainDate(occurrence().date, { month: "short" })}
                            </span>
                            <span {...style.attrs(text.base, styles.day)}>
                                {locale().plainDate(occurrence().date, { day: "numeric" })}
                            </span>
                        </>
                    )}
                </Show>
            </span>
        </Show>
    );
}

/** Render the first fact: when the object takes place, else its first field with a value. */
function ObjectCardLine(): JSX.Element {
    const card = useObjectCard();
    const object = () => card.object();

    return (
        <Show
            when={card.occurrence()}
            fallback={
                <Show when={card.first()}>
                    {(name) => (
                        <ObjectFieldValue
                            object={object().type}
                            row={object().row}
                            name={name()}
                            properties={{}}
                        />
                    )}
                </Show>
            }
        >
            {(occurrence) => (
                <Show
                    when={card.isEditable}
                    fallback={<ObjectCardTime occurrence={occurrence()} />}
                >
                    <ObjectSummaryFields
                        object={object().type}
                        row={object().row}
                        names={object().type.timed?.inputs ?? []}
                        xstyle={styles.time}
                    >
                        <ObjectCardTime occurrence={occurrence()} />
                    </ObjectSummaryFields>
                </Show>
            )}
        </Show>
    );
}

/** Render when an object takes place, and how soon within a day. */
function ObjectCardTime(properties: {
    /** When it takes place. */
    readonly occurrence: TimedOccurrence;
}): JSX.Element {
    // write its weekday and times, whole days without times
    const locale = useLocale();
    const { clock } = useEnvironment();
    const span = () => {
        const { start, end, isWholeDay } = properties.occurrence;
        const time = { weekday: "short", hour: "numeric", minute: "2-digit" } as const;

        return isWholeDay
            ? locale().plainDate(properties.occurrence.date, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
              })
            : locale().dateRange(start, end, time);
    };

    // tell how soon it starts, that it runs, or how far a whole day is
    const soon = () => {
        // count a whole day in days
        const { date, start, end, isWholeDay } = properties.occurrence;
        const now = clock.now();
        if (isWholeDay) {
            return locale().relativeDay(date, TimeZone.date(locale().timeZone, now));
        }

        // leave out one that is over or more than a day away
        return end <= now || start - now > DAY
            ? undefined
            : locale().relative(Math.max(start, now), now, { precision: "minute" });
    };

    // color it as the field it comes from, such as an overdue date
    const card = useObjectCard();
    const field = () => present(card.object().type.timed, "the times of a card's object").property;

    return (
        <ObjectFieldTone object={card.object().type} row={card.object().row} name={field()}>
            {[span(), soon()].filter((each) => each !== undefined).join(" · ")}
        </ObjectFieldTone>
    );
}

/** The properties of when an object was opened or changed. */
export interface ObjectCardRecencyProperties {
    /** When the person last opened the object, absent where they did not. */
    readonly readAt?: number | undefined;
}

/** Render the time of the object, else when the person opened it, or a pencil and its last edit. */
export function ObjectCardRecency(properties: ObjectCardRecencyProperties): JSX.Element {
    // read its time, the last edit where the type declares none
    const card = useObjectCard();
    const locale = useLocale();
    const { clock } = useEnvironment();
    const time = () => {
        const { type, row } = card.object();

        return type.time(row, { now: clock.now(), timeZone: locale().timeZone });
    };
    const isOwn = () => card.object().type.presentation.time !== undefined;
    const isChanged = () => !isOwn() && (time() ?? 0) > (properties.readAt ?? 0);
    const sentence = (when: string) => {
        // write an own time alone, else what happened then
        if (isOwn()) {
            return when;
        }

        return locale().render(
            isChanged()
                ? t.context("label")`Edited ${argument("when")}`
                : t.context("label")`Opened ${argument("when")}`,
            { when },
        );
    };

    return (
        <Show when={isOwn() || isChanged() ? time() : properties.readAt}>
            {(at) => (
                <RelativeTime
                    value={at()}
                    title={sentence(locale().date(at(), MOMENT))}
                    xstyle={styles.recency}
                >
                    {(when) => (
                        <>
                            {/* Sentence for screen readers */}
                            <VisuallyHidden>{sentence(when)}</VisuallyHidden>

                            {/* Pencil of a change, and the time */}
                            <span aria-hidden="true" {...style.attrs(styles.moment)}>
                                <Show when={isChanged()}>
                                    <Icon icon="pencil" />
                                </Show>
                                {when}
                            </span>
                        </>
                    )}
                </RelativeTime>
            )}
        </Show>
    );
}

/** Render the button that opens the object's page, which takes the focus. */
export function ObjectCardOpen(): JSX.Element {
    // read the card and where pages open
    const card = useObjectCard();
    const locale = useLocale();
    const navigation = useObjectNavigation();

    return (
        <Button
            variant="ghost"
            size="sm"
            isIconOnly
            autofocus
            aria-label={locale().render(t.context("action")`Open page`)}
            xstyle={styles.open}
            onClick={() => navigation.open(LookupObject.reference(card.object()), "here")}
        >
            <Icon icon="arrow-up-right" />
        </Button>
    );
}

/** Render the first lines of the object's description, nothing without one. */
export function ObjectCardDescription(): JSX.Element {
    const card = useObjectCard();

    return (
        <Show when={card.appearance().description}>
            {(description) => <p {...style.attrs(text.sm, styles.description)}>{description()}</p>}
        </Show>
    );
}

/** The properties of an object card's fields. */
export interface ObjectCardFieldsProperties {
    /** The lines, by default the fields the object's type puts on its card. */
    readonly children?: JSX.Element;
}

/** Render the facts after the first: on one line to read, a row each to set in a popover. */
export function ObjectCardFields(properties: ObjectCardFieldsProperties): JSX.Element {
    const card = useObjectCard();
    const rows = () => rest(fieldsOf(card.object()), card.first());

    return (
        <Show when={card.isEditable} fallback={properties.children ?? <ObjectCardFacts />}>
            <div data-slot="object-card-fields" {...style.attrs(styles.fields)}>
                <PanelSectionList of={card.object().row.id}>
                    {properties.children ?? (
                        <ObjectPropertiesValues>
                            <For each={rows()}>
                                {(name) => (
                                    <ObjectProperty
                                        object={card.object().type}
                                        rows={[card.object().row]}
                                        name={name}
                                    />
                                )}
                            </For>
                        </ObjectPropertiesValues>
                    )}
                </PanelSectionList>
            </div>
        </Show>
    );
}

/** Render the fields with a value after the first, each by its icon. */
function ObjectCardFacts(): JSX.Element {
    // list what follows the first fact
    const card = useObjectCard();
    const names = () => rest(filled(card.object()), card.first());

    return (
        <Show when={names().length > 0}>
            <div data-slot="object-card-facts" {...style.attrs(text.sm, styles.facts)}>
                <For each={names()}>
                    {(name) => (
                        <span {...style.attrs(styles.fact)}>
                            <ObjectFieldIcon object={card.object().type} name={name} />
                            <VisuallyHidden>
                                <ObjectFieldLabel object={card.object().type} name={name} />
                            </VisuallyHidden>
                            <ObjectFieldValue
                                object={card.object().type}
                                row={card.object().row}
                                name={name}
                                properties={{}}
                            />
                        </span>
                    )}
                </For>
            </div>
        </Show>
    );
}

/** Read the nearest object card, failing outside one. */
function useObjectCard(): ObjectCardState {
    const card = useContext(ObjectCardContext);
    if (card === null) {
        throw new TypeError("object card parts need an object card around them");
    }

    return card;
}

/** List the fields of an object's card its row has, as a row omits concealed ones. */
function fieldsOf({ type, row }: LookupObject): readonly string[] {
    return type.card.filter((name) => type.value(row, name) !== undefined);
}

/** List the fields of an object's card with a value. */
function filled(object: LookupObject): readonly string[] {
    return fieldsOf(object).filter((name) => object.type.hasValue(object.row, name));
}

/** List the names after leaving out the first fact's. */
function rest(names: readonly string[], first: string | undefined): readonly string[] {
    return names.filter((name) => name !== first);
}

/** Fill a card's icon with a color. */
function fillOf(name: SwatchName): style.Styles {
    return styles.fill(swatches[name].solid, swatches[name].label);
}
