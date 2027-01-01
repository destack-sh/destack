import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { fade } from "@destack/theme/motion.stylex";
import * as typography from "@destack/theme/text";
import { t } from "@destack/locale";
import { color, icon, motion, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    type Setter,
    Show,
    useContext,
    useEnvironment,
    useLocale,
    usePageWindow,
    type WindowFrame,
} from "@destack/view";
import { scrim } from "../dialog/scrim.stylex.ts";
import { Icon } from "../icon/index.ts";
import { Swipe } from "../interaction/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { createKeyboardInset } from "./keyboard.ts";
import { inset } from "./inset.stylex.ts";
import { gripMarker } from "./marker.stylex.ts";
import { touch } from "./touch.ts";
import { safeArea } from "../shell/bands.stylex.ts";

/** The share of a compact window a sheet grows to at most, as drawers leave content to tap. */
const SHEET_EXTENT = "80dvh";

/** A sheet that is open, as a popover or as a modal. */
const SHOWN = ":is(:popover-open, :modal)";

/** The fade of a sheet's backdrop, as long as the sheet's own. */
const FADE = `max(${motion.durationMedium}, ${fade.reduced})`;

/** The styles of a sheet at the bottom edge of the window. */
const styles = style.create({
    sheet: {
        insetBlockStart: "auto",
        insetBlockEnd: 0,
        insetInlineStart: 0,
        insetInlineEnd: 0,
        marginBlock: 0,
        marginInline: 0,
        // take the whole width over any width its caller sets
        minWidth: "100%",
        maxWidth: "100%",
        maxHeight: SHEET_EXTENT,
        overflowY: "auto",
        overscrollBehavior: "contain",
        borderStartStartRadius: radius[6],
        borderStartEndRadius: radius[6],
        borderEndStartRadius: 0,
        borderEndEndRadius: 0,
        paddingBlockStart: 0,
        [inset.top]: "0px",
        // fade the backdrop with the sheet, both ways
        [scrim.opacity]: { default: "0", [SHOWN]: "1" },
        [scrim.fade]: {
            default: `calc(${FADE} * 2 / 3)`,
            [SHOWN]: FADE,
            ":is([data-instant])": "0s",
        },
        "::backdrop": {
            backgroundColor: color.scrim,
            opacity: { default: scrim.opacity, "@starting-style": 0 },
            transitionProperty: "opacity, display, overlay",
            transitionDuration: scrim.fade,
            transitionTimingFunction: motion.easingStandard,
            transitionBehavior: "allow-discrete",
        },
    },
    // rise in the frame of a window inside the page, and dim that window alone
    framed: (anchor: string, corner: string) => ({
        borderEndEndRadius: corner,
        borderEndStartRadius: corner,
        insetBlockEnd: `anchor(${anchor} bottom)`,
        insetInlineEnd: `anchor(${anchor} right)`,
        insetInlineStart: `anchor(${anchor} left)`,
        maxHeight: `calc(anchor-size(${anchor} height) * 0.8)`,
        maxWidth: "none",
        minWidth: 0,
        width: "auto",
        "::backdrop": {
            borderRadius: corner,
            insetBlockEnd: `anchor(${anchor} bottom)`,
            insetBlockStart: `anchor(${anchor} top)`,
            insetInlineEnd: `anchor(${anchor} right)`,
            insetInlineStart: `anchor(${anchor} left)`,
        },
    }),
    // fill the window, below the clock of a phone
    full: {
        borderStartEndRadius: 0,
        borderStartStartRadius: 0,
        borderWidth: 0,
        height: "100dvh",
        maxHeight: "none",
        paddingBlockStart: `max(${space.surfaceInset}, ${safeArea.top})`,
    },
    // fill the frame of a window inside the page
    framedFull: (anchor: string) => ({
        height: "auto",
        insetBlockStart: `anchor(${anchor} top)`,
        paddingBlockStart: space.surfaceInset,
    }),
    // stand on the keyboard where that covers the end of the frame
    framedRaised: (anchor: string, keyboard: string) => ({
        insetBlockEnd: `max(anchor(${anchor} bottom), ${keyboard})`,
    }),
    // cover the sheet it opened from, whose scrim already dims the page
    covering: (height: string) => ({
        minHeight: height,
        "::backdrop": { backgroundColor: "transparent" },
    }),
    // stay atop the rows that scroll under it
    header: {
        position: "sticky",
        insetBlockStart: 0,
        zIndex: 1,
        // reach the edges over the content's inset, starting on the rows' text
        marginInline: `calc(-1 * ${inset.size})`,
        // span the sheet whatever way its content lays out
        alignSelf: "stretch",
        justifySelf: "stretch",
        paddingInline: space.surfaceInset,
        backgroundColor: color.popover,
        touchAction: "none",
        userSelect: "none",
    },
    heading: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minHeight: size[3],
        paddingBlockEnd: space[1],
    },
    end: {
        flexShrink: 0,
        display: "flex",
        marginInlineStart: "auto",
    },
    name: {
        fontWeight: weight.semibold,
    },
    title: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    back: {
        [icon.base]: icon.lg,
        display: "inline-grid",
        placeItems: "center",
        flexShrink: 0,
        width: size.row,
        height: size.row,
        marginInlineStart: `calc(-1 * ${space[3]})`,
        marginInlineEnd: `calc(-1 * ${space[2]})`,
        borderRadius: radius.full,
        cursor: "default",
    },
    grip: {
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        blockSize: space[5],
        inlineSize: "100%",
        touchAction: "none",
        outlineStyle: "none",
    },
    // show the grip's focus on its bar
    bar: {
        width: size[4],
        height: space[1],
        borderRadius: radius.full,
        backgroundColor: {
            default: color.border,
            [style.when.ancestor(":focus-visible", gripMarker)]: color.ring,
        },
    },
    // leave a home indicator its room
    room: (bottom: string) => ({ paddingBlockEnd: `max(${space.surfaceInset}, ${bottom})` }),
    // stand on a phone's keyboard
    raised: (keyboard: string) => ({
        insetBlockEnd: keyboard,
        maxHeight: `calc(100dvh - ${keyboard})`,
    }),
});

/** The sheet of the nearest overlay, null outside one. */
export const OverlaySheetContext = createContext<OverlaySheet | null>(null);

/** Read the styles of a title atop an overlay's sheet, none beside an anchor. */
export function useSheetTitle(): Accessor<style.Styles> {
    const sheet = useContext(OverlaySheetContext);

    return () => (sheet?.isShown() === true ? [typography.text.base, styles.name] : undefined);
}

/** A sheet at the bottom edge a popover or a menu shows as in a compact window. */
export class OverlaySheet {
    /** Whether the overlay shows as a sheet, else beside its anchor. */
    readonly isShown: Accessor<boolean>;
    /** Whether the sheet fills the window, as one to write or search in does. */
    readonly isFull: Accessor<boolean>;
    /** The room a home indicator takes under the sheet, in CSS pixels. */
    readonly #bottom: Accessor<number>;
    /** The frame of a window inside the page, null for the viewport. */
    readonly #frame: WindowFrame | null;
    /** The height of the on-screen keyboard in pixels, zero while closed. */
    readonly keyboard: Accessor<number>;
    /** Render the control beside the title, undefined without one. */
    readonly end: Accessor<(() => JSX.Element) | undefined>;
    /** Set what renders the control beside the title. */
    readonly #setEnd: Setter<(() => JSX.Element) | undefined>;
    /** The drag that pulls the sheet down to close it. */
    readonly swipe: Swipe;

    /** Follow the window of an overlay: whether it takes the focus, is on the page and fills it. */
    constructor(
        isFocusing: Accessor<boolean>,
        isPresent: Accessor<boolean>,
        close: () => void,
        isFilling: Accessor<boolean> = () => false,
    ) {
        // rise in a compact window, over its keyboard
        const pageWindow = usePageWindow();
        this.#bottom = pageWindow.bottom;
        this.#frame = pageWindow.frame;
        this.isShown = createMemo(() => pageWindow.size() === "compact" && isFocusing());
        this.isFull = () => this.isShown() && isFilling();

        // follow the keyboard
        const covered = createMemo(() => (isPresent() ? createKeyboardInset() : undefined));
        this.keyboard = () => covered()?.() ?? 0;

        // take a control beside the title from the content
        const [end, setEnd] = createSignal<(() => JSX.Element) | undefined>(undefined, {
            ownedWrite: true,
        });
        this.end = end;
        this.#setEnd = setEnd;

        // close it once pulled down far or fast enough
        this.swipe = new Swipe(
            {
                sides: () => ["bottom"],
                isElastic: true,
                onSwipeEnd: ({ side }) => {
                    if (side !== undefined) {
                        close();
                    }
                },
            },
            useEnvironment().clock,
        );
    }

    /** Render a control beside the title until its owner unmounts. */
    place(render: () => JSX.Element): void {
        this.#setEnd(() => render);
        onCleanup(() => this.#setEnd(undefined));
    }

    /** Return the StyleX styles of the sheet, at least as tall in pixels as one it covers. */
    styles(covered = 0): style.Styles {
        const keyboard = this.keyboard();

        return [
            transition.popoverSheet,
            touch,
            styles.sheet,
            styles.room(`${String(this.#bottom())}px`),
            this.#frame !== null && styles.framed(this.#frame.anchor, this.#frame.radius),
            this.isFull() && styles.full,
            this.isFull() && this.#frame !== null && styles.framedFull(this.#frame.anchor),
            covered > 0 && styles.covering(`${String(covered)}px`),
            this.swipe.style(),
            keyboard > 0 &&
                (this.#frame === null
                    ? styles.raised(`${String(keyboard)}px`)
                    : styles.framedRaised(this.#frame.anchor, `${String(keyboard)}px`)),
        ];
    }
}

/** Render the row with a bar atop a sheet, which a drag moves the sheet by. */
export function OverlaySheetGrip(
    properties: ElementProperties & Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">,
): JSX.Element {
    return renderElement("div", "sheet-grip", properties, [gripMarker, styles.grip], {
        get children() {
            return <span {...style.attrs(styles.bar)} />;
        },
    });
}

/** Render a control beside the title of the sheet around it, else in place. */
export function OverlaySheetEnd(properties: {
    /** The control, such as a button that clears the value. */
    readonly children: JSX.Element;
}): JSX.Element {
    const sheet = useContext(OverlaySheetContext);

    return (
        <Show when={sheet?.isShown()} fallback={properties.children}>
            <OverlaySheetPlace>{properties.children}</OverlaySheetPlace>
        </Show>
    );
}

/** Place a control beside the title of the sheet around it for as long as it renders. */
function OverlaySheetPlace(properties: { readonly children: JSX.Element }): JSX.Element {
    const sheet = useContext(OverlaySheetContext);
    sheet?.place(() => properties.children);

    return null;
}

/** Render the top of an overlay's sheet: its grip, its title and the way back. */
export function OverlaySheetHeader(properties: {
    /** The sheet, which a drag on the header pulls down. */
    readonly sheet: OverlaySheet;
    /** What the sheet is for, undefined where its content says so. */
    readonly title: string | undefined;
    /** Go back to the sheet it opened from, undefined for the first. */
    readonly onBack?: (() => void) | undefined;
}): JSX.Element {
    const locale = useLocale();

    return (
        <div
            data-slot="sheet-header"
            {...properties.sheet.swipe.attributes()}
            {...style.attrs(styles.header)}
        >
            {/* Grip */}
            <OverlaySheetGrip aria-hidden="true" />

            {/* Title, which the overlay's label already tells a screen reader */}
            <Show when={properties.title ?? properties.sheet.end()}>
                <div {...style.attrs(typography.text.base, styles.name, styles.heading)}>
                    <Show when={properties.onBack}>
                        {(goBack) => (
                            <span
                                role="menuitem"
                                tabindex={-1}
                                aria-label={locale().render(t.context("action")`Back`)}
                                onClick={() => goBack()()}
                                {...style.attrs(styles.back)}
                            >
                                <Icon
                                    icon={
                                        locale().direction === "rtl"
                                            ? "chevron-right"
                                            : "chevron-left"
                                    }
                                />
                            </span>
                        )}
                    </Show>
                    <span aria-hidden="true" {...style.attrs(styles.title)}>
                        {properties.title}
                    </span>
                    <Show when={properties.sheet.end()}>
                        {(render) => <span {...style.attrs(styles.end)}>{render()()}</span>}
                    </Show>
                </div>
            </Show>
        </div>
    );
}
