import { argument, t } from "@destack/locale";
import type { DeclarationReference } from "@destack/package/declare";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, space, swatch } from "@destack/theme/tokens.stylex";
import {
    For,
    type JSX,
    Show,
    type StatusEntry,
    type StatusProgress,
    type StatusRow,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import { PopoverHeader, PopoverTitle } from "../popover/index.ts";
import {
    Progress,
    ProgressCircle,
    ProgressCircleRange,
    ProgressCircleTrack,
    ProgressRange,
    ProgressTrack,
} from "../progress/index.ts";

/** The stroke of a ring with a share, in its 20 unit view box: about 3px at the mark's size. */
const RING_WIDTH = 4;

/** The drop of a row's mark, centring the mark on the title's line. */
const MARK_OFFSET = `calc((1lh - ${icon.base}) / 2)`;

/** The styles of a status: its mark, and its panel of rows. */
const styles = style.create({
    mark: {
        display: "inline-flex",
        flexShrink: 0,
        inlineSize: icon.base,
        blockSize: icon.base,
    },
    share: {
        color: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
    },
    success: {
        color: swatch.successMark,
    },
    warning: {
        color: swatch.warningMark,
    },
    danger: {
        color: swatch.destructiveMark,
    },
    ringTrack: {
        strokeWidth: RING_WIDTH,
        opacity: 0.3,
    },
    ringRange: {
        strokeWidth: RING_WIDTH,
    },
    header: {
        flexDirection: "row",
        alignItems: "center",
        gap: space[2],
        // leave the space below to the rows
        marginBlockEnd: 0,
        paddingBlockStart: space[2],
        paddingInline: space[2],
    },
    open: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    rowMark: {
        alignSelf: "start",
        marginBlockStart: MARK_OFFSET,
    },
    title: {
        display: "flex",
        // set its value beside the first line
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: space[2],
        inlineSize: "100%",
    },
    text: {
        // wrap beside its value, inside a long word too
        minInlineSize: 0,
        overflowWrap: "anywhere",
    },
    value: {
        // show a short value such as `1h 12m` or `1,204 / 3,000`, the rest on hover
        flexShrink: 0,
        maxInlineSize: "16ch",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: "normal",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // set the rows below the title, in line with it
    row: {
        paddingBlock: space[2],
        paddingInline: space[2],
        borderWidth: 0,
    },
    // leave the weight to the panel's title
    line: { fontWeight: "normal" },
    // mute a row of text alone, in as many lines as it needs
    plain: { color: color.mutedForeground },
    // set the buttons apart from the detail above
    actions: { marginBlockStart: space[2] },
    bar: {
        inlineSize: "100%",
        marginBlock: space[1],
    },
});

/** The properties of a status's panel. */
export interface StatusPanelProperties {
    /** The status. */
    readonly entry: StatusEntry;
    /** Run the status's action, or a row's with the row's input values. */
    readonly onRun: (action: DeclarationReference, input: JsonObject) => void;
}

/** The properties of one row of a status's panel. */
export interface StatusPanelItemProperties {
    /** The row. */
    readonly row: StatusRow;
    /** Run the row's action with its input values. */
    readonly onRun: (action: DeclarationReference, input: JsonObject) => void;
}

/** The properties of a status's mark. */
export interface StatusMarkProperties {
    /** The icon, none without one. */
    readonly icon: StatusRow["icon"];
    /** The tone, the default without one. */
    readonly tone: StatusRow["tone"];
    /** The progress, none without work. */
    readonly progress: StatusProgress | undefined;
}

/** Render a status's panel: what it shows, its action, and a row for each piece of work. */
export function StatusPanel(properties: StatusPanelProperties): JSX.Element {
    const locale = useLocale();

    return (
        <>
            {/* What it shows, then the status's own action */}
            <PopoverHeader xstyle={styles.header}>
                <PopoverTitle>{properties.entry.content.text}</PopoverTitle>
                <Show when={properties.entry.content.action}>
                    {(action) => (
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale().render(
                                t.context("action")`Open ${argument("status")}`,
                                {
                                    status: properties.entry.title,
                                },
                            )}
                            onClick={() => properties.onRun(action(), {})}
                            xstyle={styles.open}
                        >
                            <Icon icon="arrow-right" />
                        </Button>
                    )}
                </Show>
            </PopoverHeader>

            {/* A row for each piece of work */}
            <ItemGroup>
                <For each={properties.entry.content.rows ?? []}>
                    {(row) => <StatusPanelItem row={row} onRun={properties.onRun} />}
                </For>
            </ItemGroup>
        </>
    );
}

/** Render one row of a status's panel: its mark, text and value, then its bar and detail. */
export function StatusPanelItem(properties: StatusPanelItemProperties): JSX.Element {
    // read the share done, none while indeterminate, and the value at the row's end
    const locale = useLocale();
    const share = () => shareOf(properties.row.progress);
    const isPlain = () =>
        properties.row.actions === undefined &&
        properties.row.progress === undefined &&
        properties.row.dismiss === undefined;
    const value = () => {
        const done = share();

        return (
            properties.row.meta ??
            (done === undefined ? undefined : locale().number(done, { style: "percent" }))
        );
    };

    return (
        <Item size="sm" xstyle={styles.row}>
            {/* Its mark: its icon, ring or spinner */}
            <Show when={properties.row.icon !== undefined || properties.row.progress !== undefined}>
                <ItemMedia xstyle={styles.rowMark}>
                    <StatusMark
                        icon={properties.row.icon}
                        tone={properties.row.tone}
                        progress={properties.row.progress}
                    />
                </ItemMedia>
            </Show>

            {/* Its text and value, its bar while it has a share, and its detail */}
            <ItemContent>
                <ItemTitle xstyle={[styles.title, styles.line, isPlain() && styles.plain]}>
                    <span {...style.attrs(styles.text)}>{properties.row.text}</span>
                    <Show when={value()}>
                        {(shown) => <span {...style.attrs(styles.value)}>{shown()}</span>}
                    </Show>
                </ItemTitle>
                <Show when={share()}>
                    {(done) => (
                        <Progress value={done()} max={1} aria-hidden="true" xstyle={styles.bar}>
                            <ProgressTrack>
                                <ProgressRange />
                            </ProgressTrack>
                        </Progress>
                    )}
                </Show>
                <Show when={properties.row.detail}>
                    {(detail) => <ItemDescription>{detail()}</ItemDescription>}
                </Show>
                <Show when={properties.row.actions}>
                    {(actions) => (
                        <Cluster space="2" xstyle={styles.actions}>
                            <For each={actions()}>
                                {({ title, action, input, isDestructive }) => (
                                    <Button
                                        variant={isDestructive === true ? "ghost" : "outline"}
                                        size="sm"
                                        onClick={() => properties.onRun(action, input ?? {})}
                                    >
                                        {title}
                                    </Button>
                                )}
                            </For>
                        </Cluster>
                    )}
                </Show>
            </ItemContent>

            {/* The button that dismisses it */}
            <Show when={properties.row.dismiss}>
                {(dismiss) => (
                    <ItemActions>
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale().render(t.context("action")`Dismiss`)}
                            onClick={() => properties.onRun(dismiss(), properties.row.input ?? {})}
                        >
                            <Icon icon="x" />
                        </Button>
                    </ItemActions>
                )}
            </Show>
        </Item>
    );
}

/** Render a status's mark: a ring for its progress, else its icon, toned as the status asks. */
export function StatusMark(properties: StatusMarkProperties): JSX.Element {
    // read the share done, none for a mark without one
    const share = () => shareOf(properties.progress);
    const look = () => [
        styles.mark,
        share() !== undefined && styles.share,
        properties.tone === "success" && styles.success,
        properties.tone === "warning" && styles.warning,
        properties.tone === "danger" && styles.danger,
    ];

    return (
        <Show
            when={properties.progress}
            fallback={
                <Show when={properties.icon}>
                    {(name) => (
                        <span {...style.attrs(look())}>
                            <Icon icon={name()} size={icon.base} />
                        </span>
                    )}
                </Show>
            }
        >
            <Progress value={share()} max={1} aria-hidden="true" xstyle={look()}>
                {/* A thick ring over its track for a share, a thin arc turning without one */}
                <ProgressCircle>
                    <ProgressCircleTrack xstyle={share() !== undefined && styles.ringTrack} />
                    <ProgressCircleRange xstyle={share() !== undefined && styles.ringRange} />
                </ProgressCircle>
            </Progress>
        </Show>
    );
}

/** Read the share of progress done, none for none or while indeterminate. */
function shareOf(progress: StatusProgress | undefined): number | undefined {
    return progress === "indeterminate" ? undefined : progress;
}
