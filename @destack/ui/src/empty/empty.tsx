import { t } from "@destack/locale";
import { field } from "@destack/object";
import * as style from "@destack/style";
import { color, icon, radius, size, space, weight, width } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX, Match, omit, type QueryStatus, Switch, useLocale } from "@destack/view";
import { icons } from "../icon/icons.stylex.ts";
import { Icon } from "../icon/index.ts";
import { Loader } from "../loader/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of an empty state and its elements. */
const styles = style.create({
    empty: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: space[6],
        minWidth: 0,
        blockSize: "100%",
        minBlockSize: "min-content",
        boxSizing: "border-box",
        padding: `clamp(${space[6]}, 6cqi, ${space[9]})`,
        borderRadius: radius[4],
        textAlign: "center",
        textWrap: "balance",
    },
    header: {
        display: "flex",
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
    },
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
        gap: space[4],
        width: "100%",
        minWidth: 0,
        maxWidth: width.prose,
        textWrap: "balance",
    },
});

/** The frame of each media variant. */
const medias = style.create({
    default: {},
    icon: {
        width: size[4],
        height: size[4],
        borderRadius: radius[4],
        backgroundColor: color.muted,
        color: color.foreground,
        // draw the icon at half the tile
        [icons.size]: icon.xl,
    },
});

/** How an empty state frames its media: bare, or as an icon on a muted tile. */
export type EmptyMediaVariant = keyof typeof EMPTY_MEDIA_VARIANTS;

/** The properties of an element of an empty state, the native element's attributes included. */
export type EmptyElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** The frames of an empty state's media. */
const EMPTY_MEDIA_VARIANTS = {
    default: {
        title: t.context("option")`Default`,
        description: t`Bare, as an illustration.`,
    },
    icon: {
        title: t.context("option")`Icon`,
        description: t`An icon on a muted tile.`,
    },
};

/** The properties people change in an empty state's media's controls and inspector. */
const EMPTY_MEDIA_PROPERTIES = {
    variant: field
        .enum(EMPTY_MEDIA_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the media stands bare or as an icon on a tile.`)
        .default("default"),
};

/** The properties of an empty state's media besides its declared ones: its native attributes. */
export interface EmptyMediaAttributes extends EmptyElementProperties {}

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
                <EmptyMedia variant="icon">
                    <Icon icon="triangle-exclamation-point" />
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
                <EmptyMedia variant="icon">
                    <Icon icon="cloud-off" />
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

/** Render an empty state's icon, avatar or picture. */
export const EmptyMedia = defineComponent({
    name: "emptyMedia",
    properties: EMPTY_MEDIA_PROPERTIES,
    render(
        properties: RenderProperties<EmptyMediaAttributes, typeof EMPTY_MEDIA_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "variant");

        return renderElement(
            "div",
            "empty-media",
            rest,
            () => [styles.media, medias[properties.variant]],
            {
                get "data-variant"() {
                    return properties.variant;
                },
            },
        );
    },
});

/** The properties of an empty state's media, its native attributes included. */
export type EmptyMediaProperties = ComponentProperties<typeof EmptyMedia>;

/** Render the title of an empty state. */
export function EmptyTitle(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-title", properties, [text.lg, styles.title]);
}

/** Render the description under an empty state's title. */
export function EmptyDescription(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-description", properties, [text.sm, styles.description]);
}

/** Render the actions and links under an empty state's header. */
export function EmptyContent(properties: EmptyElementProperties): JSX.Element {
    return renderElement("div", "empty-content", properties, [text.sm, styles.content]);
}
