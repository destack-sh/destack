import { swatches } from "@destack/theme/swatch";
import { SwatchName } from "@destack/style";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { color, radius, size, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import { icons } from "../icon/icons.stylex.ts";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createSignal,
    type JSX,
    merge,
    omit,
    onSettled,
    type Setter,
    Show,
    untrack,
    useContext,
    useEnvironment,
} from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
} from "@destack/view/declare";
import { t } from "@destack/locale";
import { type AvatarShape, field } from "@destack/object";

/** The splitter of text into the characters a person sees, such as an emoji with its modifiers. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The sizes of an avatar. */
const AVATAR_SIZES = {
    xs: { title: t.context("option")`Extra small` },
    sm: { title: t.context("option")`Small` },
    default: { title: t.context("option")`Default` },
    lg: { title: t.context("option")`Large` },
    xl: { title: t.context("option")`Extra large` },
};

/** The shapes of an avatar: round for a person, square for a space, a robot's head for an agent. */
const AVATAR_SHAPES = {
    circle: { title: t.context("option")`Circle` },
    square: { title: t.context("option")`Square` },
    bot: { title: t.context("option")`Robot` },
} satisfies Record<AvatarShape, unknown>;

/** The outline of a robot's head with its antenna and ears, from the `bot` icon, 24 units wide. */
const HEAD = `shape(
    from 18.75% 20.83%,
    line to 46.25% 20.83%,
    line to 46.25% 16.12%,
    arc to 53.75% 16.12% of 7.92% cw large,
    line to 53.75% 20.83%,
    line to 81.25% 20.83%,
    arc to 89.58% 29.17% of 8.33% cw,
    line to 89.58% 45.83%,
    line to 97.92% 45.83%,
    line to 97.92% 70.83%,
    line to 89.58% 70.83%,
    line to 89.58% 87.5%,
    arc to 81.25% 95.83% of 8.33% cw,
    line to 18.75% 95.83%,
    arc to 10.42% 87.5% of 8.33% cw,
    line to 10.42% 70.83%,
    line to 2.08% 70.83%,
    line to 2.08% 45.83%,
    line to 10.42% 45.83%,
    line to 10.42% 29.17%,
    arc to 18.75% 20.83% of 8.33% cw,
    close
)`;

/** The styles of an avatar and its elements. */
const styles = style.create({
    avatar: {
        position: "relative",
        display: "flex",
        flexShrink: 0,
        borderRadius: radius.full,
        userSelect: "none",
    },
    image: {
        aspectRatio: "1",
        width: "100%",
        height: "100%",
        borderRadius: "inherit",
        objectFit: "cover",
    },
    loading: {
        display: "none",
    },
    // edge the plate with a hairline, so it shows on a muted surface such as a rail
    fallback: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        borderRadius: "inherit",
        backgroundColor: color.muted,
        color: color.mutedForeground,
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
    },
    // fill the plate with its swatch, which reads without the hairline
    tinted: (background: string, foreground: string) => ({
        backgroundColor: background,
        color: foreground,
        fontWeight: weight.medium,
        boxShadow: "none",
    }),
    // cut the plate to the head, and center the glyph on the face below the antenna
    head: {
        boxSizing: "border-box",
        paddingTop: "16.67%",
        borderRadius: 0,
        clipPath: HEAD,
        boxShadow: "none",
    },
    // show a picture on the face, with the plate around it
    portrait: (background: string) => ({
        boxSizing: "border-box",
        paddingTop: "29.17%",
        paddingInline: "18.75%",
        paddingBottom: "12.5%",
        borderRadius: 0,
        backgroundColor: background,
        clipPath: HEAD,
    }),
    badge: {
        position: "absolute",
        insetInlineEnd: 0,
        bottom: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: "30%",
        height: "30%",
        borderRadius: radius.full,
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
        boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}`,
    },
    group: {
        display: "flex",
    },
    grouped: {
        boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}`,
        marginInlineStart: { default: `calc(-1 * ${space[2]})`, ":first-child": 0 },
    },
    // follow the head's outline, which a box's shadow does not
    groupedHead: {
        boxShadow: "none",
        filter: `drop-shadow(${stroke.ring} 0 0 ${surfaces.ground}) drop-shadow(calc(-1 * ${stroke.ring}) 0 0 ${surfaces.ground}) drop-shadow(0 ${stroke.ring} 0 ${surfaces.ground}) drop-shadow(0 calc(-1 * ${stroke.ring}) 0 ${surfaces.ground})`,
    },
    count: {
        position: "relative",
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        marginInlineStart: `calc(-1 * ${space[2]})`,
        borderRadius: radius.full,
        backgroundColor: color.muted,
        color: color.mutedForeground,
        boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}`,
    },
});

/** The width of an extra small avatar, 20 pixels beside a 16 pixel icon, to show a face. */
const EXTRA_SMALL = `calc(${icons.size} * 1.25)`;

/**
 * The width and height of each avatar size.
 *
 * Extra small takes the room of an icon and overlaps its edges, so it lines up with icons.
 * The others are 24, 32, 40 and 48 pixels, the largest as wide as a tile's icon.
 */
const sizes = style.create({
    xs: {
        width: EXTRA_SMALL,
        height: EXTRA_SMALL,
        margin: `calc((${icons.size} - ${EXTRA_SMALL}) / 2)`,
    },
    sm: { width: size[1], height: size[1] },
    default: { width: size[2], height: size[2] },
    lg: { width: size[3], height: size[3] },
    xl: { width: size[4], height: size[4] },
});

/** The share of an avatar its glyph spans. */
const GLYPH_SHARE = 0.6;

/** The size of the glyph at each avatar size. */
const glyphs = style.create({
    xs: { [icons.size]: null },
    sm: { [icons.size]: `calc(${size[1]} * ${GLYPH_SHARE})` },
    default: { [icons.size]: `calc(${size[2]} * ${GLYPH_SHARE})` },
    lg: { [icons.size]: `calc(${size[3]} * ${GLYPH_SHARE})` },
    xl: { [icons.size]: `calc(${size[4]} * ${GLYPH_SHARE})` },
});

/** The corners of a square avatar at each size, rounder as it grows. */
const squares = style.create({
    xs: { borderRadius: radius[1] },
    sm: { borderRadius: radius[2] },
    default: { borderRadius: radius[3] },
    lg: { borderRadius: radius[5] },
    xl: { borderRadius: radius[6] },
});

/** Whether an avatar sits in a group, overlapping the one before it. */
const AvatarGroupContext = createContext<AvatarGroupState | null>(null);

/** The size a group gives the avatars in it and its count. */
export interface AvatarGroupState {
    /** The size of the group's avatars and count. */
    readonly size: AvatarSize;
}

/** The loading state of the nearest avatar's image, null outside an avatar. */
const AvatarContext = createContext<AvatarState | null>(null);

/** Whether an avatar's image is loading, shown, or failed and replaced by the fallback. */
export type AvatarImageStatus = "loading" | "loaded" | "error";

/** The loading state an avatar's image reports and its fallback reads. */
export interface AvatarState {
    /** The status of the image. */
    readonly status: Accessor<AvatarImageStatus>;
    /** Replace the status of the image. */
    readonly setStatus: Setter<AvatarImageStatus>;
    /** The swatch the fallback fills with, the muted colors when absent. */
    readonly color: Accessor<SwatchName | undefined>;
    /** The size it shows at. */
    readonly size: Accessor<AvatarSize>;
    /** The shape. */
    readonly shape: Accessor<AvatarShape>;
}

/** The size of an avatar, from smallest to largest. */
export type AvatarSize = keyof typeof AVATAR_SIZES;

/** The properties of an element of an avatar, the native element's attributes included. */
export type AvatarElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties of an avatar, the native element's attributes included. */
export type AvatarAttributes = AvatarElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>;

/** The properties of an avatar's image, the native image's attributes included. */
export interface AvatarImageProperties extends AvatarElementProperties<
    JSX.ImgHTMLAttributes<HTMLImageElement>
> {
    /** Report each change of the image's status. */
    readonly onStatusChange?: (status: AvatarImageStatus) => void;
}

/** The properties people change in an avatar's controls and inspector. */
const AVATAR_PROPERTIES = {
    size: field
        .enum(AVATAR_SIZES)
        .labeled(t.context("label")`size`)
        .described(t`How large the picture or initials show, as large as its group's when absent.`)
        .optional(),
    shape: field
        .enum(AVATAR_SHAPES)
        .labeled(t.context("label")`shape`)
        .described(t`The outline: round for a person, square for a space, a robot for an agent.`)
        .optional(),
    color: field
        .enum(SwatchName.choices)
        .labeled(t.context("label")`color`)
        .described(t`The swatch the initials show on, where there is no picture.`)
        .optional(),
};

/** Render a picture, icon or initials in the outline of a person, a space or an agent. */
export const Avatar = Object.assign(
    defineComponent({
        name: "avatar",
        properties: AVATAR_PROPERTIES,
        render(
            properties: RenderProperties<AvatarAttributes, typeof AVATAR_PROPERTIES>,
        ): JSX.Element {
            // overlap the avatar in a group at the group's size, and start with its image loading
            const group = useContext(AvatarGroupContext);
            const avatar = merge(group ?? {}, properties);
            const shown = (): AvatarSize => avatar.size ?? "default";
            const rest = omit(avatar, "size", "shape", "color");
            const isGrouped = group !== null;
            const [status, setStatus] = createSignal<AvatarImageStatus>("loading", {
                ownedWrite: true,
            });

            return (
                <AvatarContext
                    value={{
                        status,
                        setStatus,
                        color: () => avatar.color,
                        size: shown,
                        shape: () => avatar.shape ?? "circle",
                    }}
                >
                    {renderElement(
                        "span",
                        "avatar",
                        rest,
                        () => [
                            styles.avatar,
                            avatar.shape === "square" && squares[shown()],
                            sizes[shown()],
                            isGrouped && styles.grouped,
                            isGrouped && avatar.shape === "bot" && styles.groupedHead,
                        ],
                        {
                            get "data-size"() {
                                return shown();
                            },
                            get "data-shape"() {
                                return avatar.shape;
                            },
                            get "data-color"() {
                                return avatar.color;
                            },
                        },
                    )}
                </AvatarContext>
            );
        },
    }),
    {
        /** Read a name's initials at an avatar size: its first and last words' first characters. */
        initials(name: string, avatarSize: AvatarSize): string {
            // take the first character a person sees of the first word, and of the last where it fits
            const words = name.split(/\s+/u).filter((word) => word.length > 0);
            const ends =
                words.length > 1 && avatarSize !== "xs"
                    ? [words[0], words.at(-1)]
                    : words.slice(0, 1);
            const letters = ends.map(
                (word) => Array.from(GRAPHEMES.segment(word ?? ""))[0]?.segment ?? "",
            );

            return letters.join("").toLocaleUpperCase();
        },
    },
);

/** Render an avatar's image, hidden until it loads. */
export function AvatarImage(properties: AvatarImageProperties): JSX.Element {
    // read the avatar the image reports to
    const avatar = useAvatar();
    const rest = omit(properties, "onStatusChange");
    const plate = () => {
        const tint = avatar.color();

        return tint === undefined ? color.muted : swatches[tint].solid;
    };

    // report the image's status to the avatar and its owner
    const report = (status: AvatarImageStatus): void => {
        avatar.setStatus(status);
        properties.onStatusChange?.(status);
    };

    return (
        <Show when={avatar.status() !== "error"}>
            {renderElement(
                "img",
                "avatar-image",
                rest,
                () => [
                    styles.image,
                    avatar.shape() === "bot" && styles.portrait(plate()),
                    avatar.status() === "loading" && styles.loading,
                ],
                {
                    // report an image that loaded before the page hydrated, whose event has passed
                    ref: (image: HTMLImageElement) => {
                        if (image.complete && image.naturalWidth > 0) {
                            report("loaded");
                        }
                    },
                    onLoad: () => report("loaded"),
                    onError: () => report("error"),
                },
            )}
        </Show>
    );
}

/** The properties of an avatar's fallback, the native element's attributes included. */
export type AvatarFallbackProperties = AvatarElementProperties<
    JSX.HTMLAttributes<HTMLSpanElement>
> & {
    /** The milliseconds before it shows while an image loads, at once by default. */
    readonly delay?: number;
};

/** Render what an avatar shows while its image loads or after it failed, such as initials. */
export function AvatarFallback(properties: AvatarFallbackProperties): JSX.Element {
    // wait for a picture that loads at once, so the fallback does not flash before it
    const avatar = useAvatar();
    const { clock } = useEnvironment();
    const delay = untrack(() => properties.delay ?? 0);
    const [isDue, setDue] = createSignal(delay === 0, { ownedWrite: true });
    const rest = omit(properties, "delay");
    onSettled(() => {
        // wait only where there is a delay
        if (delay === 0) {
            return undefined;
        }
        const timer = clock.setTimeout(() => void setDue(true), delay);

        return () => clock.clearTimeout(timer);
    });

    return (
        <Show when={avatar.status() === "error" || (avatar.status() === "loading" && isDue())}>
            {renderElement("span", "avatar-fallback", rest, () => {
                // fill it with the color of the person or space
                const tint = avatar.color();

                return [
                    text.xs,
                    state.framed,
                    styles.fallback,
                    glyphs[avatar.size()],
                    tint !== undefined && styles.tinted(swatches[tint].solid, swatches[tint].label),
                    avatar.shape() === "bot" && styles.head,
                ];
            })}
        </Show>
    );
}

/** Render a status dot or icon on an avatar's corner. */
export function AvatarBadge(
    properties: AvatarElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return renderElement("span", "avatar-badge", properties, styles.badge);
}

/** The properties of an avatar group, the native element's attributes included. */
export type AvatarGroupAttributes = AvatarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>;

/** The properties people change in an avatar group's controls and inspector. */
const AVATAR_GROUP_PROPERTIES = {
    size: field
        .enum(AVATAR_SIZES)
        .labeled(t.context("label")`size`)
        .described(t`How large each picture or initials show.`)
        .default("default"),
};

/** Render avatars overlapping in a row, at one size. */
export const AvatarGroup = defineComponent({
    name: "avatarGroup",
    properties: AVATAR_GROUP_PROPERTIES,
    render(
        properties: RenderProperties<AvatarGroupAttributes, typeof AVATAR_GROUP_PROPERTIES>,
    ): JSX.Element {
        return (
            <AvatarGroupContext
                value={{
                    get size() {
                        return properties.size;
                    },
                }}
            >
                {renderElement("div", "avatar-group", omit(properties, "size"), styles.group)}
            </AvatarGroupContext>
        );
    },
});

/** Render the count of the avatars a group leaves out. */
export function AvatarGroupCount(
    properties: AvatarElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // size the count as the group's avatars
    const group = useAvatarGroup();

    return renderElement(
        "div",
        "avatar-group-count",
        properties,
        () => [text.xs, state.framed, styles.count, sizes[group.size]],
        {
            get "data-size"() {
                return group.size;
            },
        },
    );
}

/** Read the nearest avatar group, refusing a part outside one. */
export function useAvatarGroup(): AvatarGroupState {
    const group = useContext(AvatarGroupContext);
    if (group === null) {
        throw new TypeError("an avatar group count needs an avatar group around it");
    }

    return group;
}

/** Read the nearest avatar, refusing a part outside one. */
export function useAvatar(): AvatarState {
    const avatar = useContext(AvatarContext);
    if (avatar === null) {
        throw new TypeError("avatar elements need an avatar around them");
    }

    return avatar;
}

/** The properties of an avatar, its native attributes included. */
export type AvatarProperties = ComponentProperties<typeof Avatar>;

/** The properties of an avatar group, its native attributes included. */
export type AvatarGroupProperties = ComponentProperties<typeof AvatarGroup>;
