import { Icon } from "@destack/ui/icon";
import { fade } from "@destack/theme/motion.stylex";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { transition } from "@destack/theme/motion";
import {
    color,
    motion,
    radius,
    icon,
    size,
    space,
    text,
    weight,
    width,
} from "@destack/theme/tokens.stylex";
import * as typography from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createEffect,
    createUniqueId,
    type JSX,
    omit,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { OverlayBoundary } from "../overlay-failure/index.ts";
import { Button } from "../button/index.ts";
import {
    stateOf,
    createCover,
    Dismissal,
    OpenChange,
    type OpenChildren,
    OpenContext,
    type OpenProperties,
    OpenState,
    Overlay,
    TopLayer,
    type TriggerProperties,
} from "../layer/index.ts";
import { type ElementProperties, renderElement, type Render } from "../render/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { close } from "./close.stylex.ts";
import { scrim } from "./scrim.stylex.ts";
import {
    type ComponentProperties,
    type RenderProperties,
    defineComponent,
} from "@destack/view/declare";
import { field } from "@destack/object";
import { icons } from "../icon/icons.stylex.ts";
import { dialogs } from "./dialog.stylex.ts";
import {
    OverlaySheet,
    OverlaySheetContext,
    OverlaySheetHeader,
    useSheetTitle,
} from "../position/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { keyboard } from "../position/keyboard.stylex.ts";
import { safeArea } from "../shell/bands.stylex.ts";

/** The widest a dialog grows. */
const DIALOG_WIDTH = width.dialog;

/** The opacity of a backdrop over another dialog, half as the page is dimmed already. */
const NESTED_SCRIM = "0.5";

/** The styles of a dialog and its elements. */
const styles = style.create({
    // start icons at the text's size and wrap words again, as a layer of its own wherever it opens from
    content: {
        [icons.size]: "1em",
        whiteSpace: "normal",
        // stack its parts in a column, so a part with no minimum height shrinks to fit
        display: { default: "none", ":is([open])": "flex" },
        flexDirection: "column",
        gap: space[4],
        width: `min(100% - 2 * ${space[4]}, ${DIALOG_WIDTH})`,
        maxWidth: "none",
        maxHeight: `calc(100dvh - ${keyboard.height} - ${dialogs.top} - ${space[4]})`,
        marginInline: "auto",
        marginBlock: `${dialogs.top} auto`,
        [inset.size]: space.surfaceInset,
        padding: inset.size,
        borderRadius: radius[5],
        // take the focus without a ring where nothing inside takes it
        outlineStyle: "none",
        // fade the backdrop with the dialog, which a drag may fade further
        [scrim.fade]: { default: fade.short, ":is([data-instant])": "0s" },
        [scrim.opacity]: {
            default: "0",
            ":modal": { default: "1", ":is(:modal *)": NESTED_SCRIM },
        },
        "::backdrop": {
            backgroundColor: color.scrim,
            opacity: { default: `calc(${scrim.opacity} * ${scrim.share})`, "@starting-style": 0 },
            transitionProperty: "opacity, display, overlay",
            transitionDuration: scrim.fade,
            transitionTimingFunction: motion.easingStandard,
            transitionBehavior: "allow-discrete",
        },
    },
    // leave room for the close button
    closable: { [close.room]: size[2] },
    unclosable: { [close.room]: "0px" },
    // end above the keyboard
    raised: (height: string) => ({ [keyboard.height]: height }),
    sheet: {
        gap: space[3],
    },
    // center the close button on the title's line
    close: {
        position: "absolute",
        top: `calc(${space.surfaceInset} + ${text.lgFontSize} * ${text.lgLineHeight} / 2 - ${size[2]} / 2)`,
        // end the cross, half as wide as its icon, on the edge the content ends on
        insetInlineEnd: `calc(${inset.size} - (${size[2]} - ${icon.base}) / 2 - ${icon.base} / 4)`,
    },
    // keep the close button on the title's line under a sheet's grip
    closeSheet: {
        top: `calc(${space[5]} + ${space[3]} + ${text.baseFontSize} * ${text.baseLineHeight} / 2 - ${size[2]} / 2)`,
    },
    // keep it on the title's line below the clock of a phone
    closeFull: {
        top: `calc(max(${space.surfaceInset}, ${safeArea.top}) + ${text.baseFontSize} * ${text.baseLineHeight} / 2 - ${size[2]} / 2)`,
    },
    header: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        paddingInlineEnd: close.room,
        textAlign: "start",
    },
    footer: {
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: space[2],
    },
    title: {
        fontWeight: weight.medium,
    },
    description: {
        color: color.mutedForeground,
    },
});

/** The dialog of the nearest dialog root, null outside one. */
const DialogContext = createContext<DialogState | null>(null);

/** The open state and ids of a dialog, which its trigger, content and text share. */
export class DialogState<Payload = unknown> {
    /** The id of the dialog element. */
    readonly id: string;
    /** The id of the dialog's title. */
    readonly titleId: string;
    /** The id of the dialog's description. */
    readonly descriptionId: string;
    /** Whether the dialog is open. */
    readonly isOpen: Accessor<boolean>;
    /** Whether a title is on screen. */
    readonly isTitled: Accessor<boolean>;
    /** Whether a description is on screen. */
    readonly isDescribed: Accessor<boolean>;
    /** Whether the page behind the open dialog is inert. */
    readonly isModal: Accessor<boolean>;
    /** The open state, and the trigger it opened from. */
    readonly state: OpenState<Payload>;
    /** Why the platform closes the dialog. */
    readonly #dismissal: Dismissal;
    /** The titles on screen. */
    readonly #titles: CollectionBuilder<string>;
    /** The descriptions on screen. */
    readonly #descriptions: CollectionBuilder<string>;
    /** Whether the state showed the dialog element. */
    #isShown: boolean;

    /** Create the state of a dialog, open when its options ask for it. */
    constructor(options: DialogOptions = {}) {
        // follow the controlled state, else the dialog's own
        this.#dismissal = new Dismissal();
        this.id = createUniqueId();
        this.state = new OpenState(options, this.id);
        this.titleId = createUniqueId();
        this.descriptionId = createUniqueId();
        this.isOpen = this.state.isOpen;
        this.isTitled = () => this.#titles.size() > 0;
        this.isDescribed = () => this.#descriptions.size() > 0;
        this.isModal = () => options.modal !== false;
        this.#titles = new CollectionBuilder();
        this.#descriptions = new CollectionBuilder();
        this.#isShown = false;

        // cover the app while the page behind it is dimmed
        createCover(
            () => this.isOpen() && this.isModal(),
            () => this.close(),
        );
    }

    /** Name the dialog by its title until the title unmounts. */
    title(): void {
        this.#titles.add(this.titleId);
    }

    /** Open the dialog, unless its handler cancels it. */
    open(change: OpenChange<Payload> = new OpenChange()): void {
        this.state.set(true, change);
    }

    /** Close the dialog, unless its handler cancels it. */
    close(change: OpenChange<Payload> = new OpenChange()): void {
        this.state.set(false, change);
    }

    /** Show or close the dialog element for the open state. */
    sync(element: HTMLDialogElement): void {
        // open it modally on top of the document's stack
        const isOpen = untrack(this.isOpen);
        this.state.mark(element);
        if (isOpen && !element.open && untrack(this.isModal)) {
            this.#isShown = true;
            TopLayer.of(element).showModal(element);
            this.#dismissal.start(element);
        }
        // open it beside the page
        else if (isOpen && !element.open) {
            this.#isShown = true;
            element.show();
            this.#dismissal.start(element);
        }
        // close it, unless the browser opened it
        else if (!isOpen && element.open && this.#isShown) {
            TopLayer.of(element).close(element);
        }
    }

    /** Take over a dialog the browser opened before the page ran. */
    adopt(element: HTMLDialogElement): void {
        // leave a closed one
        if (!element.open || this.#isShown) {
            return;
        }

        // put it on the document's stack and open the state
        this.#isShown = true;
        TopLayer.of(element).showModal(element);
        this.#dismissal.start(element);
        this.state.adopt();
    }

    /** Close the dialog as the platform asks for, such as on Escape or a press outside. */
    request(event: Event & { readonly currentTarget: HTMLDialogElement }): void {
        // close by the state, as the owner may refuse
        const change = this.#dismissal.request(event);
        if (change !== undefined) {
            this.close(change);
        }
    }

    /** Follow the platform closing the dialog, showing it again where its owner refuses. */
    follow(element: HTMLDialogElement): void {
        // leave the modals
        this.#isShown = false;
        TopLayer.of(element).close(element);
        const change = this.#dismissal.change(element, undefined);
        this.#dismissal.stop();
        if (untrack(this.isOpen) && !this.state.follow(false, change)) {
            this.sync(element);
        }
    }

    /** Forget an element that unmounts. */
    detach(element: HTMLDialogElement): void {
        this.#isShown = false;
        this.#dismissal.stop();
        TopLayer.of(element).close(element);
    }

    /** Describe the dialog by its description until the description unmounts. */
    describe(): void {
        this.#descriptions.add(this.descriptionId);
    }
}

/** How a dialog opens. */
export interface DialogOptions extends OpenProperties {
    /** Whether the page behind the open dialog is inert, true by default. */
    readonly modal?: boolean;
}

/** The properties of a dialog root. */
export interface DialogProperties<Payload = unknown> extends DialogOptions {
    /** The dialog that triggers elsewhere open, which holds the open state in the root's place. */
    readonly state?: DialogState<Payload>;
    /** The trigger and content, or what it shows for the trigger it opened from. */
    readonly children?: OpenChildren<Payload>;
}

/** The properties of a dialog's buttons, whose `command` the browser runs before the page does. */
export type DialogButtonProperties = ElementProperties &
    Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class" | "style">;

/** The properties of a dialog's trigger, a button's properties included. */
export type DialogTriggerProperties<Payload = unknown> = DialogButtonProperties &
    TriggerProperties<Payload, DialogState<Payload>>;

/** The properties of a dialog's content, the native dialog's attributes included. */
export interface DialogContentAttributes extends Omit<
    JSX.DialogHtmlAttributes<HTMLDialogElement>,
    "class" | "onClose"
> {
    /** Where it stands: a sheet on a phone, over the whole window as `full`, or by its styles. */
    readonly placement?: "window" | "full" | "custom";
    /** Whether the content stays rendered while the dialog is closed, for opening it at once. */
    readonly keepMounted?: boolean;
    /** The StyleX styles applied after the dialog's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of an element of a dialog, the native element's attributes included. */
export type DialogElementProperties<Target extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class" | "style"
> &
    ElementProperties;

/** Read the dialog of the nearest dialog root, refusing elements outside one. */
export function useDialog(): DialogState {
    const dialog = useContext(DialogContext);
    if (dialog === null) {
        throw new TypeError("dialog elements need a dialog root around them");
    }

    return dialog;
}

/** Hold the open state a dialog's trigger, content and text share. */
export function Dialog<Payload = unknown>(properties: DialogProperties<Payload>): JSX.Element {
    // take the caller's dialog, else one of its own
    const dialog = stateOf(properties, () => new DialogState<Payload>(properties));

    return (
        <DialogContext value={dialog}>
            <OpenContext value={dialog.isOpen}>
                {dialog.state.render(properties.children)}
            </OpenContext>
        </DialogContext>
    );
}

/** Render the element that opens its dialog, a button by default. */
export function DialogTrigger<Payload = unknown>(
    properties: DialogTriggerProperties<Payload>,
): JSX.Element {
    // open its root's dialog, or the one it is given from elsewhere
    const dialog = untrack(() => properties.state) ?? useDialog();
    const rest = omit(properties, "state", "payload");
    let element: HTMLElement | undefined;

    return renderElement("button", "dialog-trigger", rest, [], {
        type: "button",
        get command() {
            return properties.command;
        },
        get commandfor() {
            return properties.command === undefined ? undefined : dialog.id;
        },
        "aria-haspopup": "dialog",
        get "aria-expanded"() {
            return dialog.state.isFrom(element) ? "true" : "false";
        },
        "aria-controls": dialog.id,
        ref: (target: HTMLElement) => (element = target),
        onClick: (event: MouseEvent & { readonly currentTarget: HTMLElement }) => {
            // open it by the state alone
            if (properties.command !== undefined) {
                event.preventDefault();
            }
            const trigger = { element: event.currentTarget, payload: properties.payload };
            dialog.open(new OpenChange("trigger-press", event, trigger));
        },
    });
}

/** Render the element that closes its dialog, a button by default. */
export function DialogClose(properties: DialogButtonProperties): JSX.Element {
    const dialog = useDialog();

    return renderElement("button", "dialog-close", properties, [], {
        type: "button",
        get command() {
            return properties.command;
        },
        get commandfor() {
            return properties.command === undefined ? undefined : dialog.id;
        },
        onClick: (event: MouseEvent) => {
            // close it by the state alone
            if (properties.command !== undefined) {
                event.preventDefault();
            }
            dialog.close(new OpenChange("close-press", event));
        },
    });
}

/** The properties people change in a dialog's content's controls and inspector. */
const DIALOG_CONTENT_PROPERTIES = {
    showCloseButton: field
        .boolean()
        .labeled(t.context("label")`close button`)
        .described(t`Shows a button in its corner that closes the dialog.`)
        .default(true),
};

/** Render the modal dialog, shown in the top layer with the page behind it inert while open. */
export const DialogContent = defineComponent({
    name: "dialogContent",
    properties: DIALOG_CONTENT_PROPERTIES,
    render(
        properties: RenderProperties<DialogContentAttributes, typeof DIALOG_CONTENT_PROPERTIES>,
    ): JSX.Element {
        // read the dialog and store its element for the effect below
        const dialog = useDialog();
        const locale = useLocale();
        const rest = omit(properties, "showCloseButton", "placement", "keepMounted", "children");
        let element: HTMLDialogElement | undefined;
        onCleanup(() => {
            // leave the stack when the dialog unmounts open
            const unmounted = element;
            element = undefined;
            if (unmounted !== undefined) {
                dialog.detach(unmounted);
            }
        });

        // rise from the bottom of a compact window
        const sheet = new OverlaySheet(
            () =>
                properties.placement !== "custom" && dialog.isModal() && !dialog.state.isAdopted(),
            () => dialog.state.isPresent(),
            () => dialog.close(),
            () => properties.placement === "full",
        );

        // show or close the dialog element as the state changes
        createEffect(
            () => ({
                isOpen: dialog.isOpen(),
                isModal: dialog.isModal(),
                isAdopted: dialog.state.isAdopted(),
            }),
            () => {
                // wait for the dialog element to mount
                if (element !== undefined) {
                    dialog.sync(element);
                }
            },
        );

        // take over an open dialog
        onSettled(() => {
            if (element !== undefined) {
                dialog.adopt(element);
            }
        });

        return (
            <Overlay state={dialog.state}>
                {renderElement(
                    "dialog",
                    "dialog-content",
                    rest,
                    () => [
                        surface.overlay,
                        styles.content,
                        properties.showCloseButton ? styles.closable : styles.unclosable,
                        sheet.keyboard() > 0 && styles.raised(`${String(sheet.keyboard())}px`),
                        sheet.isShown() ? [styles.sheet, sheet.styles()] : transition.dialog,
                    ],
                    {
                        id: dialog.id,
                        get "data-open"() {
                            return dialog.isOpen() ? "" : undefined;
                        },
                        get "data-closed"() {
                            return dialog.isOpen() ? undefined : "";
                        },
                        get "data-sheet"() {
                            return sheet.isShown() ? "" : undefined;
                        },
                        closedby: "any" as const,
                        get "aria-labelledby"() {
                            return dialog.isTitled() ? dialog.titleId : undefined;
                        },
                        get "aria-describedby"() {
                            return dialog.isDescribed() ? dialog.descriptionId : undefined;
                        },
                        ref: (node) => (element = node),
                        onCancel: (event) => dialog.request(event),
                        onClose: (event) => {
                            // follow the platform while mounted, then leave the page once closed
                            if (element !== undefined) {
                                dialog.follow(event.currentTarget);
                                dialog.state.unmount(event.currentTarget);
                            }
                        },
                        get children() {
                            // mount the parts while on the page, or for its whole life
                            return (
                                <Show
                                    when={
                                        properties.keepMounted === true || dialog.state.isPresent()
                                    }
                                >
                                    <Show when={sheet.isShown() && !sheet.isFull()}>
                                        <OverlaySheetHeader sheet={sheet} title={undefined} />
                                    </Show>
                                    <OverlaySheetContext value={sheet}>
                                        <OverlayBoundary>{properties.children}</OverlayBoundary>
                                    </OverlaySheetContext>
                                    <Show when={properties.showCloseButton}>
                                        <Button
                                            isIconOnly
                                            variant="ghost"

                                            data-slot="dialog-close"
                                            aria-label={locale().render(t.context("action")`Close`)}
                                            onClick={(event) =>
                                                dialog.close(new OpenChange("close-press", event))
                                            }
                                            xstyle={[
                                                styles.close,
                                                sheet.isFull()
                                                    ? styles.closeFull
                                                    : sheet.isShown() && styles.closeSheet,
                                            ]}
                                        >
                                            <Icon icon="x" />
                                        </Button>
                                    </Show>
                                </Show>
                            );
                        },
                    },
                )}
            </Overlay>
        );
    },
});

/** Render the top of a dialog with its title and description. */
export function DialogHeader(properties: DialogElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "dialog-header", properties, styles.header);
}

/** Render the bottom row of a dialog with its actions. */
export function DialogFooter(properties: DialogElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "dialog-footer", properties, styles.footer);
}

/** Render the title that names its dialog. */
export function DialogTitle(properties: DialogElementProperties<HTMLHeadingElement>): JSX.Element {
    // label the dialog for as long as the title renders
    const dialog = useDialog();
    dialog.title();
    const sheetTitle = useSheetTitle();

    return renderElement(
        "h2",
        "dialog-title",
        properties,
        () => [typography.text.lg, styles.title, sheetTitle()],
        {
            id: dialog.titleId,
        },
    );
}

/** Render the description that describes its dialog. */
export function DialogDescription(
    properties: DialogElementProperties<HTMLParagraphElement>,
): JSX.Element {
    // describe the dialog for as long as the description renders
    const dialog = useDialog();
    dialog.describe();

    return renderElement(
        "p",
        "dialog-description",
        properties,
        [typography.text.sm, styles.description],
        {
            id: dialog.descriptionId,
        },
    );
}

/** The properties of a dialog's content, its native attributes included. */
export type DialogContentProperties = ComponentProperties<typeof DialogContent>;
