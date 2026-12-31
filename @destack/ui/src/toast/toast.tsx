import type { IconName } from "@destack/icon";
import { Icon } from "@destack/ui/icon";
import { Role } from "@destack/access";
import { argument, type Localization, plural, t } from "@destack/locale";
import { isSameList, JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { MOTION_SCALE } from "@destack/theme";
import { transitionProperty } from "@destack/theme/motion.stylex";
import {
    color,
    motion,
    radius,
    size,
    space,
    weight,
    width,
    swatch,
} from "@destack/theme/tokens.stylex";
import { transition } from "@destack/theme/motion";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    type ActionRun,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    onSettled,
    Show,
    undo,
    untrack,
    useContext,
    useEnvironment,
    reload,
    ActionRegistry,
    useActions,
    useLocale,
    type ReloadRelease,
    useReloadReleases,
} from "@destack/view";
import { createMediaQuery } from "@destack/view/primitives/media";
import { type ToastType, useShell } from "@destack/view/frame";
import { ListTransition } from "@destack/view/motion";
import { usePageVisibility } from "@destack/view/primitives/page-visibility";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import { Timeout } from "@destack/view/primitives/timer";
import { icons } from "../icon/icons.stylex.ts";
import { anchor } from "../shell/bands.stylex.ts";
import { Button } from "../button/index.ts";
import { Emblem } from "../emblem/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { Spinner } from "../spinner/index.ts";
import { Hover, Swipe, TOUCH } from "../interaction/index.ts";
import { TopLayer } from "../layer/index.ts";
import { createKeyboardInset } from "../position/index.ts";
import { type Toast, type ToastButton, ToastManager, type ToastOptions } from "./manager.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
    ViewState,
} from "@destack/view/declare";
import { type Action, relationship } from "@destack/object";

/** The time a toast shows before it leaves on its own, in milliseconds. */
const DURATION = 5000;

/** The time a toast with an action shows, in milliseconds, long enough to read and reach it. */
const ACTION_DURATION = 8000;

/** The most toasts a toaster shows at once. */
const VISIBLE_TOASTS = 3;

/** How far each older toast stands out above a newer one, in pixels. */
const PEEK = 10;

/** The gap between the toasts of an open stack, in pixels. */
const GAP = 8;

/** The share of its size each older toast loses behind a newer one. */
const SHRINK = 0.05;

/** How far below its place a toast enters and leaves, nowhere with reduced motion. */
const RISE = `28px * var(${MOTION_SCALE}, 1)`;

/** The scale a toast enters from and leaves to, its own with reduced motion. */
const HIDDEN_SCALE = `scale(calc(1 - 0.08 * var(${MOTION_SCALE}, 1)))`;

/** The toasts that stay, which the focus goes to. */
const STAYING = "[data-slot=toast]:not([data-leaving], [data-limited])";

/** The ground: a dark theme's background, a step lighter so it stands out from a dark page. */
const GROUND = `color-mix(in oklab, ${color.foreground} 18%, ${color.background})`;

/** The room around a toast's buttons, which makes a row of 32 px buttons 44 px high. */
const INSET = "6px";

/** The size of the mark of a toast's kind. */
const MARK = "20px";

/** The light along the edges, a step brighter at the top. */
const EDGE = "inset 0 1px 0 rgb(255 255 255 / 0.18), inset 0 0 0 1px rgb(255 255 255 / 0.14)";

/** The shadow: a close one for the edge, and a wide one for the height over the page. */
const SHADOW = "0 1px 3px rgb(0 0 0 / 0.24), 0 14px 32px -8px rgb(0 0 0 / 0.42)";

/** The glyph in the mark of each kind of toast that shows one. */
const GLYPHS: Readonly<Record<Exclude<ToastType, "default">, () => JSX.Element>> = {
    success: () => <Icon icon="check" />,
    error: () => <Icon icon="x" />,
    warning: () => "!",
    info: () => "i",
    loading: () => <Spinner />,
};

/** The toasts of the nearest toaster, null outside one. */
const ToastContext = createContext<ToastManager | null>(null);

/** Read the toasts of the nearest toaster, refusing a caller outside one. */
export function useToast(): ToastManager {
    const manager = useContext(ToastContext);
    if (manager === null) {
        throw new TypeError("a toast needs a toaster around it");
    }

    return manager;
}

/** Read the nearest toasts, null outside a toaster. */
export function useToastMaybe(): ToastManager | null {
    return useContext(ToastContext);
}

/** Read the button of a toast that undoes the page's latest change. */
export function useUndoButton(): ToastButton {
    const actions = useActions();

    return {
        label: undo.title,
        onClick: async () => {
            await actions.run(undo, null).catch((error: unknown) => {
                actions.fail(ActionRegistry.change(undo, {}, null), error);
            });
        },
    };
}

/** The styles of a toaster and its toasts. */
const styles = style.create({
    // keep the region out of the flow of the page or modal it moves into
    region: {
        position: "fixed",
    },
    toaster: {
        position: "fixed",
        inset: "auto",
        // place it at the window's edge, or above a bar or toolbar
        bottom: `max(${space[4]}, ${anchor.bottom} + ${space[3]})`,
        // move it once a page with another bar is drawn
        transitionProperty: transitionProperty.toaster,
        transitionDuration: motion.durationLong,
        transitionTimingFunction: motion.easingStandard,
        transitionDelay: motion.durationShort,
        left: "50%",
        transform: "translateX(-50%)",
        width: `min(${width.toast}, 100% - 2 * ${space[3]})`,
        overflow: "visible",
        backgroundColor: "transparent",
        color: "inherit",
        outlineStyle: "none",
        // leave the page beside the toasts to the pointer
        pointerEvents: "none",
    },
    // place it above a keyboard at once, which covers the shell's bar
    raised: (keyboard: string) => ({
        bottom: `calc(${keyboard} + ${space[3]})`,
        transitionDuration: "0s",
        transitionDelay: "0s",
    }),
    // keep the pointer in the stack between two toasts
    open: {
        pointerEvents: "auto",
    },
    height: (height: string) => ({ height }),
    layer: (layer: string) => ({ zIndex: layer }),
    place: (transform: string) => ({
        transform: {
            default: transform,
            "@starting-style": `translateY(calc(${RISE})) ${HIDDEN_SCALE}`,
        },
    }),
    toast: {
        position: "absolute",
        insetInline: 0,
        bottom: 0,
        // shrink toward the edge that stands out
        transformOrigin: "top",
        overflow: "clip",
        // leave a finger's swipe to the toast
        touchAction: "none",
        pointerEvents: "auto",
        colorScheme: "dark",
        borderRadius: radius[5],
        color: color.foreground,
        backgroundColor: `color-mix(in oklab, ${GROUND} 94%, transparent)`,
        backdropFilter: "blur(24px) saturate(1.6)",
        boxShadow: `${EDGE}, ${SHADOW}`,
    },
    content: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "flex-end",
        columnGap: space[3],
        minHeight: `calc(${size[2]} + ${space[3]})`,
        paddingBlock: INSET,
        paddingInlineStart: space[3],
        paddingInlineEnd: INSET,
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // leave room for the close button
    closable: {
        paddingInlineEnd: `calc(${INSET} + ${size[2]} + ${space[1]})`,
    },
    // move the action below a text that needs more than two lines beside it
    message: {
        visibility: "visible",
        display: "flex",
        alignItems: "center",
        columnGap: space[3],
        flexGrow: 1,
        flexBasis: style.firstThatWorks(`calc-size(max-content, size / 2 + ${MARK})`, "192px"),
        minWidth: 0,
        maxWidth: "100%",
    },
    // hide an older toast's buttons from the keyboard, its text only from sight
    behind: {
        opacity: 0,
        visibility: "hidden",
        pointerEvents: "none",
    },
    // fade out behind the others, and in again once newer ones leave
    limited: {
        opacity: 0,
        pointerEvents: "none",
    },
    // draw a kind's glyph on a disc in its color, centred on the title's first line
    mark: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        alignSelf: "flex-start",
        flexShrink: 0,
        width: MARK,
        height: MARK,
        marginBlock: `calc((${size[2]} - ${MARK}) / 2)`,
        borderRadius: radius.full,
        color: GROUND,
        fontSize: "13px",
        fontWeight: weight.bold,
        lineHeight: 1,
        [icons.size]: "14px",
        [icons.weight]: "3",
        // pop in, and again as loading work ends
        transform: { default: "scale(1)", "@starting-style": "scale(0.3)" },
        transitionProperty: "transform",
        transitionDuration: motion.durationLong,
        transitionTimingFunction: motion.easingSpring,
    },
    // stand beside both lines of the text
    emblem: {
        flexShrink: 0,
        inlineSize: size[2],
        blockSize: size[2],
        borderRadius: radius[3],
    },
    body: {
        flexGrow: 1,
        minWidth: 0,
        paddingBlock: space[1],
        overflowWrap: "anywhere",
    },
    title: {
        fontWeight: weight.medium,
    },
    description: {
        maxHeight: "5lh",
        overflowY: "auto",
        color: color.mutedForeground,
    },
    // reach the toast's edges with a finger
    button: {
        position: "relative",
        minHeight: size[2],
        "::after": {
            content: "''",
            position: "absolute",
            inset: { default: 0, [media.pointerCoarse]: `calc(-1 * ${INSET})` },
        },
    },
    action: {
        flexShrink: 0,
        paddingInline: space[3],
        fontWeight: weight.medium,
        color: color.foreground,
        backgroundColor: {
            default: `color-mix(in oklab, ${color.foreground} 12%, transparent)`,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${color.foreground} 20%, transparent)`,
            },
        },
    },
    close: {
        position: "absolute",
        insetBlockStart: INSET,
        insetInlineEnd: INSET,
        width: size[2],
        color: {
            default: `color-mix(in oklab, ${color.foreground} 65%, transparent)`,
            ":hover": { default: null, [media.hover]: color.foreground },
            ":focus-visible": color.foreground,
        },
    },
    default: { color: color.foreground, [icons.size]: "18px", [icons.weight]: "1.5" },
    success: { backgroundColor: swatch.successMark },
    error: { backgroundColor: swatch.destructiveMark },
    warning: { backgroundColor: swatch.warningMark },
    info: { backgroundColor: swatch.infoMark },
    loading: { color: color.foreground, [icons.size]: MARK },
});

/** The properties of a toaster. */
export interface ToasterAttributes {
    /** The page whose toasts it shows. */
    readonly children?: JSX.Element;
}

/** The place of a toast in the stack. */
interface ToastPlace {
    /** Its index, the newest the first. */
    readonly index: number;
    /** How far it stands from the newest one's edge, in pixels. */
    readonly offset: number;
    /** The height it is drawn at in pixels, undefined before it is measured. */
    readonly height: number | undefined;
}

/** The places and heights of a toaster's toasts, in an open or a closed stack. */
class ToastStack {
    /** Whether the stack is open, its toasts apart: hovered, focused or tapped. */
    readonly isOpen: Accessor<boolean>;
    /** The ids of the toasts in view, newest first, without those sliding out. */
    readonly #ids: Accessor<readonly string[]>;
    /** The ids of every toast that is rendered. */
    readonly #rendered: Accessor<readonly string[]>;
    /** The height of each toast's content in pixels, by id. */
    readonly #heights: Accessor<ReadonlyMap<string, number>>;
    /** Replace the heights. */
    readonly #setHeights: (
        update: (heights: ReadonlyMap<string, number>) => ReadonlyMap<string, number>,
    ) => void;
    /** Set whether the pointer is on the stack. */
    readonly setHovered: (isHovered: boolean) => void;
    /** Set whether the focus is on the stack. */
    readonly setFocused: (isFocused: boolean) => void;
    /** Set whether a finger opened the stack. */
    readonly setTapped: (isTapped: boolean) => void;

    /** Place some toasts, closed at first. */
    constructor(ids: Accessor<readonly string[]>, rendered: Accessor<readonly string[]>) {
        // start closed, without heights
        const [heights, setHeights] = createSignal<ReadonlyMap<string, number>>(new Map(), {
            ownedWrite: true,
        });
        const [isHovered, setHovered] = createSignal(false, { ownedWrite: true });
        const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });
        const [isTapped, setTapped] = createSignal(false, { ownedWrite: true });
        this.isOpen = createMemo(() => isHovered() || isFocused() || isTapped());
        this.#ids = ids;
        this.#rendered = rendered;
        this.#heights = heights;
        this.#setHeights = setHeights;
        this.setHovered = setHovered;
        this.setFocused = setFocused;
        this.setTapped = setTapped;
    }

    /** Record a toast's height, forgetting the heights of removed toasts. */
    measure(id: string, height: number): void {
        const ids = new Set([...this.#rendered(), id]);
        this.#setHeights(
            (heights) =>
                new Map([...new Map(heights).set(id, height)].filter(([each]) => ids.has(each))),
        );
    }

    /** Report whether a toast is past the most in view, pushed out by newer ones. */
    isLimited(id: string): boolean {
        return !this.#ids().includes(id);
    }

    /** Read the place of a toast: its index, offset and height, past the last one if limited. */
    place(id: string): ToastPlace {
        const index = this.isLimited(id) ? this.#ids().length : this.#ids().indexOf(id);

        return { index, offset: this.#offset(index), height: this.#drawn(id) };
    }

    /** Read how far a toast stands from the newest one's edge, in pixels. */
    #offset(index: number): number {
        // peek out of a closed stack, else clear every newer toast
        if (!this.isOpen()) {
            return index * PEEK;
        }

        return this.#ids()
            .slice(0, index)
            .reduce((offset, each) => offset + this.#heightOf(each) + GAP, 0);
    }

    /** Read the height a toast is drawn at: its own, or the newest one's behind it. */
    #drawn(id: string): number | undefined {
        const [newest] = this.#ids();

        return this.#heights().get(this.isOpen() ? id : (newest ?? id));
    }

    /** Read the stack's height, in pixels. */
    total(): number {
        // take the newest toast's height while closed, else every height and the gaps
        const ids = this.#ids();
        const heights = ids.map((id) => this.#heightOf(id));
        if (!this.isOpen()) {
            return heights[0] ?? 0;
        }

        return heights.reduce((total, each) => total + each, 0) + Math.max(0, ids.length - 1) * GAP;
    }

    /** Read a toast's height, zero before it is measured. */
    #heightOf(id: string): number {
        return this.#heights().get(id) ?? 0;
    }
}

/** The id of the reload toast. */
export const OUTDATED_TOAST = "outdated";

/** The most releases a toast lists by name. */
const LISTED_RELEASES = 3;

/** Describe the releases a reload brings, undefined without one. */
function describeReleases(
    releases: readonly ReloadRelease[],
    locale: Localization,
): (Pick<ToastOptions, "icon" | "color" | "description"> & { readonly title: string }) | undefined {
    // wait for the first release
    const [first] = releases;
    if (first === undefined) {
        return undefined;
    }

    // list up to three by name, else two and the number of the others
    const count = releases.length;
    const names = releases.map((release) =>
        release.package === null ? "Destack" : locale.render(release.package.title),
    );
    const listed = count > LISTED_RELEASES ? names.slice(0, LISTED_RELEASES - 1) : names;
    const others = count - listed.length;
    const more = others === 0 ? [] : [locale.render(t`${argument("others")} more`, { others })];
    const title = locale.render(
        t`${argument("names")} ${plural(argument("count"), { one: "updated", other: "updated" })}`,
        { names: locale.list([...listed, ...more]), count },
    );

    // show the emblem of a single app, and the version of a single release
    const app = count === 1 ? first.package : null;
    const version = count === 1 ? first.version : null;

    return {
        title,
        icon: app?.icon ?? reload.icon,
        color: app?.color,
        ...(version === null ? {} : { description: version }),
    };
}

/** Report whether a toast offers to undo an action, while other changes show themselves. */
function isOffered({ call, origin }: Action, isTouch: boolean): boolean {
    return call !== undefined && (call.isRemoval || (isTouch && origin === "app"));
}

/** Give a page toasts, drawn in a live region over it that F6 moves the focus to and back. */
export const Toaster = defineComponent({
    name: "toaster",
    properties: {},
    render(properties: RenderProperties<ToasterAttributes, Record<never, never>>): JSX.Element {
        // share the toasts with the page
        const locale = useLocale();
        const environment = useEnvironment();
        const shell = useShell();
        const manager = new ToastManager(shell, environment);

        // tell the person how a change ended
        const actions = useActions();
        const undoing = useUndoButton();
        const navigation = useContext(ObjectNavigationContext);
        const isTouch = createMediaQuery(TOUCH);
        const [offered, setOffered] = createSignal<
            { readonly key: string; readonly run: ActionRun } | undefined
        >(undefined, { ownedWrite: true });
        const reporting = actions.report((result) => {
            // end the offer whose toast this one replaces
            setOffered((shown) => (shown?.key === result.key ? undefined : shown));

            // tell a failure with the text its reason declares
            if (result.kind === "failed") {
                const { description: reason } = result;
                const description: ToastOptions =
                    reason === null
                        ? {}
                        : {
                              description: {
                                  ...reason,
                                  values: { ...reason.values, ...result.arguments },
                              },
                          };
                manager.error(result.message("failure"), { id: result.key, ...description });
            }
            // offer to share an object with a principal named on it who cannot see it
            else if (result.kind === "unshared") {
                const { object, subject, isSharer } = result;
                const label = t.context("action")`Share`;
                const given = JsonValue.object({ object, subject, role: Role.VIEWER });
                const onClick = () => actions.start(relationship.action("create"), null, given);
                const title = result.message("success");
                manager.info(title, isSharer ? { action: { label, onClick } } : {});
            }
            // enter the object the person's own creation made
            else if (result.next !== null && navigation !== null) {
                navigation.enter(result.next);
            }
            // tell a final removal, which the person confirmed and undo cannot take back
            else if (result.run.action.isDestructive) {
                manager.show(result.message("success"), {
                    id: result.key,
                    icon: result.run.action.icon,
                    ...(result.left === null ? {} : { description: result.left }),
                });
            }
            // tell a removal, and a finger's run of an app's action, offering to undo it
            else if (isOffered(result.run.action, untrack(isTouch))) {
                manager.show(result.message("success"), {
                    id: result.key,
                    icon: result.run.action.icon,
                    action: undoing,
                });
                setOffered({ key: result.key, run: result.run });
            }
        });

        // close the offer once another change is the newest, which undo would take back instead
        createEffect(
            () => {
                const shown = offered();

                return shown === undefined || actions.undo().newest() === shown.run
                    ? undefined
                    : shown.key;
            },
            (stale) => {
                if (stale !== undefined) {
                    manager.dismiss(stale);
                }
            },
        );
        onCleanup(reporting);

        // offer a reload where the page shows, unless muted
        const releases = useReloadReleases();
        const isOffering = createMemo(
            () => !manager.isMuted(OUTDATED_TOAST) && shell?.lifecycle() !== "hidden",
        );
        createEffect(
            () => {
                // describe the releases, or that the page takes no more changes
                const described = isOffering() ? describeReleases(releases(), locale()) : undefined;
                const { title, description } = ViewState.describe("outdated");

                return described === undefined && isOffering() && actions.isEnded()
                    ? {
                          title: locale().render(title),
                          description: locale().render(description),
                          icon: reload.icon,
                      }
                    : described;
            },
            (described) => {
                // wait for the change, and leave it to a shell in the same page
                const isInShell = shell !== null && window.parent === window;
                if (described === undefined || isInShell) {
                    manager.dismiss(OUTDATED_TOAST);

                    return;
                }

                // show one toast with a reload action
                const { title, ...options } = described;
                manager.show(title, {
                    ...options,
                    id: OUTDATED_TOAST,
                    isLasting: true,
                    action: {
                        label: t.context("action")`Reload`,
                        onClick: () => void actions.run(reload, null).catch(reportError),
                    },
                });
            },
        );
        let region: HTMLElement | undefined;
        let stack: HTMLElement | undefined;

        // place the newest toasts, unless a shell draws them
        const toasts = () => (shell === null ? manager.toasts() : []);
        const inView = createMemo(() => toasts().slice(0, VISIBLE_TOASTS), { equals: isSameList });

        // render as many past them, which fade out and come back, and the ones sliding out
        const transitions = new ListTransition(toasts, (entry) => entry.id);
        const isLeaving = (entry: Toast) => transitions.motion(entry.id) === "leave";
        const shown = createMemo(
            () => {
                const rendered = new Set(toasts().slice(0, 2 * VISIBLE_TOASTS));

                return transitions
                    .items()
                    .filter((entry) => rendered.has(entry) || isLeaving(entry));
            },
            { equals: isSameList },
        );
        const places = new ToastStack(
            () => inView().map((entry) => entry.id),
            () => shown().map((entry) => entry.id),
        );

        // cover the page below a toast that leaves, as a second press may follow the first
        const isClosing = () => shown().some(isLeaving);
        const height = createMemo((before: number = 0) =>
            isClosing() ? Math.max(before, places.total()) : places.total(),
        );
        const hover = new Hover({
            onHoverStart: () => places.setHovered(true),
            onHoverEnd: () => places.setHovered(false),
        });

        // move the focus to the toasts and back with F6
        const focus = new ToasterFocus(() => region);

        // show the stack in the top layer while toasts exist, inside the topmost modal while one is open
        let isShown = false;
        let home: Comment | undefined;
        const raise = (top: HTMLElement | undefined) => {
            // take the stack out of the top layer before moving it
            if (region === undefined || stack === undefined) {
                return;
            }
            if (isShown) {
                stack.hidePopover();
            }

            // place the region where a modal leaves it interactive and announced, else where it rendered
            if (top !== undefined && region.parentElement !== top) {
                top.append(region);
            } else if (top === undefined && home !== undefined && region.nextSibling !== home) {
                home.before(region);
            }

            // raise a connected stack above newer layers
            isShown = untrack(shown).length > 0 && region.isConnected;
            if (isShown) {
                stack.showPopover();
            }
            // close a stack that leaves under the pointer, which sends no leave of its own
            else {
                places.setHovered(false);
                places.setFocused(false);
                places.setTapped(false);
            }
        };
        let stop: (() => void) | undefined;
        onSettled(() => {
            // mark where the region rendered, and follow the document's modal stack
            if (region === undefined) {
                return;
            }
            const modals = TopLayer.of(region);
            home = region.ownerDocument.createComment("toaster");
            region.after(home);
            stop = modals.subscribe(raise);
            raise(modals.top());
        });
        onCleanup(() => {
            // stop following, and take the region out of any modal it moved into
            stop?.();
            home?.remove();
            region?.remove();
        });
        createEffect(
            () => shown()[0]?.id,
            () => raise(region === undefined ? undefined : TopLayer.of(region).top()),
        );

        // open the stack by a finger's tap, and close it by one elsewhere
        const tap = (event: PointerEvent) => {
            const isInside = event.target instanceof Node && stack?.contains(event.target) === true;
            if (event.pointerType === "touch") {
                places.setTapped(isInside);
            }
        };
        onSettled(() => {
            document.addEventListener("click", tap, true);

            return () => document.removeEventListener("click", tap, true);
        });

        // follow a phone's keyboard
        const keyboard = createKeyboardInset();

        return (
            <ToastContext value={manager}>
                {properties.children}
                <section
                    ref={(element) => (region = element)}
                    aria-label={locale().render(t.context("title")`Notifications`)}
                    aria-live="polite"
                    aria-relevant="additions text"
                    aria-atomic="false"
                    tabindex={-1}
                    data-slot="toaster"
                    {...style.attrs(styles.region)}
                    onFocusIn={(event) =>
                        places.setFocused(
                            event.target instanceof Element &&
                                event.target.matches(":focus-visible"),
                        )
                    }
                    onFocusOut={() => places.setFocused(false)}
                >
                    <ol
                        ref={(element) => (stack = element)}
                        popover="manual"
                        data-slot="toaster-stack"
                        data-expanded={places.isOpen() ? "" : undefined}
                        {...hover.attributes()}
                        {...style.attrs(
                            styles.toaster,
                            keyboard() > 0 && styles.raised(`${String(keyboard())}px`),
                            (places.isOpen() || isClosing()) && styles.open,
                            styles.height(`${String(height())}px`),
                        )}
                    >
                        <For each={shown()} keyed={(entry) => entry.id}>
                            {(entry) => (
                                <ToastItem
                                    toast={entry()}
                                    transitions={transitions}
                                    manager={manager}
                                    stack={places}
                                    focus={focus}
                                />
                            )}
                        </For>
                    </ol>
                </section>
            </ToastContext>
        );
    },
});

/** The focus of a toaster: moved to it with F6, and back to where it was. */
class ToasterFocus {
    /** The element focused before the toasts. */
    #previous: HTMLElement | undefined;
    /** The region of the toasts. */
    readonly #region: () => HTMLElement | undefined;

    /** Listen for F6 once mounted. */
    constructor(region: () => HTMLElement | undefined) {
        // press F6 anywhere on the page
        this.#region = region;
        const listener = (event: KeyboardEvent) => this.#press(event);
        onSettled(() => {
            document.addEventListener("keydown", listener);

            return () => document.removeEventListener("keydown", listener);
        });
    }

    /** Move the focus to the toasts, or back to where it was from there. */
    #press(event: KeyboardEvent): void {
        // leave F6 to the page while no toast is shown
        const region = this.#region();
        const toast = region?.querySelector(STAYING);
        const isPressed = event.key === "F6" && !event.defaultPrevented;
        if (!isPressed || region === undefined || toast === null || toast === undefined) {
            return;
        }
        event.preventDefault();

        // go back from the toasts, else go to them
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && region.contains(focused)) {
            this.restore();
        } else {
            this.#previous = focused instanceof HTMLElement ? focused : undefined;
            region.focus();
        }
    }

    /** Move the focus off a leaving toast: to the region while others stay, else back. */
    release(element: HTMLElement | undefined): void {
        // leave a focus elsewhere alone
        const region = this.#region();
        if (element === undefined || !element.contains(document.activeElement)) {
            return;
        }
        const others = region?.querySelectorAll(STAYING).length;
        if (others !== undefined && others > 1) {
            region?.focus();
        } else {
            this.restore();
        }
    }

    /** Move the focus back to where it was before the toasts. */
    restore(): void {
        // focus the element again, else leave the toasts for the page
        const previous = this.#previous;
        this.#previous = undefined;
        previous?.focus();
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && this.#region()?.contains(focused) === true) {
            focused.blur();
        }
    }
}

/** Count down each toast's time while nothing pauses it, calling back once it has run out. */
function followTime(toast: Accessor<Toast>, isPaused: Accessor<boolean>, onEnd: () => void): void {
    // keep the time left, and when the countdown last started
    const { clock } = useEnvironment();
    const timer = new Timeout();
    let remaining = 0;
    let started = 0;

    // stop and start with the pauses, and start over for a toast in the place of another
    createEffect(
        () => ({ shown: toast(), isPaused: isPaused() }),
        ({ shown, isPaused: pauses }, last) => {
            timer.clear();
            if (last?.shown !== shown) {
                remaining = durationOf(shown);
            } else if (!last.isPaused) {
                remaining -= clock.now() - started;
            }

            // never end a toast that stays
            if (!pauses && Number.isFinite(remaining)) {
                started = clock.now();
                timer.set(onEnd, remaining);
            }
        },
    );
}

/** Read the time a toast shows: without end for one that stays, longer to act. */
function durationOf(entry: Toast): number {
    if (entry.isLasting === true || entry.type === "error" || entry.type === "loading") {
        return Number.POSITIVE_INFINITY;
    } else {
        return entry.action === undefined ? DURATION : ACTION_DURATION;
    }
}

/** Render one toast in its place, leaving after its duration unless the stack is open. */
function ToastItem(properties: {
    /** The toast. */
    readonly toast: Toast;
    /** The toasts joining and leaving the stack. */
    readonly transitions: ListTransition<Toast>;
    /** The toasts. */
    readonly manager: ToastManager;
    /** The places of the toasts. */
    readonly stack: ToastStack;
    /** The focus of the toaster. */
    readonly focus: ToasterFocus;
}): JSX.Element {
    // dismiss it, moving the focus off it first
    const locale = useLocale();
    const { manager, stack, transitions } = properties;
    const entry = () => properties.toast;
    const dismiss = () => {
        properties.focus.release(untrack(content));
        manager.dismiss(entry().id);
    };

    // count down its time while the stack is closed, the page is visible and it is in view
    const isVisible = usePageVisibility();
    const isLeaving = () => transitions.motion(entry().id) === "leave";
    const isLimited = () => !isLeaving() && stack.isLimited(entry().id);
    const isPaused = createMemo(() => isLeaving() || stack.isOpen() || !isVisible() || isLimited());
    followTime(entry, isPaused, dismiss);

    // dismiss on a far swipe down or a flick, leaving from where the finger let go
    const [travel, setTravel] = createSignal(0, { ownedWrite: true });
    const swipe = new Swipe(
        {
            sides: () => ["bottom"],
            onSwipeEnd: (event) => {
                if (event.side !== undefined) {
                    setTravel(event.travel);
                    dismiss();
                }
            },
        },
        useEnvironment().clock,
    );

    // measure its content, which its place in the stack depends on
    const [content, setContent] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createResizeObserver(content, (_rectangle, target) =>
        stack.measure(entry().id, target.offsetHeight),
    );

    // place it behind the newer ones, and leave from its last place
    const place = createMemo<ToastPlace>(
        (last) => (isLeaving() && last !== undefined ? last : stack.place(entry().id)),
        {
            equals: (one, other) =>
                one.index === other.index &&
                one.offset === other.offset &&
                one.height === other.height,
        },
    );
    const transform = () => {
        // sink it from its place while it leaves
        const { index, offset } = place();
        if (isLeaving()) {
            return `translateY(calc(${String(travel() - offset)}px + ${RISE})) ${HIDDEN_SCALE}`;
        }

        return `translateY(${String(-offset)}px) scale(${String(stack.isOpen() ? 1 : 1 - index * SHRINK)})`;
    };
    const height = () => {
        const measured = place().height;

        return measured === undefined ? "auto" : `${String(measured)}px`;
    };

    return (
        <li
            {...transitions.attributes(entry().id)}
            data-slot="toast"
            data-type={entry().type}
            data-limited={isLimited() ? "" : undefined}
            inert={isLeaving() || isLimited()}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    dismiss();
                }
            }}
            {...swipe.attributes()}
            {...style.attrs(
                text.sm,
                styles.toast,
                transition.notice,
                styles.place(transform()),
                styles.layer(String(-place().index)),
                styles.height(height()),
                isLeaving() && transition.noticeLeaving,
                isLimited() && styles.limited,
                swipe.style(),
            )}
        >
            <div
                ref={setContent}
                {...style.attrs(
                    styles.content,
                    entry().type !== "loading" && styles.closable,
                    !stack.isOpen() && place().index > 0 && styles.behind,
                )}
            >
                <div {...style.attrs(styles.message)}>
                    <Show when={entry().type} keyed>
                        {(type) => (
                            <ToastMark type={type} icon={entry().icon} color={entry().color} />
                        )}
                    </Show>
                    <div
                        role={entry().type === "error" ? "alert" : undefined}
                        {...style.attrs(styles.body)}
                    >
                        <div data-slot="toast-title" {...style.attrs(styles.title)}>
                            {locale().render(entry().title)}
                        </div>
                        <Show when={entry().description}>
                            {(description) => (
                                <div
                                    data-slot="toast-description"
                                    {...style.attrs(styles.description)}
                                >
                                    {locale().render(description())}
                                </div>
                            )}
                        </Show>
                    </div>
                </div>
                <ToastButtons toast={entry()} onDismiss={dismiss} />
            </div>
        </li>
    );
}

/** Render the mark of a toast: its kind's, or its own icon by default. */
function ToastMark(properties: {
    /** The kind. */
    readonly type: ToastType;
    /** The icon by default. */
    readonly icon: IconName | undefined;
    /** The color of the app it is about, none for another toast. */
    readonly color: SwatchName | undefined;
}): JSX.Element {
    const { type } = properties;
    const mark = (glyph: JSX.Element) => (
        <span data-slot="toast-mark" aria-hidden="true" {...style.attrs(styles.mark, styles[type])}>
            {glyph}
        </span>
    );

    return type === "default" ? (
        <Show when={properties.icon}>
            {(icon) => (
                <Show when={properties.color} fallback={mark(<Icon icon={icon()} />)}>
                    {(hue) => (
                        <span data-slot="toast-emblem" {...style.attrs(styles.emblem)}>
                            <Emblem icon={icon()} color={hue()} />
                        </span>
                    )}
                </Show>
            )}
        </Show>
    ) : (
        mark(GLYPHS[type]())
    );
}

/** Render a toast's action, and a close button unless it is loading. */
function ToastButtons(properties: {
    /** The toast. */
    readonly toast: Toast;
    /** Dismiss the toast. */
    readonly onDismiss: () => void;
}): JSX.Element {
    const locale = useLocale();
    const entry = () => properties.toast;

    return (
        <>
            <Show when={entry().action}>
                {(action) => (
                    <Button
                        variant="ghost"
                        size="sm"
                        data-slot="toast-action"
                        xstyle={[styles.button, styles.action]}
                        onClick={() => {
                            Promise.resolve(action().onClick()).catch(reportError);
                            properties.onDismiss();
                        }}
                    >
                        {locale().render(action().label)}
                    </Button>
                )}
            </Show>
            <Show when={entry().type !== "loading"}>
                <Button
                    isIconOnly
                    variant="ghost"
                    size="sm"
                    aria-label={locale().render(t.context("action")`Close`)}
                    data-slot="toast-close"
                    xstyle={[styles.button, styles.close]}
                    onClick={() => properties.onDismiss()}
                >
                    <Icon icon="x" />
                </Button>
            </Show>
        </>
    );
}

/** The properties of a toaster, its native attributes included. */
export type ToasterProperties = ComponentProperties<typeof Toaster>;
