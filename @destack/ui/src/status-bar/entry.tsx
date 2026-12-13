import { argument, t } from "@destack/locale";
import type { DeclarationReference } from "@destack/package/declare";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import { media } from "@destack/style/media.stylex";
import { color, space, swatch } from "@destack/theme/tokens.stylex";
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
import { Icon } from "../icon/index.ts";
import {
    Item,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import {
    Popover,
    PopoverContent,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "../popover/index.ts";
import {
    Progress,
    ProgressCircle,
    ProgressCircleRange,
    ProgressCircleTrack,
    ProgressRange,
    ProgressTrack,
} from "../progress/index.ts";
import { mergeProperties, type RenderAttributes } from "../render/index.ts";
import { Hint } from "../tooltip/index.ts";
import { StatusBarButton, StatusBarItem } from "./status-bar.tsx";

/** The size of a status's mark, its icon or progress ring: a tab's icon's. */
const MARK_SIZE = "16px";

/** The stroke of a ring with a share, in its 20 unit view box: about 3px at the mark's size. */
const RING_WIDTH = 4;

/** The drop of a row's mark, centring the 16px mark on the title's 20px line. */
const MARK_OFFSET = "2px";

/** The width of a status's panel: room for a task's name, its value and its bar. */
const PANEL_WIDTH = "320px";

/** The styles of a status: its mark, and its panel of rows. */
const styles = style.create({
    mark: {
        display: "inline-flex",
        flexShrink: 0,
        inlineSize: MARK_SIZE,
        blockSize: MARK_SIZE,
    },
    share: {
        color: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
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
    panel: {
        inlineSize: PANEL_WIDTH,
        padding: space[1],
    },
    header: {
        flexDirection: "row",
        alignItems: "center",
        gap: space[2],
        paddingBlockStart: space[2],
        paddingInline: space[2],
        marginBlockEnd: space[1],
    },
    muted: {
        color: color.mutedForeground,
    },
    open: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    row: {
        textAlign: "start",
    },
    rowAction: {
        inlineSize: "100%",
        borderWidth: 0,
        backgroundColor: "transparent",
        cursor: "default",
    },
    rowMark: {
        alignSelf: "start",
        marginBlockStart: MARK_OFFSET,
    },
    title: {
        display: "flex",
        justifyContent: "space-between",
        gap: space[2],
        inlineSize: "100%",
    },
    text: {
        // show one short phrase, as an editor's status items do, the rest on hover
        maxInlineSize: "48ch",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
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
    bar: {
        inlineSize: "100%",
        marginBlock: space[1],
    },
});

/** The properties of a status's entry in the bar. */
export interface StatusBarEntryProperties {
    /** The status. */
    readonly entry: StatusEntry;
    /** Run the status's action, or one of its rows' with the row's input values. */
    readonly onRun: (action: DeclarationReference, input: JsonObject) => void;
}

/** The properties of a status's panel. */
export interface StatusBarPanelProperties {
    /** The status. */
    readonly entry: StatusEntry;
    /** Its rows. */
    readonly rows: readonly StatusRow[];
    /** Run the status's action, or a row's with the row's input values. */
    readonly onRun: (action: DeclarationReference, input: JsonObject) => void;
}

/** The properties of one row of a status's panel. */
export interface StatusBarPanelRowProperties {
    /** The row. */
    readonly row: StatusRow;
    /** Run the row's action with its input values. */
    readonly onRun: (action: DeclarationReference, input: JsonObject) => void;
}

/** The properties of a status's mark. */
export interface StatusBarMarkProperties {
    /** The icon, none without one. */
    readonly icon: StatusRow["icon"];
    /** The tone, the default without one. */
    readonly tone: StatusRow["tone"];
    /** The progress, none without work. */
    readonly progress: StatusProgress | undefined;
}

/** Render a status as the bar shows it: a panel of its rows, a button for its action, or text. */
export function StatusBarEntry(properties: StatusBarEntryProperties): JSX.Element {
    // draw the mark before the text, the text only for screen readers on a status shown by its icon
    const content = () => properties.entry.content;
    const isIcon = () => content().display === "icon";
    const label = () => (
        <>
            <StatusBarMark
                icon={content().icon}
                tone={content().tone}
                progress={content().progress}
            />
            <span
                title={isIcon() ? undefined : content().text}
                {...style.attrs(isIcon() ? visuallyHiddenStyle() : styles.text)}
            >
                {content().text}
            </span>
        </>
    );
    const overflow = () => ({ priority: properties.entry.priority, label: properties.entry.title });

    // open the panel, run the action, or only tell, with a hint's attributes
    const entry = (hint: RenderAttributes): JSX.Element => (
        <Show
            when={content().rows}
            fallback={
                <Show
                    when={content().action}
                    fallback={
                        <StatusBarItem {...mergeProperties(hint, overflow())}>
                            {label()}
                        </StatusBarItem>
                    }
                >
                    {(action) => (
                        <StatusBarButton
                            {...mergeProperties(hint, overflow())}
                            onClick={() => properties.onRun(action(), {})}
                        >
                            {label()}
                        </StatusBarButton>
                    )}
                </Show>
            }
        >
            {(rows) => (
                <Popover>
                    <PopoverTrigger
                        render={(attributes) => (
                            <StatusBarButton
                                {...mergeProperties(attributes, hint)}
                                {...overflow()}
                            />
                        )}
                    >
                        {label()}
                    </PopoverTrigger>
                    <PopoverContent align="start" side="top" xstyle={styles.panel}>
                        <StatusBarPanel
                            entry={properties.entry}
                            rows={rows()}
                            onRun={properties.onRun}
                        />
                    </PopoverContent>
                </Popover>
            )}
        </Show>
    );

    // tell a status shown by its icon in a hint
    return (
        <Show when={isIcon()} fallback={entry({})}>
            <Hint text={content().text}>{entry}</Hint>
        </Show>
    );
}

/** Render a status's panel: its title and text, its action, and a row for each piece of work. */
export function StatusBarPanel(properties: StatusBarPanelProperties): JSX.Element {
    const locale = useLocale();

    return (
        <>
            {/* Title and text, then the status's own action */}
            <PopoverHeader xstyle={styles.header}>
                <PopoverTitle>{properties.entry.title}</PopoverTitle>
                <span {...style.attrs(styles.muted)}>{properties.entry.content.text}</span>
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
                <For each={properties.rows}>
                    {(row) => <StatusBarPanelRow row={row} onRun={properties.onRun} />}
                </For>
            </ItemGroup>
        </>
    );
}

/** Render one row of a status's panel: its mark, text and value, then its bar and detail. */
export function StatusBarPanelRow(properties: StatusBarPanelRowProperties): JSX.Element {
    // read the share done, none while indeterminate, and the value at the row's end
    const locale = useLocale();
    const share = () => shareOf(properties.row.progress);
    const value = () => {
        const done = share();

        return (
            properties.row.meta ??
            (done === undefined ? undefined : locale().number(done, { style: "percent" }))
        );
    };

    // render as a button where the row has an action
    const render = (attributes: RenderAttributes) => {
        const { action, input = {} } = properties.row;

        return action === undefined ? (
            <div {...attributes} />
        ) : (
            <button {...attributes} type="button" onClick={() => properties.onRun(action, input)} />
        );
    };

    return (
        <Item
            size="sm"
            render={render}
            xstyle={[styles.row, properties.row.action !== undefined && styles.rowAction]}
        >
            {/* Its mark: its icon, ring or spinner */}
            <ItemMedia xstyle={styles.rowMark}>
                <StatusBarMark
                    icon={properties.row.icon}
                    tone={properties.row.tone}
                    progress={properties.row.progress}
                />
            </ItemMedia>

            {/* Its text and value, its bar while it has a share, and its detail */}
            <ItemContent>
                <ItemTitle xstyle={styles.title}>
                    <span title={properties.row.text} {...style.attrs(styles.text)}>
                        {properties.row.text}
                    </span>
                    <Show when={value()}>
                        {(shown) => (
                            <span title={shown()} {...style.attrs(styles.value)}>
                                {shown()}
                            </span>
                        )}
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
            </ItemContent>
        </Item>
    );
}

/** Render a status's mark: a ring for its progress, else its icon, toned as the status asks. */
export function StatusBarMark(properties: StatusBarMarkProperties): JSX.Element {
    // read the share done, none for a mark without one
    const share = () => shareOf(properties.progress);
    const look = () => [
        styles.mark,
        share() !== undefined && styles.share,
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
                            <Icon icon={name()} size={MARK_SIZE} />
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
