import { HOME_INSTALLATION } from "@destack/account/object";
import type { SpaceAddress } from "@destack/account/address";
import { DeclarationReference } from "@destack/package/declare";
import { PALETTE_VIEW, ViewAddress } from "../declare/address.ts";
import { ACTION_PARAMETER, FOCUS_PARAMETER } from "../declare/context.ts";
import { type JsonObject, nth, present } from "@destack/schema";
import { type Address, Keybinding } from "@destack/object";
import type { ActionDeclaration } from "./declaration.ts";
import type { ActionEntry } from "./entry.ts";
import type { ActionRegistry } from "../page/action.ts";
import { palette, redo, undo } from "../declare/action.ts";
import type { FrameResult } from "../frame/method.ts";
import type { Navigation } from "@destack/environment/browser";
import { Keyboard, KeyPress, type Localization } from "@destack/locale";
import { type Accessor, createSignal, NotReadyError, until, untrack } from "../solid/reactive.ts";
import { createContext, useContext } from "../solid/context.ts";

/** The event a standard action the desktop's Edit menu chooses arrives as, its name the detail. */
const ACTION_EVENT = "destack:action";

/** The standard actions the desktop's Edit menu runs, which a focused field runs itself. */
const EDIT_ACTIONS = [undo, redo];

/** Where a person opened the palette, and the action they asked for. */
export interface PaletteOpening {
    /** The element the person was at, null for the page itself. */
    readonly focus: Element | null;
    /** The action the palette opens at, null for its list. */
    readonly action: DeclarationReference | null;
}

/** The command palette over a page, and the one place the page's key combinations run. */
export class Palette {
    /** Where the palette is open, null while closed. */
    readonly opening: Accessor<PaletteOpening | null>;
    /** The actions the page's components handle. */
    readonly #actions: ActionRegistry;
    /** The method actions the page's package declares, with their declared key combinations. */
    readonly #declared: readonly ActionDeclaration[];
    /** Read the page's localization now. */
    readonly #localization: () => Localization;
    /** Read where the page is, which a waiting press runs at alone. */
    readonly #navigation: Pick<Navigation, "currentEntry">;
    /** Set where the palette is open. */
    readonly #setOpening: (opening: PaletteOpening | null) => void;
    /** The early keys waiting for the palette's window. */
    #typed = "";
    /** The palette window's writer. */
    #typing: ((text: string) => void) | null = null;
    /** What forgets the press waiting to run, none without one. */
    #waiting: AbortController | undefined;

    /** Serve the palette over a page with its handled actions and its package's declared ones. */
    constructor(options: {
        readonly actions: ActionRegistry;
        readonly declared: readonly ActionDeclaration[];
        readonly localization: () => Localization;
        readonly navigation: Pick<Navigation, "currentEntry">;
    }) {
        // set the handled and declared actions, closed
        this.#actions = options.actions;
        this.#declared = options.declared;
        this.#localization = options.localization;
        this.#navigation = options.navigation;
        const [opening, setOpening] = createSignal<PaletteOpening | null>(null, {
            ownedWrite: true,
        });
        this.opening = opening;
        this.#setOpening = setOpening;
    }

    /** Run what the person's keys bind until aborted: a handled action, else the palette at it. */
    listen(signal: AbortSignal): void {
        // read the person's keyboard, and run each press their key combinations bind
        this.#actions.setKeyboard(Keyboard.of(navigator.userAgent));
        this.#actions.track(signal);
        const listener = (event: KeyboardEvent) => {
            // forget an earlier press for another key
            const isModifier = KeyPress.isModifier(event);
            if (!isModifier) {
                this.#waiting?.abort();
            }

            // leave the keys to the open palette
            if (this.opening() !== null) {
                // take the early keys
                if (Keyboard.isPrintable(event) && !Palette.#isField(event.target)) {
                    event.preventDefault();
                    this.type(event.key);
                }

                return;
            }

            // run it, else let it wait for a view that opens
            const readiness = this.#readiness(event);
            const isTaken = readiness !== "pending" && this.#press(event, "now");
            if (!isTaken && readiness !== "ready" && !isModifier && !event.repeat) {
                this.#wait(event, signal);
            }
        };
        window.addEventListener("keydown", listener, { signal });

        // run undo and redo from the desktop's Edit menu
        const perform = (event: Event) => {
            // find the chosen action and the focused view
            const focus = document.activeElement;
            const action = EDIT_ACTIONS.find(
                (each) => event instanceof CustomEvent && each.name === event.detail,
            );
            // refuse an action outside the Edit menu
            if (action === undefined) {
                throw new TypeError("the desktop chose an action outside the Edit menu");
            }
            // run a field's own
            else if (Palette.#isField(focus)) {
                Palette.#edit(action.name);
            }
            // else run the view's or the page's, if it has one
            else {
                const actions = this.#at(action.reference, focus);
                if (actions?.has(action, focus) === true) {
                    void actions
                        .run(action, focus)
                        .catch((error: unknown) => globalThis.reportError(error));
                }
            }
        };
        window.addEventListener(ACTION_EVENT, perform, { signal });
    }

    /** Run the view's action for a press, else open the palette at it, reporting what took it. */
    #press(event: KeyboardEvent, when: "now" | "later"): boolean {
        // read the keys bound at the focus
        const focus = this.#actions.target(event);
        const isField = Palette.#isField(event.target);
        const bindings = this.keybindings(focus).filter(({ action, focus: allowed }) => {
            // refuse what destroys for a late press, as the person saw nothing of it
            const actions = this.#at(action, focus);
            const found = actions?.require(action);
            const isLate = when === "later" && found?.isDestructive === true;
            const isAllowed = found === undefined || actions?.allows(found, event) !== false;

            return (allowed === "any" || !isField) && isAllowed && !isLate;
        });

        return nth(this.#actions.around(focus), 0).type(event, bindings, undefined, (binding) => {
            // start it where it runs, else open the palette at it
            const actions = this.#at(binding.action, focus);
            const action = actions?.require(binding.action);
            if (action !== undefined && actions?.has(action, focus) === true) {
                actions.start(action, focus, binding.input);
            } else {
                this.open(focus, binding.action);
            }
        });
    }

    /** Report whether a press can run: its keys read, and the focused app shown or failed. */
    #isReady(event: KeyboardEvent): boolean {
        this.keybindings(this.#actions.target(event));
        const frame = this.#actions.acting(event.target);

        return (
            frame !== undefined && (frame === null || frame.isShown() || frame.failure() !== null)
        );
    }

    /** Read whether a press can run, or what it waits for: keys that load, or an opening view. */
    #readiness(event: KeyboardEvent): "ready" | "opening" | "pending" {
        try {
            return untrack(() => this.#isReady(event)) ? "ready" : "opening";
        } catch (error) {
            // tell keys that load from a failure
            if (error instanceof NotReadyError) {
                return "pending";
            }
            throw error;
        }
    }

    /** Run a press again once it can, unless the person moves on before. */
    #wait(event: KeyboardEvent, signal: AbortSignal): void {
        // leave what something took, and a field's own
        if (event.defaultPrevented || Palette.#isField(event.target)) {
            return;
        }

        // forget it on a click, or once a field takes the focus
        const waiting = new AbortController();
        this.#waiting = waiting;
        const ending = AbortSignal.any([waiting.signal, signal]);
        const options = { capture: true, signal: ending };
        window.addEventListener("pointerdown", () => waiting.abort(), options);
        window.addEventListener(
            "focusin",
            ({ target }) => {
                if (Palette.#isField(target)) {
                    waiting.abort();
                }
            },
            options,
        );

        // run it where the person pressed it, once it can
        const address = this.#navigation.currentEntry.url;
        until(() => this.#isReady(event), { signal: ending }).then(
            () => {
                // drop it elsewhere, at a failed view, or under the open palette
                waiting.abort();
                const isThere = this.#navigation.currentEntry.url === address;
                const frame = untrack(() => this.#actions.acting(event.target));
                const isFailed = untrack(() => (frame?.failure() ?? null) !== null);
                if (isThere && !isFailed && untrack(this.opening) === null) {
                    this.#press(event, "later");
                }
            },
            (error: unknown) => {
                if (!ending.aborted) {
                    globalThis.reportError(error);
                }
            },
        );
    }

    /** List the key combinations at a focus: its handled actions', then the package's offered. */
    keybindings(focus: Element | null): Keybinding[] {
        // bind each handled action, and each declared one while offered
        const overrides = this.#actions.shortcuts();
        const isOffered = this.#actions.isOffered();
        const actions = this.#actions.around(focus).flatMap((each) =>
            each
                .actions(focus)
                .filter(({ reference }) => this.#at(reference, focus) === each)
                .flatMap((action) => each.keybindings(action)),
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

    /** Handle the action opening the palette, until the returned function runs. */
    handle(): () => void {
        return this.#actions.handle(palette, { run: (event) => this.open(event.element) });
    }

    /** Open the palette over a focus, at an action when one is asked for. */
    open(focus: Element | null, action?: DeclarationReference): void {
        this.#typed = "";
        this.#setOpening({ focus, action: action ?? null });
    }

    /** Send text to the open palette's window, else keep it until the window follows. */
    type(text: string): void {
        // drop text while the palette is closed
        if (untrack(this.opening) === null) {
            return;
        }

        // send it to the window, else wait
        if (this.#typing !== null) {
            this.#typing(text);
        } else {
            this.#typed += text;
        }
    }

    /** Send the early keys and later text to a window until stopped. */
    follow(write: (text: string) => void): () => void {
        // send the early keys
        if (this.#typed !== "") {
            write(this.#typed);
            this.#typed = "";
        }
        this.#typing = write;

        return () => {
            if (this.#typing === write) {
                this.#typing = null;
            }
        };
    }

    /** Address the palette view of a space's Home, over no location. */
    static view(space: SpaceAddress): Address {
        return ViewAddress.of({
            space,
            installation: HOME_INSTALLATION,
            path: `/${PALETTE_VIEW}`,
        });
    }

    /** Address the palette view of a space's Home over a location, at an action if any. */
    static address(
        space: SpaceAddress,
        location: string,
        action: DeclarationReference | null,
    ): Address {
        // ask for the location, and the action where the palette opened at one
        const query = new URLSearchParams({ [FOCUS_PARAMETER]: location });
        if (action !== null) {
            query.set(ACTION_PARAMETER, DeclarationReference.key(action));
        }

        return ViewAddress.of({
            space,
            installation: HOME_INSTALLATION,
            path: `/${PALETTE_VIEW}?${query.toString()}`,
        });
    }

    /** Close the palette. */
    close(): void {
        this.#setOpening(null);
    }

    /** Close the palette and start an action at a focus: the focused app's, else the page's. */
    start(reference: DeclarationReference, focus: Element | null, input: JsonObject = {}): void {
        // give the focus back before the action takes it
        this.close();

        // run one the focused app lists in a page of its own
        const frame = this.#actions.frame(focus);
        const key = DeclarationReference.key(reference);
        const isFramed = untrack(() => frame?.actions() ?? []).some(
            (entry) => DeclarationReference.key(entry) === key,
        );
        if (frame !== null && isFramed) {
            frame.run(reference, input).catch((error: unknown) => globalThis.reportError(error));
        }
        // run the page's otherwise
        else {
            const actions = present(this.#at(reference, focus), `the action ${reference.name}`);
            actions.start(actions.require(reference), focus, input);
        }
    }

    /** Read the actions at a focus, the focused app's first, and the objects selected there. */
    async actions(focus: Element | null): Promise<FrameResult<"actions.read">> {
        // read what the focused app lists and shows
        const frame = this.#actions.frame(focus);
        const listed = untrack(() => frame?.actions() ?? []);
        const object = untrack(() => frame?.document()?.object ?? null);

        // add the page's, each action once
        const keys = new Set(listed.map((entry) => DeclarationReference.key(entry)));
        const entries = await this.#entries(focus);
        const own = entries.filter((entry) => !keys.has(DeclarationReference.key(entry)));
        const selected = nth(this.#actions.around(focus), 0).selection(focus);

        return {
            actions: [...listed, ...own],
            objects: object === null ? [...selected] : [object],
        };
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

    /** Find whose action runs at a focus: the innermost view that can run it, else has it. */
    #at(reference: DeclarationReference, focus: Element | null): ActionRegistry | undefined {
        // read each view that has it, the innermost first
        const having = this.#actions.around(focus).flatMap((actions) => {
            const action = actions.find(reference);

            return action === undefined ? [] : [{ actions, action }];
        });
        const running = having.find(({ actions, action }) => actions.has(action, focus));

        return (running ?? having[0])?.actions;
    }

    /** List the actions handled at a focus that the rows there allow, leaving out the palette. */
    async #entries(focus: Element | null): Promise<ActionEntry[]> {
        const localization = this.#localization();
        const allowed = await Promise.all(
            this.#actions
                .around(focus)
                .map(async (each) =>
                    (await each.at(focus))
                        .filter(
                            (action) =>
                                action !== palette && this.#at(action.reference, focus) === each,
                        )
                        .map((action) => each.paletteEntry(action, focus, localization)),
                ),
        );

        return allowed.flat();
    }
}

/** The palette over the page, null for a page without one. */
export const PaletteContext = createContext<Palette | null>(null);

/** Read the palette over the page, failing outside a page with one. */
export function usePalette(): Palette {
    return present(useContext(PaletteContext), "the palette over the page");
}
