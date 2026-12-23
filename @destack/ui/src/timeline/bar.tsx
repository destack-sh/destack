import { field } from "@destack/object";
import { swatches } from "@destack/theme/swatch";
import type { Hue } from "@destack/style";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, shadow, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    type JSX,
    omit,
    Show,
    untrack,
    useLocale,
} from "@destack/view";
import { CollectionBuilder } from "../collection/index.ts";
import { Icon } from "../icon/index.ts";
import { Press } from "../interaction/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import {
    Tooltip,
    TooltipContent,
    type TooltipContentProperties,
    TooltipTrigger,
} from "../tooltip/index.ts";
import {
    type TimelineBarState,
    TimelineBarContext,
    type TimelineElementProperties,
    useTimeline,
    useTimelineBar,
    useTimelineRow,
} from "./state.ts";
import { TimelineBarHandle } from "./handle.tsx";
import { rowMarker } from "./marker.stylex.ts";
import { places } from "./places.ts";
import { type TimelineBarVariant, TimelineItem } from "./tree.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surfaces } from "@destack/theme/surface.stylex";

/** The side of a milestone's diamond in pixels, between a dot and a bar's height. */
export const MILESTONE_PIXELS = 12;

/** The pixels a link runs out of its bar's end before it turns down to the next. */
export const LINK_BEND = 8;

/** The side of a milestone's diamond as a length. */
const MILESTONE_SIZE = `${String(MILESTONE_PIXELS)}px`;

/** The share of the track past which a short bar's label is written before it. */
const LABEL_FLIP = 0.75;

/** The styles of a bar and its parts. */
const styles = style.create({
    bar: {
        pointerEvents: "auto",
        position: "absolute",
        insetBlock: space[1],
        boxSizing: "border-box",
        minWidth: stroke.ring,
        borderRadius: radius[2],
        borderWidth: { default: null, [media.forcedColors]: stroke.border },
        borderStyle: { default: null, [media.forcedColors]: "solid" },
        textAlign: "start",
        cursor: "default",
        zIndex: 1,
    },
    // draw the fill on its own, so what fades or turns leaves the parts of the bar alone
    hollow: {
        borderStyle: "none",
        backgroundColor: "transparent",
    },
    fill: {
        position: "absolute",
        inset: 0,
        borderRadius: "inherit",
        borderWidth: { default: null, [media.forcedColors]: stroke.border },
        borderStyle: { default: null, [media.forcedColors]: "solid" },
    },
    summary: {
        // cover the grid, unlike the translucent borders
        backgroundColor: `color-mix(in oklab, ${color.foreground} 12%, ${surfaces.ground})`,
        color: color.foreground,
    },
    // run along the middle of the row, whose label says what it is
    line: {
        insetBlock: `calc(50% - ${space[1]})`,
        paddingInline: 0,
        borderRadius: radius.full,
        forcedColorAdjust: "none",
    },
    lineSummary: {
        backgroundColor: {
            default: `color-mix(in oklab, ${color.foreground} 28%, ${surfaces.ground})`,
            [media.forcedColors]: "CanvasText",
        },
    },
    movable: {
        cursor: { default: "grab", ":active": "grabbing" },
    },
    clipped: {
        color: "transparent",
    },
    label: {
        position: "absolute",
        inset: 0,
        paddingInline: space[2],
        display: "block",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        alignContent: "center",
        pointerEvents: "none",
    },
    beside: {
        position: "absolute",
        insetBlock: 0,
        zIndex: 1,
        display: "flex",
        alignItems: "center",
        marginInline: `${String(LINK_BEND * 2)}px`,
        paddingInline: space[1],
        borderRadius: radius[1],
        backgroundColor: surfaces.ground,
        backgroundImage: {
            default: null,
            [style.when.ancestor(":hover", rowMarker)]: {
                default: null,
                [media.hover]: `linear-gradient(${color.hover}, ${color.hover})`,
            },
        },
        whiteSpace: "nowrap",
        color: color.mutedForeground,
        pointerEvents: "none",
    },
    besideEnd: {
        insetInlineStart: "100%",
    },
    besideStart: {
        insetInlineEnd: "100%",
    },
    besideMilestone: {
        marginInline: `calc(${String(LINK_BEND * 2)}px)`,
    },
    progress: {
        borderInlineEndWidth: { default: null, [media.forcedColors]: stroke.ring },
        borderInlineEndStyle: { default: null, [media.forcedColors]: "solid" },
        position: "absolute",
        insetBlock: 0,
        insetInlineStart: 0,
        borderStartStartRadius: "inherit",
        borderEndStartRadius: "inherit",
        pointerEvents: "none",
    },
    cardLabel: {
        display: "block",
        fontWeight: weight.medium,
    },
    cardDetail: {
        display: "block",
        opacity: 0.8,
        fontVariantNumeric: "tabular-nums",
    },
    milestone: {
        width: MILESTONE_SIZE,
        minWidth: MILESTONE_SIZE,
        height: MILESTONE_SIZE,
        insetBlock: "auto",
        top: `calc(50% - ${MILESTONE_SIZE} / 2)`,
        marginInlineStart: `calc(${MILESTONE_SIZE} / -2)`,
    },
    diamond: {
        borderRadius: radius[1],
        transform: "rotate(45deg)",
    },
    lifted: {
        boxShadow: shadow.overlay,
        zIndex: 3,
    },
    linked: {
        outlineWidth: stroke.ring,
        outlineStyle: "solid",
        outlineColor: swatch.accentMark,
        outlineOffset: stroke.border,
    },
    late: {
        outlineWidth: stroke.ring,
        outlineStyle: "solid",
        outlineColor: swatch.destructiveMark,
        outlineOffset: `calc(-1 * ${stroke.ring})`,
    },
    addon: {
        position: "absolute",
        insetBlock: 0,
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInline: space[1],
        whiteSpace: "nowrap",
    },
    addonEnd: {
        insetInlineStart: "100%",
    },
    addonStart: {
        insetInlineEnd: "100%",
    },
    dates: {
        position: "absolute",
        insetBlockStart: "50%",
        insetInlineStart: "100%",
        transform: "translateY(-50%)",
        marginInlineStart: space[3],
        zIndex: 4,
        paddingBlock: space[1],
        paddingInline: space[2],
        borderRadius: radius[1],
        backgroundColor: color.foreground,
        color: color.inverse,
        whiteSpace: "nowrap",
        pointerEvents: "none",
        fontVariantNumeric: "tabular-nums",
    },
    outside: {
        pointerEvents: "auto",
        position: "absolute",
        insetBlock: space[1],
        zIndex: 2,
        display: "flex",
        alignItems: "center",
        gap: space[1],
        maxWidth: "40%",
        paddingInline: space[2],
        borderRadius: radius.full,
        backgroundColor: color.muted,
        color: color.mutedForeground,
        cursor: "default",
    },
    outsideStart: {
        insetInlineStart: space[1],
    },
    outsideEnd: {
        insetInlineEnd: space[1],
    },
    outsideLabel: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
});

/** The properties of a bar on a timeline's track. */
export type TimelineBarProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> & {
    /** The bar's color, its item's by default. */
    readonly color?: Hue;
    /** How the bar is drawn, as its item says by default. */
    readonly variant?: TimelineBarVariant;
    /** The StyleX styles applied after the bar's. */
    readonly xstyle?: style.Styles;
};

/** Render the bar of a track's item, or a milestone's diamond. */
export function TimelineBar(properties: TimelineBarProperties): JSX.Element {
    // color the bar by its item, a parent's as a summary unless the caller colors it
    const timeline = useTimeline();
    const locale = useLocale();
    const { node } = useTimelineRow();
    const outer = useTimelineBar();
    const { key, item, from, to, isMilestone, isMoving, open } = outer;
    const cards = new CollectionBuilder<symbol>(() => undefined);
    const bar: TimelineBarState = {
        ...outer,
        addCard: () => void cards.add(Symbol("card")),
        hue: () => properties.color ?? outer.hue(),
        variant: () => properties.variant ?? outer.variant(),
    };
    const isLine = (): boolean => bar.variant() === "line" && !isMilestone();
    const isSummary = (): boolean =>
        node().item.key === key &&
        properties.color === undefined &&
        timeline.tree.isSummary(item());
    const isMovable = untrack(() => timeline.options.onItemsChange !== undefined);
    const isLate = (): boolean => TimelineItem.isLate(item());
    const rest = omit(properties, "color", "variant", "children");

    // fill the bar itself, or a layer of it that turns or fades
    const isHollow = (): boolean => isMilestone() || open() !== undefined;
    const fill = (): style.Styles => [
        isLine()
            ? places.fill(swatches[bar.hue()].mark, color.foreground)
            : bar.variant() === "solid" || isMilestone()
              ? places.fill(swatches[bar.hue()].solid, swatches[bar.hue()].label)
              : places.fill(swatches[bar.hue()].tint, swatches[bar.hue()].tintText),
        isSummary() && styles.summary,
        isLine() && isSummary() && styles.lineSummary,
    ];
    const fade = (): style.Styles =>
        open() !== undefined &&
        places.fade((open() === "end") === (locale().direction === "ltr") ? "to right" : "to left");

    // open the item on a press
    const press = new Press({
        onPress: (event) => timeline.press(key, event),
        keys: ["Enter"],
        shouldCancelOnMove: true,
    });

    return (
        <TimelineBarContext value={bar}>
            <Tooltip>
                <TooltipTrigger
                    render={(trigger) =>
                        renderElement(
                            "div",
                            "timeline-bar",
                            mergeProperties(mergeProperties(trigger, rest), {
                                "data-slot": "timeline-bar",
                                get "aria-describedby"() {
                                    return cards.items().length > 0
                                        ? trigger["aria-describedby"]
                                        : undefined;
                                },
                            }),
                            () => [
                                text.xs,
                                state.focus,
                                state.hoverFill,
                                styles.bar,
                                isMilestone()
                                    ? [styles.milestone, places.at(from())]
                                    : places.span(from(), to() - from()),
                                fill(),
                                isHollow() && styles.hollow,
                                isLine() && styles.line,
                                isMovable && styles.movable,
                                isMoving() && styles.lifted,
                                timeline.isLinked(key) && styles.linked,
                                isLate() && styles.late,
                            ],
                            mergeProperties(
                                mergeProperties(
                                    {
                                        role: "group" as const,
                                        get "aria-label"() {
                                            return item().label;
                                        },
                                        ref: bar.register("body"),
                                    },
                                    mergeProperties(
                                        press.attributes(),
                                        isMovable && bar.drags !== undefined ? bar.drags.body : {},
                                    ),
                                ),
                                {
                                    tabindex: -1,
                                    get "data-variant"() {
                                        return bar.variant();
                                    },
                                    get "data-summary"() {
                                        return isSummary() ? "" : undefined;
                                    },
                                    get "data-milestone"() {
                                        return isMilestone() ? "" : undefined;
                                    },
                                    get "data-dragging"() {
                                        return isMoving() ? "" : undefined;
                                    },
                                    get "data-linked"() {
                                        return timeline.isLinked(key) ? "" : undefined;
                                    },
                                    get "data-late"() {
                                        return isLate() ? "" : undefined;
                                    },
                                    get children() {
                                        return (
                                            <>
                                                <Show when={isHollow()}>
                                                    <span
                                                        aria-hidden="true"
                                                        {...style.attrs(
                                                            styles.fill,
                                                            fill(),
                                                            isMilestone() && styles.diamond,
                                                            fade(),
                                                        )}
                                                    />
                                                </Show>
                                                {contentOr(properties, () => (
                                                    <BarParts />
                                                ))}
                                            </>
                                        );
                                    },
                                },
                            ),
                        )
                    }
                />
                <Outside />
            </Tooltip>
        </TimelineBarContext>
    );
}

/** Render the parts of a bar by default: its progress, label, card and handles. */
function BarParts(): JSX.Element {
    const { variant, isMilestone } = useTimelineBar();

    return (
        <>
            <TimelineBarProgress />
            <Show when={variant() !== "line" || isMilestone()}>
                <TimelineBarLabel />
            </Show>
            <TimelineBarCard />
            <TimelineBarHandle edge="progress" />
            <TimelineBarHandle edge="start" />
            <TimelineBarHandle edge="end" />
            <TimelineBarHandle edge="link-start" />
            <TimelineBarHandle edge="link-end" />
        </>
    );
}

/** Render the label of a bar over how much is done, or beside a bar too short for it. */
export function TimelineBarLabel(properties: TimelineElementProperties): JSX.Element {
    // measure whether the label fits
    const timeline = useTimeline();
    const { item, isMilestone, to } = useTimelineBar();
    const [isClipped, setClipped] = createSignal(false, { ownedWrite: true });
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    timeline.observeClip(element, setClipped);
    const measured = untrack(() => item().label);
    createEffect(
        () => item().label,
        (label) => {
            // measure again when the label changes, the observer measuring the first one
            const current = untrack(element);
            if (current !== undefined && label !== measured) {
                setClipped(current.scrollWidth > current.clientWidth + 1);
            }
        },
    );
    const isBeside = (): boolean => isClipped() || isMilestone();

    return (
        <>
            {renderElement(
                "span",
                "timeline-bar-words",
                properties,
                () => [styles.label, isBeside() && styles.clipped],
                {
                    ref: (created: HTMLElement) => void setElement(created),
                    get children() {
                        return item().label;
                    },
                },
            )}
            <Show when={isBeside()}>
                <span
                    data-slot="timeline-bar-label"
                    aria-hidden="true"
                    {...style.attrs(
                        text.xs,
                        styles.beside,
                        to() > LABEL_FLIP ? styles.besideStart : styles.besideEnd,
                        isMilestone() && styles.besideMilestone,
                    )}
                >
                    {contentOr(properties, () => item().label)}
                </span>
            </Show>
        </>
    );
}

/** Render how much of a bar is done, as a fill. */
export function TimelineBarProgress(properties: TimelineElementProperties): JSX.Element {
    const { isMilestone, progress, hue } = useTimelineBar();

    return (
        <Show when={isMilestone() ? undefined : progress()}>
            {(done) =>
                renderElement(
                    "span",
                    "timeline-bar-progress",
                    properties,
                    () => [styles.progress, places.progress(done(), swatches[hue()].mark)],
                    { "aria-hidden": "true" as const },
                )
            }
        </Show>
    );
}

/** Render the card a bar shows on hover, and the dates it lands on while it moves. */
export function TimelineBarCard(properties: TooltipContentProperties): JSX.Element {
    // show the dates it lands on while it moves
    const timeline = useTimeline();
    const { item, isMoving, addCard } = useTimelineBar();
    addCard();

    return (
        <Show
            when={!isMoving()}
            fallback={
                <span
                    data-slot="timeline-bar-dates"
                    aria-hidden="true"
                    {...style.attrs(text.xs, styles.dates)}
                >
                    {timeline.window.rangeLabel(item())}
                </span>
            }
        >
            <TooltipContent
                side="top"
                data-slot="timeline-bar-card"
                onPointerDown={(event: PointerEvent) => event.stopPropagation()}
                {...properties}
            >
                {contentOr(properties, () => (
                    <BarDates />
                ))}
            </TooltipContent>
        </Show>
    );
}

/** Render the label, dates and duration of a bar's item, and when it was planned and is due. */
function BarDates(): JSX.Element {
    // write the dates at the precision of the axis, and how long they are
    const timeline = useTimeline();
    const locale = useLocale();
    const { item, isMilestone, open } = useTimelineBar();
    const length = (): string | undefined => {
        const { start, end } = timeline.tree.drawn(item());

        return isMilestone() || open() !== undefined
            ? undefined
            : timeline.window.durationLabel(end - start);
    };

    return (
        <>
            <span {...style.attrs(styles.cardLabel)}>{item().label}</span>
            <span {...style.attrs(styles.cardDetail)}>
                {timeline.window.rangeLabel(item())}
                <Show when={length()}>{(written) => <>{` · ${written()}`}</>}</Show>
            </span>
            <Show when={item().baseline}>
                {(planned) => (
                    <span {...style.attrs(styles.cardDetail)}>
                        {locale().render(
                            t`Planned ${timeline.window.rangeLabel({ ...item(), ...planned() })}`,
                        )}
                    </span>
                )}
            </Show>
            <Show when={item().deadline}>
                {(deadline) => (
                    <span {...style.attrs(styles.cardDetail)}>
                        {locale().render(
                            t`Due ${timeline.window.rangeLabel({ ...item(), start: deadline(), end: deadline() })}`,
                        )}
                    </span>
                )}
            </Show>
        </>
    );
}

/** The properties people change in a bar addon's controls and inspector. */
const TIMELINE_BAR_ADDON_PROPERTIES = {
    align: field
        .enum({
            start: { title: t.context("option")`Start` },
            end: { title: t.context("option")`End` },
        })
        .labeled(t.context("label")`align`)
        .described(t`The side of the bar it stands at.`)
        .default("end"),
};

/** Render what stands beside a bar, such as a status before it or an assignee after it. */
export const TimelineBarAddon = defineComponent({
    name: "timelineBarAddon",
    properties: TIMELINE_BAR_ADDON_PROPERTIES,
    render(
        properties: RenderProperties<
            TimelineElementProperties,
            typeof TIMELINE_BAR_ADDON_PROPERTIES
        >,
    ): JSX.Element {
        // stand past the bar's edge
        const rest = omit(properties, "align");
        const isStart = (): boolean => properties.align === "start";

        return renderElement(
            "span",
            "timeline-bar-addon",
            rest,
            () => [text.xs, styles.addon, isStart() ? styles.addonStart : styles.addonEnd],
            {
                get "data-align"() {
                    return isStart() ? "start" : "end";
                },
            },
        );
    },
});

/** The properties of what stands beside a bar, its native attributes included. */
export type TimelineBarAddonProperties = ComponentProperties<typeof TimelineBarAddon>;

/** Render a chip at the edge a bar lies past, which brings it into view. */
function Outside(): JSX.Element {
    // read the bars that overlap this one, which stand in start order
    const timeline = useTimeline();
    const locale = useLocale();
    const { node } = useTimelineRow();
    const { key, item, lane, from, to } = useTimelineBar();
    const outside = (): "start" | "end" | undefined => {
        // find the bars beside it
        const bars = timeline.tree.lanes(node().item.key)[lane()] ?? [];
        const index = bars.findIndex((each) => each.key === key);
        const later = bars[index + 1];
        const earlier = bars[index - 1];

        // take the side the bar lies past, where no neighbour lies past it too
        const isNearestBefore =
            later === undefined || timeline.tree.drawn(later).end >= timeline.window.range().start;
        const isNearestAfter =
            earlier === undefined ||
            timeline.tree.drawn(earlier).start <= timeline.window.range().end;
        if (to() < 0 && isNearestBefore) {
            return "start";
        } else if (from() > 1 && isNearestAfter) {
            return "end";
        }
        // show the bar itself
        else {
            return undefined;
        }
    };
    const reveal = (): void => {
        const drawn = timeline.tree.drawn(item());
        timeline.window.reveal((drawn.start + drawn.end) / 2);
    };

    return (
        <Show when={outside()}>
            {(side) => (
                <button
                    type="button"
                    tabindex={-1}
                    data-slot="timeline-bar-outside"
                    data-side={side()}
                    aria-label={locale().render(t`Show ${item().label}`)}
                    onClick={reveal}
                    {...style.attrs(
                        text.xs,
                        state.hover,
                        styles.outside,
                        side() === "start" ? styles.outsideStart : styles.outsideEnd,
                    )}
                >
                    <OutsideLabel
                        side={side()}
                        label={node().item.key === key ? undefined : item().label}
                    />
                </button>
            )}
        </Show>
    );
}

/** Render the label of a chip, with the arrow to the side its bar lies past. */
function OutsideLabel(properties: {
    /** The side the bar lies past. */
    readonly side: "start" | "end";
    /** The label of the bar's item, none where its row says it. */
    readonly label: string | undefined;
}): JSX.Element {
    // point along the reading direction
    const locale = useLocale();
    const isRightToLeft = (): boolean => locale().direction === "rtl";

    return (
        <>
            <Show when={properties.side === "start"}>
                <Icon icon={isRightToLeft() ? "chevron-right" : "chevron-left"} />
            </Show>
            <Show when={properties.label}>
                {(label) => <span {...style.attrs(styles.outsideLabel)}>{label()}</span>}
            </Show>
            <Show when={properties.side === "end"}>
                <Icon icon={isRightToLeft() ? "chevron-left" : "chevron-right"} />
            </Show>
        </>
    );
}
