import { OriginPath } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { present } from "@destack/schema";
import { Keybinding } from "@destack/object";
import type { ActionDeclaration } from "./declaration.ts";
import type { ActionEntry } from "./entry.ts";
import { PaletteMessage } from "./message.ts";
import { type ActionRegistry, redo, undo } from "../page/action.ts";
import type { Presentation } from "../browser/presentation.ts";
import { ACTION_PARAMETER, FOCUS_PARAMETER } from "../declare/context.ts";
import { Keyboard, type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { color, radius, shadow, stroke } from "@destack/theme/tokens.stylex";
import type { Navigation } from "@destack/environment/browser";

/** The event a standard action the desktop's Edit menu chooses arrives as, its name the detail. */
const ACTION_EVENT = "destack:action";

/** The standard actions the desktop's Edit menu runs, which a focused field runs itself. */
const EDIT_ACTIONS = [undo, redo];

/** The palette's size over a view, in CSS pixels, as the desktop's floating palette takes it. */
const PALETTE_SIZE = { width: 680, height: 420 } as const;

/** The styles of the palette's dialog and frame over a view. */
const styles = style.create({
    dialog: {
        width: `min(${PALETTE_SIZE.width}px, 90vw)`,
        height: `${PALETTE_SIZE.height}px`,
        maxWidth: "none",
        marginBlockStart: "15vh",
        padding: 0,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[5],
        overflow: "hidden",
        backgroundColor: "Canvas",
        boxShadow: shadow.overlay,
        "::backdrop": {
            backgroundColor: color.scrim,
        },
    },
    frame: {
        width: "100%",
        height: "100%",
        borderWidth: 0,
    },
});

/** The command palette over a page, and the one place the page's key combinations run. */
export class PaletteOverlay {
    /** The actions the page's components handle. */
    readonly #actions: ActionRegistry;
    /** The method actions the page's package declares, with their declared key combinations. */
    readonly #declared: readonly ActionDeclaration[];
    /** The page's navigation, whose location the palette opens over. */
    readonly #navigation: Pick<Navigation, "currentEntry">;
    /** Read the page's localization now. */
    readonly #localization: () => Localization;
    /** Read the person's key combinations now, and whether they offer the package's actions. */
    readonly #presentation: () => Pick<Presentation, "keybindings" | "isOffered">;

    /** Serve the palette over a page with its handled actions and its package's declared ones. */
    constructor(options: {
        readonly actions: ActionRegistry;
        readonly declared: readonly ActionDeclaration[];
        readonly navigation: Pick<Navigation, "currentEntry">;
        readonly localization: () => Localization;
        readonly presentation: () => Pick<Presentation, "keybindings" | "isOffered">;
    }) {
        // set the handled and declared actions, the navigation and what the page reads now
        this.#actions = options.actions;
        this.#declared = options.declared;
        this.#navigation = options.navigation;
        this.#localization = options.localization;
        this.#presentation = options.presentation;
    }

    /** Run what the person's keys bind until aborted: a handled action, else the palette at it. */
    listen(signal: AbortSignal): void {
        // read the person's keyboard, and run each press their key combinations bind
        this.#actions.setKeyboard(Keyboard.of(navigator.userAgent));
        this.#actions.track(signal);
        const listener = (event: KeyboardEvent) => {
            // run the view's action for the keys, else open the palette at it
            const focus = event.target instanceof Element ? event.target : null;
            const actions = this.#actions.nearest(focus);
            const isField = PaletteOverlay.#isField(event.target);
            const bindings = this.keybindings(focus).filter(
                ({ focus: allowed }) => allowed === "any" || !isField,
            );
            actions.type(event, bindings, undefined, (binding) => {
                const bound = actions.find(binding.action);
                if (bound !== undefined && actions.has(bound, focus)) {
                    actions.start(bound, focus, binding.input);
                } else {
                    this.open(focus, binding.action);
                }
            });
        };
        window.addEventListener("keydown", listener, { signal });

        // run undo and redo from the desktop's Edit menu
        const perform = (event: Event) => {
            // find the chosen action and the focused view
            const focus = document.activeElement;
            const actions = this.#actions.nearest(focus);
            const action = EDIT_ACTIONS.find(
                (each) => event instanceof CustomEvent && each.name === event.detail,
            );
            // refuse an action outside the Edit menu
            if (action === undefined) {
                throw new TypeError("the desktop chose an action outside the Edit menu");
            }
            // run a field's own
            else if (PaletteOverlay.#isField(focus)) {
                PaletteOverlay.#edit(action.name);
            }
            // else run the view's, if it has one
            else if (actions.has(action, focus)) {
                void actions
                    .run(action, focus)
                    .catch((error: unknown) => globalThis.reportError(error));
            }
        };
        window.addEventListener(ACTION_EVENT, perform, { signal });
    }

    /** List the key combinations at a focus: its handled actions', then the package's offered. */
    keybindings(focus: Element | null): Keybinding[] {
        // bind each handled action, and each declared one while the person offers them
        const { keybindings: overrides, isOffered } = this.#presentation();
        const actions = this.#actions
            .nearest(focus)
            .actions(focus)
            .flatMap((action) =>
                Keybinding.choose(action.reference, action.focus, action.keybindings, overrides),
            );
        const declared = isOffered
            ? this.#declared.flatMap((action) => {
                  // bind them outside fields alone, since they open the palette
                  const { keybindings = [] } = action.description;
                  const outside = keybindings.map((each) => ({ ...each, focus: "page" as const }));

                  return Keybinding.choose(action, "page", outside, overrides);
              })
            : [];

        return [...actions, ...declared];
    }

    /** Open the palette over a focus in a modal dialog framing its space's origin. */
    open(focus: Element | null, action?: DeclarationReference): void {
        // open the palette over this page through the open path, at an action when one is asked for
        const query = new URLSearchParams({ [FOCUS_PARAMETER]: this.#navigation.currentEntry.url });
        if (action !== undefined) {
            query.set(ACTION_PARAMETER, DeclarationReference.key(action));
        }
        const url = `${OriginPath.open}?${query.toString()}`;

        // show it in a modal dialog above the page
        const localization = this.#localization();
        const dialog = document.createElement("dialog");
        dialog.dataset["slot"] = "command-palette";
        const name = localization.render(t.context("title")`Command palette`);
        dialog.setAttribute("aria-label", name);
        dialog.className = readClass(styles.dialog);
        const frame = document.createElement("iframe");
        frame.src = url;
        frame.title = name;
        frame.className = readClass(styles.frame);
        dialog.append(frame);
        document.body.append(dialog);
        dialog.showModal();

        // answer the frame's messages until the dialog closes on Escape, a click on the backdrop or its message
        const closing = new AbortController();
        dialog.addEventListener("close", () => {
            dialog.remove();
            closing.abort();
        });
        window.addEventListener(
            "message",
            (event) => {
                if (event.source === frame.contentWindow) {
                    void this.#answer(event.data, frame, dialog, focus).catch((error: unknown) =>
                        globalThis.reportError(error),
                    );
                }
            },
            { signal: closing.signal },
        );
        dialog.addEventListener("click", (event) => {
            if (event.target === dialog) {
                dialog.close();
            }
        });
        frame.focus();
    }

    /** Answer one message of the palette's frame. */
    async #answer(
        data: unknown,
        frame: HTMLIFrameElement,
        dialog: HTMLDialogElement,
        focus: Element | null,
    ): Promise<void> {
        // close the palette
        const message = PaletteMessage.parse(data);
        if (message.action === "palette.close") {
            dialog.close();
        }
        // list the handled actions and the selection to the frame's origin
        else if (message.action === "actions.list") {
            const listed: PaletteMessage = {
                action: "actions.listed",
                actions: this.#entries(focus),
                selection: this.#actions.nearest(focus).selection(focus),
            };
            const target = present(frame.contentWindow, "the palette's frame window");
            target.postMessage(listed, new URL(frame.src).origin);
        }
        // run an action once the palette closes, where the person was when it opened
        else if (message.action === "action.run") {
            dialog.close();
            const action = present(
                this.#actions.nearest(focus).find(message.reference),
                `the action ${message.reference.name}`,
            );
            this.#actions.nearest(focus).start(action, focus);
        }
        // refuse a message only the page sends
        else {
            throw new TypeError(`the palette's frame sent '${message.action}'`);
        }
    }

    /** Report whether a target is a field, which handles keys such as undo itself. */
    static #isField(target: EventTarget | null): boolean {
        return (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable)
        );
    }

    /** Run an editing command, such as undo, in the focused field. */
    static #edit(command: string): void {
        // oxlint-disable-next-line typescript/no-deprecated -- the editing command is the platform's only way to run a field's undo
        document.execCommand(command);
    }

    /** List the actions handled at a focus as the palette offers them, with their keys. */
    #entries(focus: Element | null): ActionEntry[] {
        // find the keys there
        const localization = this.#localization();
        const bindings = this.keybindings(focus);
        const keyboard = this.#actions.keyboard();

        // offer each by the first of its keys without input values
        const bound = new Map(
            bindings
                .filter((each) => Keybinding.isFor(each, {}))
                .toReversed()
                .map((each) => [
                    DeclarationReference.key(each.action),
                    Keybinding.on(each, keyboard)[0],
                ]),
        );

        return this.#actions
            .nearest(focus)
            .actions(focus)
            .map((action) => ({
                kind: "action",
                packageId: action.package.id,
                name: action.reference.name,
                title: localization.render(action.title),
                category:
                    action.category === undefined ? null : localization.render(action.category),
                keybinding: bound.get(DeclarationReference.key(action.reference)) ?? null,
                call: null,
            }));
    }
}

/** Read the class names of a StyleX style, which always compiles to some. */
function readClass(styled: style.Styles): string {
    const { class: names } = style.attrs(styled);
    if (names === undefined) {
        throw new TypeError("a palette style compiled to no class");
    }

    return names;
}
