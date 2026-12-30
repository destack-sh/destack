import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, radius, size, space, swatch, weight, width } from "@destack/theme/tokens.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import {
    type JSX,
    Match,
    omit,
    type QueryStatus,
    Switch,
    useLocale,
    usePackageColor,
} from "@destack/view";
import { tile } from "../icon/tile.stylex.ts";
import { Emblem, EmblemContext, type EmblemState } from "../emblem/index.ts";
import { Loader } from "../loader/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The place of an emblem on an empty state, which moves as it shows and under the pointer. */
const ALONE: EmblemState = { isOpen: () => false, count: () => 0, isAlone: true };

/** Where an empty state starts in its place, so its emblem stands on the middle. */
const START = `calc(50% - 2 * ${size[4]})`;

/** The styles of an empty state and its elements. */
const styles = style.create({
    empty: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        alignItems: "center",
        gap: space[6],
        minWidth: 0,
        blockSize: "100%",
        minBlockSize: "min-content",
        boxSizing: "border-box",
        padding: `clamp(${space[6]}, 6cqi, ${space[9]})`,
        borderRadius: radius[4],
        textAlign: "center",
        textWrap: "balance",
        // start at the same height on every page, higher where the rest needs the room
        "::before": {
            content: "''",
            flexBasis: START,
            flexShrink: 1,
            marginBlockEnd: `calc(-1 * ${space[6]})`,
        },
    },
    header: {
        display: "flex",
        flexShrink: 0,
        flexDirection: "column",
        alignItems: "center",
        gap: space[2],
        maxWidth: width.prose,
        textAlign: "center",
    },
    media: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        marginBottom: space[2],
        // draw an emblem in the theme's accent where the app has no color
        [tile.hue]: swatch.accentSeed,
    },
    hue: (seed: string) => ({ [tile.hue]: seed }),
    title: {
        fontWeight: weight.medium,
    },
    description: {
        color: color.mutedForeground,
    },
    content: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        flexShrink: 0,
        gap: space[4],
        width: "100%",
        minWidth: 0,
        maxWidth: width.prose,
        textWrap: "balance",
    },
});

/** The properties of an element of an empty state, the native element's attributes included. */
export type EmptyElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** The properties of an empty state. */
export interface EmptyProperties extends EmptyElementProperties {
    /** Whether what it tells of is whole, "complete" for what waits for no answer. */
    readonly status: QueryStatus;
}

/** Render that a list, search or page has nothing once it is whole, else what it waits for. */
export function Empty(properties: EmptyProperties): JSX.Element {
    const rest = omit(properties, "status");

    return (
        <Switch fallback={renderElement("div", "empty", rest, styles.empty)}>
            {/* Waiting for an answer, which may still bring some */}
            <Match when={properties.status === "pending"}>
                <Loader xstyle={properties.xstyle} />
            </Match>

            {/* Offline before the answer */}
            <Match when={properties.status === "offline"}>
                <EmptyOffline xstyle={properties.xstyle} />
            </Match>

            {/* Failed */}
            <Match when={properties.status === "failed"}>
                <EmptyFailure xstyle={properties.xstyle} />
            </Match>
        </Switch>
    );
}

/** Render an empty state whose query is out of date. */
function EmptyFailure(properties: Pick<ElementProperties, "xstyle">): JSX.Element {
    const locale = useLocale();

    return (
        <div data-slot="empty" role="status" {...style.attrs(styles.empty, properties.xstyle)}>
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="life-buoy" look="bare" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(t.context("label")`Not up to date`)}</EmptyTitle>
            </EmptyHeader>
        </div>
    );
}

/** Render that what would show is not on the device while it is offline. */
function EmptyOffline(properties: Pick<ElementProperties, "xstyle">): JSX.Element {
    const locale = useLocale();

    return (
        <div data-slot="empty" role="status" {...style.attrs(styles.empty, properties.xstyle)}>
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="satellite-dish" look="bare" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(t.context("title")`Offline`)}</EmptyTitle>
                <EmptyDescription>
                    {locale().render(t`This shows once you are back online.`)}
                </EmptyDescription>
            </EmptyHeader>
        </div>
    );
}

/** Render the top of an empty state with its media, title and description. */
export function EmptyHeader(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-header", properties, styles.header);
}

/** Render an empty state's emblem in its app's color, or an avatar or picture. */
export function EmptyMedia(properties: EmptyElementProperties): JSX.Element {
    const hue = usePackageColor();

    return (
        <EmblemContext value={ALONE}>
            {renderElement("div", "empty-media", properties, () => [
                styles.media,
                hue !== null && styles.hue(swatches[hue].seed),
            ])}
        </EmblemContext>
    );
}

/** Render the title of an empty state. */
export function EmptyTitle(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-title", properties, [text.base, styles.title]);
}

/** Render the description under an empty state's title. */
export function EmptyDescription(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-description", properties, [text.sm, styles.description]);
}

/** Render the actions and links under an empty state's header. */
export function EmptyContent(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-content", properties, [text.sm, styles.content]);
}
