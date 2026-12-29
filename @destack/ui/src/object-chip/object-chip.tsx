import { principal } from "@destack/access";
import { ObjectAppearance, type ObjectType } from "@destack/object";
import type { Localization } from "@destack/locale";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color, icon, radius, space, stroke, weight, width } from "@destack/theme/tokens.stylex";
import { icons } from "../icon/icons.stylex.ts";
import {
    type Accessor,
    Boundary,
    createContext,
    For,
    type JSX,
    type LinkAttributes,
    Loading,
    omit,
    Show,
    useContext,
    useLocale,
    useObject,
    useObjectAppearance,
} from "@destack/view";
import type { FrameLocation, FramePlacement } from "@destack/view/frame";
import { ObjectAvatar } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { type ElementProperties } from "../render/index.ts";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../hover-card/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";
import { LineText } from "../line-text/index.ts";

/** The lines of an object's description its preview shows at most. */
const DESCRIPTION_LINES = 4;

/** Link and open objects and show apps' locations, on the view's own route or through the shell. */
export interface ObjectNavigation {
    /** Link an object to its page, none where nothing opens it. */
    readonly link: (reference: ObjectReference) => LinkAttributes | undefined;
    /** Open an object's page where the placement asks. */
    readonly open: (reference: ObjectReference, placement: FramePlacement) => void;
    /** Open an object's page here and move the focus into it, as after creating it. */
    readonly enter: (reference: ObjectReference) => void;
    /** Show a location of an app, such as another app's list, where the placement asks. */
    readonly show: (location: FrameLocation, placement: FramePlacement) => void;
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
    // shorten the address as far as the name
    address: {
        marginInlineStart: space[1],
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        color: color.mutedForeground,
    },
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
    // fit a label and an email address on one line
    hover: { maxWidth: `min(${width.popover}, calc(100vw - 2 * ${space[1]}))` },
    preview: {
        display: "grid",
        gap: space[1],
    },
    // set the type above the title, with the object's icon
    type: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        color: color.mutedForeground,
    },
    heading: {
        fontWeight: weight.semibold,
        color: color.foreground,
    },
    description: {
        display: "-webkit-box",
        overflow: "hidden",
        color: color.mutedForeground,
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: DESCRIPTION_LINES,
    },
    // set the card's labels in one column and its values beside them, under a line
    card: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        alignItems: "baseline",
        columnGap: space[3],
        rowGap: space[1],
        marginBlockStart: space[1],
        marginBlockEnd: 0,
        marginInline: 0,
        paddingBlockStart: space[2],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    label: {
        color: color.mutedForeground,
    },
    value: {
        // cut a value too long for its line
        display: "flex",
        margin: 0,
        minWidth: 0,
    },
});

/** An object's chip as its parts read it: the object, how it looks, and whether it is read. */
interface ObjectChipState {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name: string | undefined;
    /** How it looks, or how its waiting, missing or failed read shows. */
    readonly appearance: Accessor<ObjectAppearance>;
    /** Whether the object is read, which its preview needs. */
    readonly isRead: boolean;
    /** Whether the object is still read, its title blank until then. */
    readonly isWaiting: boolean;
}

/** The chip of the nearest object chip root, null outside one. */
const ObjectChipContext = createContext<ObjectChipState | null>(null);

/** The properties of an object's chip. */
export interface ObjectChipProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name?: string | undefined;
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
        get name() {
            return properties.name;
        },
        appearance: () => absent(status, locale()),
        isRead: false,
        isWaiting: status === "waiting",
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
                    <Found reference={properties.reference} name={properties.name}>
                        {properties.children}
                    </Found>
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
        <Show when={chip.appearance().icon !== undefined}>
            <span data-slot="object-chip-icon" {...style.attrs(styles.icon)}>
                <ObjectIcon reference={chip.reference} appearance={chip.appearance()} />
            </span>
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
            <ObjectAvatar reference={chip.reference} name={chip.name} size="xs" />
        </span>
    );
}

/** Render an object chip's title as its type presents it, and a named contact's address. */
export function ObjectChipTitle(): JSX.Element {
    const chip = useObjectChip();
    const address = () =>
        principal.contact.is(chip.reference) ? chip.appearance().description : undefined;

    return (
        <>
            {/* Title */}
            <span
                data-slot="object-chip-title"
                aria-busy={chip.isWaiting ? "true" : undefined}
                {...style.attrs(styles.title, chip.appearance().isUntitled && styles.untitled)}
            >
                <LineText text={chip.appearance().title} />
            </span>

            {/* Address of a named contact */}
            <Show when={address()}>
                {(value) => (
                    <span data-slot="object-chip-address" {...style.attrs(text.sm, styles.address)}>
                        {value()}
                    </span>
                )}
            </Show>
        </>
    );
}

/** Render an object chip's preview beside its trigger once the object is read. */
export function ObjectChipPreview(): JSX.Element {
    const chip = useObjectChip();

    return (
        <Show when={chip.isRead}>
            <HoverCardContent xstyle={styles.hover}>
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
                    {/* Icon and type */}
                    <div {...style.attrs(text.xs, styles.type)}>
                        <ObjectIcon reference={properties.reference} appearance={appearance()} />
                        {locale().capitalize(
                            locale().render(object.type.declared.title, { count: 1 }),
                        )}
                    </div>

                    {/* Title */}
                    <div {...style.attrs(text.base, styles.heading)}>
                        <LineText text={appearance()?.title ?? ""} />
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

/** Give an object's chip parts how it looks: blank until its home answers, then no access. */
function Found(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** The name a contact's source gives. */
    readonly name: string | undefined;
    /** The chip's parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow how it looks, or why it is absent
    const locale = useLocale();
    const appearance = useObjectAppearance(
        () => properties.reference,
        () => properties.name,
    );
    const isWaiting = () => appearance() === undefined && !appearance.isComplete();
    const state: ObjectChipState = {
        get reference() {
            return properties.reference;
        },
        get name() {
            return properties.name;
        },
        appearance: () => appearance() ?? absent(isWaiting() ? "waiting" : "missing", locale()),
        get isRead() {
            return !isWaiting();
        },
        get isWaiting() {
            return isWaiting();
        },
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
    // nothing while loading, else the engine's appearance of an absent object
    return status === "waiting"
        ? { title: "", isUntitled: false, card: {} }
        : ObjectAppearance.absent(status, locale);
}
