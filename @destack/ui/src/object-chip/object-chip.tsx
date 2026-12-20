import type { ObjectAppearance, ObjectType } from "@destack/object";
import { type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color, icon, radius, space, weight } from "@destack/theme/tokens.stylex";
import { icons } from "../icon/icons.stylex.ts";
import {
    type Accessor,
    createContext,
    Boundary,
    For,
    type JSX,
    type LinkAttributes,
    Loading,
    omit,
    Show,
    useContext,
    useLocale,
    useObject,
} from "@destack/view";
import type { FramePlacement } from "@destack/view/frame";
import { ObjectAvatar, useObjectAppearance } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { type ElementProperties } from "../render/index.ts";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../hover-card/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";

/** The lines of an object's description its preview shows at most. */
const DESCRIPTION_LINES = 4;

/** Link and open objects: on the view's own route, else in Home through the shell. */
export interface ObjectNavigation {
    /** Link an object to its page, none where nothing opens it. */
    readonly link: (reference: ObjectReference) => LinkAttributes | undefined;
    /** Open an object's page where the placement asks. */
    readonly open: (reference: ObjectReference, placement: FramePlacement) => void;
    /** Open an object's page here and move the focus into it, as after creating it. */
    readonly enter: (reference: ObjectReference) => void;
}

/** The frame's object navigation, null outside a frame. */
export const ObjectNavigationContext = createContext<ObjectNavigation | null>(null);

/** Read the frame's object navigation, failing outside a frame. */
export function useObjectNavigation(): ObjectNavigation {
    const navigation = useContext(ObjectNavigationContext);
    if (navigation === null) {
        throw new TypeError("object navigation needs a frame around it");
    }

    return navigation;
}

/** The styles of an object's chip and preview. */
const styles = style.create({
    trigger: {
        display: "inline-flex",
        alignItems: "baseline",
        gap: `calc(${space[1]} / 2)`,
        minWidth: 0,
        maxWidth: "100%",
        textDecorationLine: "none",
        verticalAlign: "baseline",
    },
    // a mention in text, underlined and tinted by the object's color on hover
    tint: (fill: string) => ({
        paddingInline: `calc(${space[1]} / 2)`,
        borderRadius: radius[1],
        color: "inherit",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: fill },
        },
        textDecorationLine: "underline",
        textDecorationColor: color.border,
        textDecorationThickness: "1px",
        textUnderlineOffset: "0.2em",
        whiteSpace: "nowrap",
        forcedColorAdjust: "none",
    }),
    // the object's title as text, underlined on hover, as in tables and properties
    //  its avatar at an icon's size, as far from it as a button's icon from its label
    plain: {
        [icons.size]: icon.base,
        gap: `calc(${space[2]} - ${space[1]} / 2)`,
        color: "inherit",
        textDecorationLine: {
            default: "none",
            ":hover": { default: "none", [media.hover]: "underline" },
        },
        textUnderlineOffset: "0.2em",
    },
    icon: {
        alignSelf: "center",
        display: "inline-flex",
    },
    // space a filled disc from the title as far as a glyph's own margin spaces an icon
    avatar: {
        marginInlineEnd: `calc(${space[1]} / 2)`,
    },
    title: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
    preview: {
        display: "grid",
        gap: space[2],
    },
    header: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    heading: {
        fontWeight: weight.semibold,
        color: color.foreground,
    },
    type: {
        color: color.mutedForeground,
    },
    description: {
        display: "-webkit-box",
        overflow: "hidden",
        color: color.mutedForeground,
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: DESCRIPTION_LINES,
    },
    // set the card's labels in one column and its values beside them
    card: {
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        alignItems: "baseline",
        columnGap: space[3],
        rowGap: space[1],
        margin: 0,
    },
    label: {
        color: color.mutedForeground,
    },
    value: {
        margin: 0,
        minWidth: 0,
    },
});

/** An object's chip as its parts read it: the object, how it looks, and whether it is read. */
interface ObjectChipState {
    /** The object. */
    readonly reference: ObjectReference;
    /** How it looks, or how its waiting, missing or failed read shows. */
    readonly appearance: Accessor<ObjectAppearance>;
    /** Whether the object is read, which its preview needs. */
    readonly isRead: boolean;
}

/** The chip of the nearest object chip root, null outside one. */
const ObjectChipContext = createContext<ObjectChipState | null>(null);

/** The properties of an object's chip. */
export interface ObjectChipProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The trigger, its icon and title, and the preview. */
    readonly children: JSX.Element;
}

/** Follow an object for its chip's parts, showing its read's state while unread or unreadable. */
export function ObjectChip(properties: ObjectChipProperties): JSX.Element {
    // show the parts with an absent appearance while the read waits or after it fails
    const locale = useLocale();
    const unread = (status: "waiting" | "failed"): ObjectChipState => ({
        get reference() {
            return properties.reference;
        },
        appearance: () => absent(status, locale()),
        isRead: false,
    });

    return (
        <HoverCard>
            <Boundary
                ungranted="ask"
                fallback={() => (
                    <ObjectChipContext value={unread("failed")}>
                        {properties.children}
                    </ObjectChipContext>
                )}
            >
                <Loading
                    fallback={
                        <ObjectChipContext value={unread("waiting")}>
                            {properties.children}
                        </ObjectChipContext>
                    }
                >
                    <Found reference={properties.reference}>{properties.children}</Found>
                </Loading>
            </Boundary>
        </HoverCard>
    );
}

/** How an object chip's trigger looks: tinted by the object's color, or plain as text. */
export type ObjectChipVariant = "tint" | "plain";

/** The properties of an object chip's trigger, the native link's attributes included. */
export type ObjectChipTriggerProperties = ElementProperties &
    Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "class" | "style"> & {
        /** How it looks, tinted by default. */
        readonly variant?: ObjectChipVariant;
    };

/** Render the link to an object's page that opens its preview, linked where a frame opens it. */
export function ObjectChipTrigger(properties: ObjectChipTriggerProperties): JSX.Element {
    // tint by the object's color, else by the accent
    const chip = useObjectChip();
    const navigation = useContext(ObjectNavigationContext);
    const rest = omit(properties, "variant", "xstyle");
    const swatch = () => swatches[chip.appearance().color ?? "accent"];
    const look = () => (properties.variant === "plain" ? styles.plain : styles.tint(swatch().tint));

    return (
        <HoverCardTrigger
            data-variant={properties.variant ?? "tint"}
            {...navigation?.link(chip.reference)}
            {...rest}
            xstyle={[styles.trigger, look(), properties.xstyle]}
        />
    );
}

/** Render an object chip's icon as its type presents it, nothing without one. */
export function ObjectChipIcon(): JSX.Element {
    const chip = useObjectChip();

    return (
        <Show when={chip.appearance().icon === undefined ? undefined : chip.appearance()} keyed>
            {(appearance) => (
                <span data-slot="object-chip-icon" {...style.attrs(styles.icon)}>
                    <ObjectIcon reference={chip.reference} appearance={appearance} />
                </span>
            )}
        </Show>
    );
}

/** Render an object chip's object as an icon-sized avatar: its icon, else its initials. */
export function ObjectChipAvatar(): JSX.Element {
    const chip = useObjectChip();

    return (
        <span
            data-slot="object-chip-avatar"
            aria-hidden="true"
            {...style.attrs(styles.icon, styles.avatar)}
        >
            <ObjectAvatar reference={chip.reference} size="xs" />
        </span>
    );
}

/** Render an object chip's title as its type presents it. */
export function ObjectChipTitle(): JSX.Element {
    const chip = useObjectChip();

    return (
        <span
            data-slot="object-chip-title"
            {...style.attrs(styles.title, chip.appearance().isUntitled && styles.untitled)}
        >
            {chip.appearance().title}
        </span>
    );
}

/** Render an object chip's preview beside its trigger once the object is read. */
export function ObjectChipPreview(): JSX.Element {
    const chip = useObjectChip();

    return (
        <Show when={chip.isRead}>
            <HoverCardContent>
                <ObjectPreview reference={chip.reference} />
            </HoverCardContent>
        </Show>
    );
}

/** Read the nearest object chip, failing outside one. */
function useObjectChip(): ObjectChipState {
    const chip = useContext(ObjectChipContext);
    if (chip === null) {
        throw new TypeError("object chip parts need an object chip around them");
    }

    return chip;
}

/** The properties of an object's preview. */
export interface ObjectPreviewProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render an object at a glance: its icon, title and type, its description and its card. */
export function ObjectPreview(properties: ObjectPreviewProperties): JSX.Element {
    // follow the object and how it looks
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.reference);
    const found = useObject(() => properties.reference);

    // show the card fields the row has, as a row omits concealed ones
    const card = () => {
        const object = found();

        return object === undefined
            ? []
            : object.type.card.filter((name) =>
                  Object.hasOwn(object.row, name.split(".")[0] ?? ""),
              );
    };

    return (
        <Show when={found()} keyed>
            {(object) => (
                <div data-slot="object-preview" {...style.attrs(styles.preview)}>
                    {/* Icon, title and type */}
                    <div {...style.attrs(styles.header)}>
                        <Show when={appearance()} keyed>
                            {(shown) => (
                                <ObjectIcon reference={properties.reference} appearance={shown} />
                            )}
                        </Show>
                        <div>
                            <div {...style.attrs(text.lg, styles.heading)}>
                                {appearance()?.title}
                            </div>
                            <div {...style.attrs(text.xs, styles.type)}>
                                {locale().capitalize(
                                    locale().render(object.type.declared.title, { count: 1 }),
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Description */}
                    <Show when={appearance()?.description}>
                        {(description) => (
                            <p {...style.attrs(text.sm, styles.description)}>{description()}</p>
                        )}
                    </Show>

                    {/* Card */}
                    <Show when={card().length > 0}>
                        <dl {...style.attrs(text.sm, styles.card)}>
                            <For each={card()}>
                                {(name) => (
                                    <>
                                        <dt {...style.attrs(styles.label)}>
                                            {label(object.type, name, locale())}
                                        </dt>
                                        <dd {...style.attrs(styles.value)}>
                                            <ObjectFieldValue
                                                object={object.type}
                                                row={object.row}
                                                name={name}
                                                properties={{}}
                                            />
                                        </dd>
                                    </>
                                )}
                            </For>
                        </dl>
                    </Show>
                </div>
            )}
        </Show>
    );
}

/** Give a read object's chip parts how it looks, as no access where it is missing. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** The chip's parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow how it looks, as no access while missing
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.reference);
    const state: ObjectChipState = {
        get reference() {
            return properties.reference;
        },
        appearance: () => appearance() ?? absent("missing", locale()),
        isRead: true,
    };

    return <ObjectChipContext value={state}>{properties.children}</ObjectChipContext>;
}

/** Read a field's label in a locale, else its name. */
function label(type: ObjectType, name: string, locale: Localization): string {
    const declared = type.label(name);

    return declared === undefined ? name : locale.capitalize(locale.render(declared));
}

/** Show how an unread, missing or failed object appears: blank, no access, or unavailable. */
function absent(status: "waiting" | "missing" | "failed", locale: Localization): ObjectAppearance {
    // start from a blank appearance
    const blank: ObjectAppearance = {
        title: "",
        isUntitled: false,
        icon: undefined,
        color: undefined,
        description: undefined,
        card: {},
    };

    // nothing while loading
    if (status === "waiting") {
        return blank;
    }
    // no access when the reader lacks it
    else if (status === "missing") {
        return {
            ...blank,
            title: locale.render(t.context("label")`No access`),
            icon: { icon: "lock" },
        };
    }
    // unavailable when the read failed
    else {
        return {
            ...blank,
            title: locale.render(t.context("label")`Unavailable`),
            icon: { icon: "triangle-exclamation-point" },
        };
    }
}
