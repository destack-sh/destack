import { t } from "@destack/locale";
import { field } from "@destack/object";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, weight, width } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    createContext,
    createEffect,
    createSignal,
    isHydrating,
    isServer,
    type JSX,
    omit,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { OverlayBoundary } from "../overlay-failure/index.ts";
import { transition } from "@destack/theme/motion";
import {
    createCover,
    stateOf,
    OpenChange,
    type OpenChildren,
    OpenContext,
    Overlay,
    TopLayer,
    type TriggerProperties,
} from "../layer/index.ts";
import {
    type Anchor,
    ANCHOR_PROPERTIES,
    OverlaySheet,
    OverlaySheetContext,
    OverlaySheetHeader,
    useSheetTitle,
    Position,
    PositionAnchor,
} from "../position/index.ts";
import { contentOr, type ElementProperties, renderElement, type Render } from "../render/index.ts";
import { Icon } from "../icon/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { icons } from "../icon/icons.stylex.ts";
import { type PopoverOptions, PopoverState } from "./state.ts";
import { inset } from "../position/inset.stylex.ts";

/** The properties people change in a popover's controls and inspector. */
const POPOVER_CONTENT_PROPERTIES = {
    side: ANCHOR_PROPERTIES.side.default("bottom"),
    align: ANCHOR_PROPERTIES.align.default("center"),
    width: field
        .enum({
            fixed: {
                title: t.context("option")`Fixed`,
                description: t`As wide as a form.`,
            },
            fit: {
                title: t.context("option")`Fit`,
                description: t`As wide as its content.`,
            },
            wide: {
                title: t.context("option")`Wide`,
                description: t`Wider than a form, such as for a list of people and their access.`,
            },
        })
        .labeled(t.context("label")`width`)
        .described(t`Whether the popover takes a form's width or fits its content.`)
        .default("fixed"),
    popover: field
        .enum({
            auto: {
                title: t.context("option")`Auto`,
                description: t`Takes the focus, and closes on Escape or a press outside.`,
            },
            manual: {
                title: t.context("option")`Manual`,
                description: t`Leaves the focus where it is, and closes only when its owner closes it.`,
            },
            hint: {
                title: t.context("option")`Hint`,
                description: t`Leaves the focus where it is, and closes on Escape or a press outside.`,
            },
        })
        .labeled(t.context("label")`popover`)
        .described(t`How it takes the focus and closes, as the popover attribute says.`)
        .default("auto"),
};

/** How many popover widths a wide popover spans: room for a person, a role and an action. */
const WIDE = 1.5;

/** The popover of the nearest popover root, null outside one. */
export const PopoverContext = createContext<PopoverState | null>(null);

/** The styles every popover shares. */
const styles = style.create({
    // hold a person, a role and an action on one row
    wide: {
        width: `calc(${WIDE} * ${width.popover})`,
    },
    // hug a few controls, as a bar beside selected words does
    fit: {
        width: "fit-content",
        [inset.size]: space.popupInset,
    },
    content: {
        outlineStyle: "none",
        // set its own text, icons and presses, as it inherits from wherever it sits in the page
        pointerEvents: "auto",
        textAlign: "start",
        whiteSpace: "normal",
        [icons.size]: "1em",
        width: width.popover,
        maxWidth: `calc(100vw - 2 * ${space[1]})`,
        maxHeight: `calc(100dvh - 2 * ${space[1]})`,
        overflowWrap: "anywhere",
        inset: "auto",
        [inset.size]: space.surfaceInset,
        [inset.top]: space.surfaceInset,
        padding: inset.size,
    },
    // show the page around it as it is
    clear: {
        "::backdrop": {
            backgroundColor: "transparent",
        },
    },
    header: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        marginBlockEnd: { default: space[3], ":last-child": 0 },
    },
    footer: {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: space[2],
        marginBlockStart: space[3],
    },
    title: {
        fontWeight: weight.medium,
    },
    // a quiet button in the corner, beside the title, as dialogs place their close button
    close: {
        position: "absolute",
        insetBlockStart: space[2],
        insetInlineEnd: space[2],
        display: "inline-grid",
        placeItems: "center",
        width: space[6],
        height: space[6],
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
        },
        color: color.mutedForeground,
    },
    description: {
        color: color.mutedForeground,
    },
    viewport: {
        position: "relative",
        overflow: "clip",
    },
});

/** The properties of a popover root. */
export interface PopoverProperties<Payload = unknown> extends PopoverOptions {
    /** The popover that triggers elsewhere open, which holds the open state in the root's place. */
    readonly state?: PopoverState<Payload>;
    /** The trigger and content, or what it shows for the trigger it opened from. */
    readonly children?: OpenChildren<Payload>;
}

/** The properties of a popover's trigger, a native button's attributes included. */
export type PopoverTriggerProperties<Payload = unknown> = ElementProperties &
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "style"> &
    TriggerProperties<Payload, PopoverState<Payload>>;

/** The properties of a popover's content besides its declared ones: its anchor and gap. */
export interface PopoverContentAttributes extends Omit<
    JSX.HTMLAttributes<HTMLElement>,
    "class" | "ref" | "onBeforeToggle" | "onToggle" | "title"
> {
    /** Handle a non-modal popover element opening or closing, after the popover follows it. */
    readonly onToggle?: (event: ToggleEvent & { readonly currentTarget: HTMLElement }) => void;
    /** What it is placed beside in place of its trigger: an element, or a box in the viewport. */
    readonly anchor?: Anchor | undefined;
    /** The gap from the trigger in pixels, 4 by default. */
    readonly sideOffset?: number;
    /** When the content is on the page, while it is open by default. */
    readonly mounted?: "open" | "always";
    /** The StyleX styles applied after the popover's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** Read the popover of the nearest popover root, refusing elements outside one. */
export function usePopover(): PopoverState {
    const popover = useContext(PopoverContext);
    if (popover === null) {
        throw new TypeError("popover elements need a popover root around them");
    }

    return popover;
}

/** Connect a trigger to the popover content it opens. */
export function Popover<Payload = unknown>(properties: PopoverProperties<Payload>): JSX.Element {
    // take the caller's popover, else one of its own
    const popover = stateOf(properties, () => new PopoverState<Payload>(properties));

    return (
        <PopoverContext value={popover}>
            <OpenContext value={popover.isOpen}>
                {popover.state.render(properties.children)}
            </OpenContext>
        </PopoverContext>
    );
}

/** Render the element that toggles its popover and anchors it, a button by default. */
export function PopoverTrigger<Payload = unknown>(
    properties: PopoverTriggerProperties<Payload>,
): JSX.Element {
    // open its root's popover, or the one it is given from elsewhere
    const given = untrack(() => properties.state);
    const popover = given ?? usePopover();
    const id = popover.state.triggerId();
    const rest = omit(properties, "state", "payload");
    let element: HTMLElement | undefined;
    onCleanup(() => given?.drop(element));

    return renderElement("button", "popover-trigger", rest, [], {
        type: "button",
        id,
        get "data-popup-open"() {
            return popover.state.isFrom(element) ? "" : undefined;
        },
        get popovertarget() {
            return popover.isModal() ? undefined : popover.id;
        },
        "aria-haspopup": "dialog",
        get "aria-expanded"() {
            // leave a trigger alone with its popover to the platform, which tells it open
            if (given === undefined && !popover.isModal()) {
                return undefined;
            }

            return popover.state.isFrom(element) ? "true" : "false";
        },
        "aria-controls": popover.id,
        ref: (target: HTMLElement) => {
            element = target;
            if (given === undefined) {
                popover.setTrigger(target);
            }
        },
        onClick: (event: MouseEvent & { readonly currentTarget: HTMLElement }) =>
            popover.toggle(event, { element: event.currentTarget, payload: properties.payload }),
    });
}

/** Render content in the top layer beside its trigger, labelled by the trigger. */
export const PopoverContent = defineComponent({
    name: "popoverContent",
    properties: POPOVER_CONTENT_PROPERTIES,
    render(
        properties: RenderProperties<PopoverContentAttributes, typeof POPOVER_CONTENT_PROPERTIES>,
    ): JSX.Element {
        // read the popover and its placement
        const popover = usePopover();
        const { clock, scheduler } = useEnvironment();
        const rest = omit(
            properties,
            "anchor",
            "side",
            "align",
            "sideOffset",
            "onToggle",
            "width",
            "popover",
            "mounted",
            "children",
        );

        // rise from the bottom of a compact window where it takes the focus
        const isFocusing = () => popover.isModal() || properties.popover === "auto";
        const sheet = new OverlaySheet(
            () => isFocusing() && !popover.state.isAdopted(),
            () => popover.state.isPresent(),
            () => popover.close(),
        );
        createCover(
            () => sheet.isShown() && popover.state.isPresent(),
            () => popover.close(),
        );

        // title a sheet by its own label, else by its trigger
        const name = (): string | undefined => {
            const own = properties["aria-label"];

            return typeof own === "string" ? own : popover.state.title();
        };

        // mount the parts while on the page, and in server markup, which opens without scripts
        const [isServed, setServed] = createSignal(isServer || isHydrating(), { ownedWrite: true });
        onSettled(() => {
            if (untrack(isServed)) {
                popover.adopt();
            }
            setServed(false);
        });
        const children = (): JSX.Element => (
            <Show when={properties.mounted === "always" || isServed() || popover.state.isPresent()}>
                <Show when={sheet.isShown()}>
                    <OverlaySheetHeader
                        sheet={sheet}
                        title={popover.isTitled() ? undefined : name()}
                    />
                </Show>
                <OverlaySheetContext value={sheet}>
                    <OverlayBoundary>{properties.children}</OverlayBoundary>
                </OverlaySheetContext>
            </Show>
        );
        const modalRest = omit(rest, "tabindex");
        const label = (): string | undefined =>
            properties["aria-label"] === undefined
                ? popover.isTitled()
                    ? `${popover.id}-title`
                    : popover.state.labelId()
                : undefined;

        // show the popover once open and its content ready, and hide it as it closes
        const isVisible = popover.state.visibility(clock);
        createEffect(
            () => ({ isOpen: popover.state.isAdopted() ? popover.isOpen() : isVisible() }),
            ({ isOpen }) => untrack(() => popover.sync(isOpen)),
        );

        return (
            <Overlay state={popover.state}>
                <PositionAnchor
                    anchor={properties.anchor}
                    onAnchor={(element) => popover.setAnchor(element)}
                />
                <Show
                    when={popover.isModal()}
                    fallback={renderElement(
                        "div",
                        "popover-content",
                        rest,
                        () => [
                            text.sm,
                            surface.overlay,
                            styles.content,
                            properties.width === "fit" && !sheet.isShown() && styles.fit,
                            properties.width === "wide" && styles.wide,
                            sheet.isShown()
                                ? [sheet.styles(), styles.clear]
                                : [
                                      Position.beside(properties.side, properties.align),
                                      Position.offset(properties.side, properties.sideOffset),
                                  ],
                        ],
                        {
                            id: popover.id,
                            get popover() {
                                return properties.popover;
                            },
                            role: "dialog" as const,
                            tabindex: -1,
                            get "aria-labelledby"() {
                                return label();
                            },
                            get "aria-describedby"() {
                                return popover.isDescribed()
                                    ? `${popover.id}-description`
                                    : undefined;
                            },
                            get "data-open"() {
                                return popover.isOpen() ? "" : undefined;
                            },
                            get "data-closed"() {
                                return popover.isOpen() ? undefined : "";
                            },
                            get "data-side"() {
                                return properties.side;
                            },
                            get "data-align"() {
                                return properties.align;
                            },
                            get "data-sheet"() {
                                return sheet.isShown() ? "" : undefined;
                            },
                            ref: (element) => {
                                TopLayer.of(element).watch(element, scheduler);
                                popover.setContent(element);
                            },
                            onBeforeToggle: (event) => popover.request(event),
                            onToggle: (event) => {
                                // follow the platform before the caller's handler, then leave the page once hidden
                                popover.follow(event);
                                properties.onToggle?.(event);
                                if (event.newState === "closed") {
                                    popover.state.unmount(event.currentTarget);
                                }
                            },
                            get children() {
                                return children();
                            },
                        },
                    )}
                >
                    <dialog
                        id={popover.id}
                        closedby="any"
                        aria-labelledby={label()}
                        aria-describedby={
                            popover.isDescribed() ? `${popover.id}-description` : undefined
                        }
                        data-slot="popover-content"
                        data-open={popover.isOpen() ? "" : undefined}
                        data-closed={popover.isOpen() ? undefined : ""}
                        data-side={properties.side}
                        data-align={properties.align}
                        data-sheet={sheet.isShown() ? "" : undefined}
                        {...modalRest}
                        ref={(element) => popover.setContent(element)}
                        children={children()}
                        onCancel={(event) => popover.requestModal(event)}
                        onClose={(event) => {
                            // follow the platform, then leave the page once closed
                            popover.followModal();
                            popover.state.unmount(event.currentTarget);
                        }}
                        {...style.attributes(
                            [
                                text.sm,
                                surface.overlay,
                                styles.content,
                                properties.width === "fit" && !sheet.isShown() && styles.fit,
                                properties.width === "wide" && styles.wide,
                                sheet.isShown()
                                    ? sheet.styles()
                                    : [
                                          transition.modalPopover,
                                          styles.clear,
                                          Position.area(properties.side, properties.align),
                                      ],
                                properties.xstyle,
                            ],
                            properties.style,
                        )}
                    />
                </Show>
            </Overlay>
        );
    },
});

/** The properties of a popover's content, the native element's attributes included. */
export type PopoverContentProperties = ComponentProperties<typeof PopoverContent>;

/** The properties of an element of a popover, the native element's attributes included. */
export type PopoverElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** Render an element the popover is placed beside in place of its trigger. */
export function PopoverAnchor(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    const popover = usePopover();

    return renderElement("div", "popover-anchor", properties, null, {
        ref: (element) => popover.setAnchor(element),
    });
}

/** Render content that slides as its popover moves from one trigger to another. */
export function PopoverViewport(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    const popover = usePopover();

    return renderElement("div", "popover-viewport", omit(properties, "children"), styles.viewport, {
        ref: (element) => popover.setViewport(element),
        get children() {
            return <div data-slot="popover-viewport-content">{properties.children}</div>;
        },
    });
}

/** Render the element that closes its popover, a button by default. */
export function PopoverClose(properties: PopoverTriggerProperties): JSX.Element {
    // draw a quiet close icon where the caller gives no content
    const popover = usePopover();
    const locale = useLocale();
    const isOwn = !("children" in properties) && properties.render === undefined;

    return renderElement("button", "popover-close", properties, isOwn ? styles.close : [], {
        type: "button",
        get "aria-label"() {
            return isOwn ? locale().render(t.context("action")`Close`) : undefined;
        },
        onClick: (event: MouseEvent) => popover.close(new OpenChange("close-press", event)),
        get children() {
            return contentOr(properties, () => <Icon icon="x" />);
        },
    });
}

/** Render the top of a popover with its title and description. */
export function PopoverHeader(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "popover-header", properties, styles.header);
}

/** Render the bottom row of a popover with its actions. */
export function PopoverFooter(properties: PopoverElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "popover-footer", properties, styles.footer);
}

/** Render the title that labels its popover. */
export function PopoverTitle(
    properties: PopoverElementProperties<HTMLHeadingElement>,
): JSX.Element {
    // label the popover for as long as the title renders
    const popover = usePopover();
    popover.title();
    const sheetTitle = useSheetTitle();

    return renderElement(
        "h2",
        "popover-title",
        properties,
        () => [text.sm, styles.title, sheetTitle()],
        {
            get id() {
                return `${popover.id}-title`;
            },
        },
    );
}

/** Render the description that describes its popover. */
export function PopoverDescription(
    properties: PopoverElementProperties<HTMLParagraphElement>,
): JSX.Element {
    // describe the popover for as long as the description renders
    const popover = usePopover();
    popover.describe();

    return renderElement("p", "popover-description", properties, [text.sm, styles.description], {
        get id() {
            return `${popover.id}-description`;
        },
    });
}
