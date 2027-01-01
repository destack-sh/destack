import { t } from "@destack/locale";
import { field } from "@destack/object";
import type { Clock } from "@destack/environment";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import * as typography from "@destack/theme/text";
import {
    color,
    motion,
    radius,
    shadow,
    size,
    space,
    stroke,
    text,
    weight,
} from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createSignal,
    createUniqueId,
    type JSX,
    omit,
    onCleanup,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { CollectionBuilder } from "../collection/index.ts";
import { LongPress, Swipe } from "../interaction/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { Toolbar, type ToolbarAttributes } from "../toolbar/index.ts";
import { messageMarker } from "./marker.stylex.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surface } from "@destack/theme/surface";

/** The pixels a finger pulls a message before it lets go to answer it, a thumb's easy reach. */
const SWIPE_DISTANCE = 56;

/** The pixels a finger travels before a message follows it, past a wavering tap or scroll. */
const SWIPE_START = 10;

/** The room of an avatar beside a message, as tall as two lines. */
const AVATAR = size[2];

/** The styles of a message and its parts. */
const styles = style.create({
    // measure what is in it against its own width
    message: {
        position: "relative",
        containerType: "inline-size",
        display: "flex",
        alignItems: "flex-end",
        gap: space[2],
        minWidth: 0,
        width: "100%",
    },
    end: {
        flexDirection: "row-reverse",
    },
    // leave a pull to the side to the message, and one up or down to the page
    swipeable: {
        touchAction: "pan-y",
        transitionProperty: "translate",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
    pulled: (distance: string) => ({
        translate: `${distance} 0`,
        transitionDuration: "0s",
    }),
    // leave a long press to the actions in place of the browser's own selection and menu
    actionable: {
        userSelect: { default: null, [media.pointerCoarse]: "none" },
        WebkitTouchCallout: { default: null, [media.pointerCoarse]: "none" },
    },
    avatar: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: AVATAR,
    },
    // stand beside the body, above a footer's line
    bottom: {
        translate: {
            default: null,
            [style.when.ancestor(":has([data-slot=message-footer])", messageMarker)]:
                `0 calc(-1lh - ${space[2]})`,
        },
    },
    top: {
        alignSelf: "flex-start",
    },
    // line up with the words of a bubble
    besideBubble: {
        paddingInline: {
            default: null,
            [style.when.ancestor(
                ":has([data-slot=bubble]:not([data-variant=ghost]))",
                messageMarker,
            )]: `calc(${space[3]} + ${stroke.border})`,
        },
    },
    // hug a bubble, so its actions stand beside it
    content: {
        display: "flex",
        flexDirection: "column",
        flexGrow: {
            default: 1,
            [style.when.ancestor(
                ":has([data-slot=bubble]:not([data-variant=ghost]))",
                messageMarker,
            )]: 0,
        },
        gap: space[2],
        minWidth: 0,
        // set its text as rows are, larger under a finger
        [text.baseFontSize]: { default: null, [media.hover]: text.smFontSize },
    },
    contentEnd: {
        alignItems: "flex-end",
    },
    header: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "baseline",
        columnGap: space[2],
        // stand off the body it unfolds
        marginBlockEnd: {
            default: null,
            [style.when.ancestor(
                ":has([data-panel-open] [data-slot=message-header])",
                messageMarker,
            )]: space[2],
        },
        minWidth: 0,
        color: color.mutedForeground,
    },
    // fill the line up to a time at its end
    author: {
        flexGrow: {
            default: 0,
            [style.when.ancestor(":has([data-slot=message-time])", messageMarker)]: 1,
        },
        flexShrink: 1,
        flexBasis: {
            default: "auto",
            [style.when.ancestor(":has([data-slot=message-time])", messageMarker)]: 0,
        },
        minWidth: 0,
        color: color.foreground,
        fontWeight: weight.medium,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    time: {
        flexShrink: 0,
        whiteSpace: "nowrap",
    },
    // take one line below the author
    description: {
        flexBasis: "100%",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    footer: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
        color: color.mutedForeground,
    },
    footerEnd: {
        justifyContent: "flex-end",
    },
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        minWidth: 0,
        width: "100%",
    },
    // show at once, as fading bars of neighbouring messages overlap
    actions: {
        opacity: {
            default: 0,
            ":focus-within": 1,
            ":has(button[aria-expanded=true])": 1,
            [style.when.ancestor(":hover", messageMarker)]: { default: 0, [media.hover]: 1 },
            [style.when.ancestor(":focus-visible", messageMarker)]: 1,
            [style.when.ancestor("[data-active]", messageMarker)]: 1,
        },
        pointerEvents: {
            default: "none",
            ":focus-within": "auto",
            ":has(button[aria-expanded=true])": "auto",
            [style.when.ancestor(":hover", messageMarker)]: {
                default: "none",
                [media.hover]: "auto",
            },
            [style.when.ancestor("[data-active]", messageMarker)]: "auto",
        },
    },
    // stay on the last row of a conversation
    last: {
        opacity: {
            default: null,
            [style.when.ancestor(
                ":is([data-slot=message-scroller-item]:last-child *)",
                messageMarker,
            )]: 1,
        },
        pointerEvents: {
            default: null,
            [style.when.ancestor(
                ":is([data-slot=message-scroller-item]:last-child *)",
                messageMarker,
            )]: "auto",
        },
    },
    // float over the corner, or stand beside a bubble, whose corner is far from the row's
    float: {
        position: {
            default: "absolute",
            [style.when.ancestor(
                ":has([data-slot=bubble]:not([data-variant=ghost]))",
                messageMarker,
            )]: "static",
        },
        alignSelf: {
            default: null,
            [style.when.ancestor(
                ":has([data-slot=bubble]:not([data-variant=ghost]))",
                messageMarker,
            )]: "center",
        },
        zIndex: 2,
        insetBlockStart: `calc(-1 * ${space[4]})`,
        insetInlineEnd: space[2],
        padding: `calc(${space[1]} / 2)`,
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[3],
        color: color.foreground,
        boxShadow: shadow.raised,
    },
    floatEnd: {
        insetInlineEnd: "auto",
        insetInlineStart: space[2],
    },
});

/** The sides of a conversation a message stands at: the others' or one's own. */
export const MESSAGE_ALIGNS = {
    start: { title: t.context("option")`Start` },
    end: { title: t.context("option")`End` },
};

/** The side of a conversation a message stands at. */
export type MessageAlign = keyof typeof MESSAGE_ALIGNS;

/** The side of the nearest message and its actions, which its parts share. */
class MessageState {
    /** Read the side it stands at. */
    readonly align: () => MessageAlign;
    /** Whether a finger's long press shows its actions. */
    readonly isActive: Accessor<boolean>;
    /** The actions it has. */
    readonly #actions: CollectionBuilder<string>;
    /** The long press that shows its actions. */
    readonly #press: LongPress;
    /** The swipe that answers it. */
    readonly #swipe: Swipe;
    /** Set whether a long press shows its actions. */
    readonly #setActive: (isActive: boolean) => void;
    /** Stop listening for a press elsewhere. */
    #unwatch: () => void;

    /** Follow the side of a message's properties. */
    constructor(
        align: () => MessageAlign,
        onSwipe: () => (() => void) | undefined,
        direction: () => "ltr" | "rtl",
        clock: Pick<Clock, "setTimeout" | "clearTimeout">,
    ) {
        // start without a long press
        const [isActive, setActive] = createSignal(false, { ownedWrite: true });
        this.align = align;
        this.isActive = isActive;
        this.#actions = new CollectionBuilder();
        this.#setActive = (next) => void setActive(next);
        this.#unwatch = () => undefined;
        onCleanup(() => this.#unwatch());

        // show its actions under a finger that rests, until a press elsewhere
        this.#press = new LongPress(
            {
                pointerType: "touch",
                isDisabled: () => !this.hasActions(),
                onLongPress: ({ target }) => {
                    this.#setActive(true);
                    this.#leaveBy(target);
                },
            },
            clock,
        );

        // answer it by a finger that pulls it forward, in the direction the text runs in
        this.#swipe = new Swipe(
            {
                sides: () => [direction() === "rtl" ? "left" : "right"],
                distance: SWIPE_START,
                canStart: (event) => event.pointerType === "touch" && onSwipe() !== undefined,
                onSwipeEnd: ({ travel, isCancelled }) => {
                    if (!isCancelled && travel >= SWIPE_DISTANCE) {
                        onSwipe()?.();
                    }
                },
            },
            clock,
        );
    }

    /** Read how far a finger pulls it forward, in pixels. */
    pull(): number {
        return Math.min(Math.max(0, this.#swipe.offset() ?? 0), SWIPE_DISTANCE);
    }

    /** Report whether it has actions a long press shows. */
    hasActions(): boolean {
        return this.#actions.items().length > 0;
    }

    /** Add its actions until they unmount. */
    addActions(id: string): void {
        this.#actions.add(id);
    }

    /** Read the handlers of a finger on the message, which leave its presses to what is inside. */
    attributes() {
        return mergeProperties(this.#press.attributes(), {
            onPointerDown: this.#swipe.attributes().onPointerDown,
        });
    }

    /** Hide its actions. */
    leave(): void {
        this.#unwatch();
        this.#setActive(false);
    }

    /** Hide its actions by a press elsewhere. */
    #leaveBy(message: HTMLElement): void {
        // keep them while a press lands inside the message
        this.#unwatch();
        const { ownerDocument } = message;
        const leave = (event: PointerEvent): void => {
            const isInside = event.target instanceof Node && message.contains(event.target);
            if (!isInside) {
                this.leave();
            }
        };
        ownerDocument.addEventListener("pointerdown", leave, { capture: true });
        this.#unwatch = () => {
            ownerDocument.removeEventListener("pointerdown", leave, { capture: true });
            this.#unwatch = () => undefined;
        };
    }
}

/** The nearest message, null outside one. */
const MessageContext = createContext<MessageState | null>(null);

/** The properties of an element of a message, the native element's attributes included. */
export type MessageElementProperties<Target extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties people change in a message's controls and inspector. */
const MESSAGE_PROPERTIES = {
    align: field
        .enum(MESSAGE_ALIGNS)
        .labeled(t.context("label")`align`)
        .described(t`The side of the conversation it stands at.`)
        .default("start"),
};

/** The properties of a message besides its declared ones: its native attributes and its swipe. */
export type MessageAttributes = MessageElementProperties & {
    /** Handle a finger that pulls it to the side, such as to answer it, off by default. */
    readonly onSwipe?: () => void;
};

/** Render one message: its avatar beside its header, body and footer. */
export const Message = defineComponent({
    name: "message",
    properties: MESSAGE_PROPERTIES,
    render(
        properties: RenderProperties<MessageAttributes, typeof MESSAGE_PROPERTIES>,
    ): JSX.Element {
        // show its actions on a long press by a finger, until a press elsewhere
        const rest = omit(properties, "align", "onSwipe");
        const locale = useLocale();
        const state = new MessageState(
            () => properties.align,
            () => properties.onSwipe,
            () => locale().direction,
            useEnvironment().clock,
        );
        const distance = (): string =>
            `${String(locale().direction === "rtl" ? -state.pull() : state.pull())}px`;

        return (
            <MessageContext value={state}>
                {renderElement(
                    "div",
                    "message",
                    rest,
                    () => [
                        messageMarker,
                        typography.text.sm,
                        styles.message,
                        properties.align === "end" && styles.end,
                        state.hasActions() && styles.actionable,
                        properties.onSwipe !== undefined && styles.swipeable,
                        state.pull() > 0 && styles.pulled(distance()),
                    ],
                    mergeProperties(state.attributes(), {
                        get "data-align"() {
                            return properties.align;
                        },
                        get "data-active"() {
                            return state.isActive() ? "" : undefined;
                        },
                        get "data-swiping"() {
                            return state.pull() > 0 ? "" : undefined;
                        },
                    }),
                )}
            </MessageContext>
        );
    },
});

/** The properties of a message, its native attributes included. */
export type MessageProperties = ComponentProperties<typeof Message>;

/** The properties people change in a message avatar's controls and inspector. */
const MESSAGE_AVATAR_PROPERTIES = {
    position: field
        .enum({
            top: { title: t.context("option")`Top` },
            bottom: { title: t.context("option")`Bottom` },
        })
        .labeled(t.context("label")`position`)
        .described(t`Where it stands beside the message, as under a bubble's tail.`)
        .default("bottom"),
};

/** Render the room of an avatar beside a message, empty for all but one of a group. */
export const MessageAvatar = defineComponent({
    name: "messageAvatar",
    properties: MESSAGE_AVATAR_PROPERTIES,
    render(
        properties: RenderProperties<MessageElementProperties, typeof MESSAGE_AVATAR_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "position");

        return renderElement("div", "message-avatar", rest, () => [
            typography.text.xs,
            styles.avatar,
            styles[properties.position],
        ]);
    },
});

/** The properties of a message's avatar, its native attributes included. */
export type MessageAvatarProperties = ComponentProperties<typeof MessageAvatar>;

/** Render the header, the body and the footer of a message below each other. */
export function MessageContent(properties: MessageElementProperties): JSX.Element {
    const align = useMessageAlign();

    return renderElement("div", "message-content", properties, () => [
        styles.content,
        align() === "end" && styles.contentEnd,
    ]);
}

/** Render what stands above a message, such as who wrote it and when. */
export function MessageHeader(properties: MessageElementProperties): JSX.Element {
    return renderElement("div", "message-header", properties, [
        typography.text.sm,
        styles.header,
        styles.besideBubble,
    ]);
}

/** Render the name of who wrote a message, in its header. */
export function MessageAuthor(properties: MessageElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "message-author", properties, [typography.text.sm, styles.author]);
}

/** Render when a message was written, at the end of its author's line. */
export function MessageTime(properties: MessageElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "message-time", properties, styles.time);
}

/** Render a line below a message's author, such as who it is to. */
export function MessageDescription(properties: MessageElementProperties): JSX.Element {
    return renderElement("div", "message-description", properties, styles.description);
}

/** Render what stands below a message, such as whether it was read, or its actions. */
export function MessageFooter(properties: MessageElementProperties): JSX.Element {
    const align = useMessageAlign();

    return renderElement("div", "message-footer", properties, () => [
        typography.text.xs,
        styles.footer,
        styles.besideBubble,
        align() === "end" && styles.footerEnd,
    ]);
}

/** The properties people change in a message toolbar's controls and inspector. */
const MESSAGE_TOOLBAR_PROPERTIES = {
    ...Toolbar.properties,
    placement: field
        .enum({
            float: { title: t.context("option")`Float` },
            inline: { title: t.context("option")`Inline` },
        })
        .labeled(t.context("label")`placement`)
        .described(t`Whether they float over the message's corner, or stand in its footer.`)
        .default("float"),
    autohide: field
        .enum({
            always: { title: t.context("option")`Always` },
            "not-last": { title: t.context("option")`Not last` },
            never: { title: t.context("option")`Never` },
        })
        .labeled(t.context("label")`autohide`)
        .described(t`Whether they hide until the message is pointed at.`)
        .default("always"),
};

/** Render a message's actions, shown while it is pointed at, focused or pressed long. */
export const MessageToolbar = defineComponent({
    name: "messageToolbar",
    properties: MESSAGE_TOOLBAR_PROPERTIES,
    render(
        properties: RenderProperties<ToolbarAttributes, typeof MESSAGE_TOOLBAR_PROPERTIES>,
    ): JSX.Element {
        // offer them to a long press
        const align = useMessageAlign();
        useContext(MessageContext)?.addActions(createUniqueId());
        const rest = omit(properties, "placement", "autohide", "xstyle");

        return (
            <Toolbar
                data-slot="message-toolbar"
                {...rest}
                xstyle={[
                    properties.autohide !== "never" && [styles.actions, transition.reveal],
                    properties.autohide === "not-last" && styles.last,
                    properties.placement === "float" && [surface.popover, styles.float],
                    properties.placement === "float" && align() === "end" && styles.floatEnd,
                    properties.xstyle,
                ]}
            />
        );
    },
});

/** The properties of a message's actions, the toolbar's included. */
export type MessageToolbarProperties = ComponentProperties<typeof MessageToolbar>;

/** Read the side of the nearest message, the start outside one. */
export function useMessageAlign(): () => MessageAlign {
    const state = useContext(MessageContext);

    return () => state?.align() ?? Message.defaults.align;
}

/** Render the messages of one person in a row. */
export function MessageGroup(properties: MessageElementProperties): JSX.Element {
    return renderElement("div", "message-group", properties, styles.group);
}
